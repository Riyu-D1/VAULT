#!/usr/bin/env python3
"""Aggregate downloaded Kaggle benchmark results into bench/RESULTS.md.

Usage:
    python bench/aggregate.py [results_dir ...] [--out bench/RESULTS.md]

Each results dir is a downloaded /kaggle/working/results folder containing
*.jsonl row files (one Rec/question), *.meta.json run metadata, optional
*.skipped.txt, and agent_tokens*.json summaries. Multiple dirs are merged;
duplicate (run, qid) rows keep the newest file.

Produces:
  - bench/RESULTS.md — tables: accuracy, F1, ctx tokens, prompt tokens,
    retrieval/answer latency, per-category breakdown, run metadata,
    published competitor scores with sources
  - bench/charts/*.png — accuracy vs context tokens, per-category bars
"""

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

BENCH = Path(__file__).parent

# Published scores for context (different models/settings — not comparable
# head-to-head). Sources in docs/RESEARCH.md.
PUBLISHED = [
    ("Hindsight (Gemini-3)", "LongMemEval", 0.914,
     "https://hindsight.vectorize.io — reported benchmark"),
    ("Hindsight (reported)", "LoCoMo", 0.896,
     "https://hindsight.vectorize.io — reported benchmark"),
    ("Mem0 (reported)", "LoCoMo", 0.709,
     "https://github.com/mem0ai/mem0 — reported benchmark"),
    ("LongMemEval paper (GPT-4o full-ctx)", "LongMemEval", 0.86,
     "https://arxiv.org/abs/2410.10813 — paper results"),
    ("LoCoMo paper (RAG best)", "LoCoMo", 0.60,
     "https://arxiv.org/abs/2402.17753 — paper results"),
]


def load_runs(dirs):
    """rows[(run)][qid] = rec; meta[run] = meta dict; skipped = {name: reason}"""
    rows, meta, skipped, agents, retrieval = defaultdict(dict), {}, {}, [], {}
    for d in dirs:
        d = Path(d)
        for f in sorted(d.glob("*.jsonl")):
            for line in f.read_text().splitlines():
                if not line.strip():
                    continue
                try:
                    r = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if r.get("error") or r.get("hypothesis", "").startswith("ERROR"):  # infra-error rows don't count as failures
                    continue
                if "recallAll" in r or "goldRanks" in r:
                    continue
                rows[f.stem][r["qid"]] = r
        for f in d.glob("*.meta.json"):
            try:
                meta[f.stem.replace(".meta", "")] = json.loads(f.read_text())
            except json.JSONDecodeError:
                pass
        for f in d.glob("*.skipped.txt"):
            skipped[f.stem.replace(".skipped", "")] = f.read_text().strip()
        for f in d.glob("agent_tokens*.json"):
            try:
                agents.append(json.loads(f.read_text()))
            except json.JSONDecodeError:
                pass
        for f in d.glob("*.summary.json"):
            try:
                retrieval[f.name[:-len(".summary.json")]] = json.loads(f.read_text())
            except json.JSONDecodeError:
                pass
    return rows, meta, skipped, agents, retrieval


def summarize(rows):
    out = {}
    for run, recs in sorted(rows.items()):
        v = list(recs.values())
        n = len(v)
        if not n:
            continue
        by_type = defaultdict(lambda: [0, 0])
        for r in v:
            t = by_type[r.get("type", "?")]
            t[0] += bool(r["correct"]); t[1] += 1
        out[run] = {
            "n": n,
            "acc": sum(bool(r["correct"]) for r in v) / n,
            "f1": sum(r.get("f1", 0) for r in v) / n,
            "ctx": sum(r.get("ctxTokens", 0) for r in v) / n,
            "prompt": sum(r.get("promptTokens", 0) for r in v) / n,
            "ret_ms": sum(r.get("retrievalMs", 0) for r in v) / n,
            "ans_ms": sum(r.get("answerMs", 0) for r in v) / n,
            "by_type": dict(by_type),
        }
    return out


def charts(stats, outdir):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
    except ImportError:
        print("matplotlib not installed — skipping charts")
        return
    outdir.mkdir(parents=True, exist_ok=True)
    # accuracy vs context tokens (the headline efficiency plot)
    fig, ax = plt.subplots(figsize=(8, 5))
    for run, s in stats.items():
        ax.scatter(s["ctx"], s["acc"], s=80, label=f"{run} ({s['n']}q)")
        ax.annotate(run, (s["ctx"], s["acc"]), textcoords="offset points",
                    xytext=(6, 4), fontsize=8)
    ax.set_xlabel("avg context tokens / question")
    ax.set_ylabel("accuracy")
    ax.set_ylim(0, 1.02)
    ax.set_title("Accuracy vs context tokens (lower-left → upper-left is better)")
    ax.grid(alpha=0.3)
    fig.tight_layout()
    fig.savefig(outdir / "accuracy_vs_tokens.png", dpi=140)
    plt.close(fig)
    # per-type accuracy bars
    types = sorted({t for s in stats.values() for t in s["by_type"]})
    if types:
        fig, ax = plt.subplots(figsize=(max(8, len(types) * 1.4), 5))
        width = 0.8 / max(len(stats), 1)
        for i, (run, s) in enumerate(stats.items()):
            xs = range(len(types))
            vals = [(s["by_type"].get(t) or [0, 0])[0] / max((s["by_type"].get(t) or [0, 1])[1], 1)
                    for t in types]
            ax.bar([x + i * width for x in xs], vals, width=width, label=run)
        ax.set_xticks([x + width * len(stats) / 2 for x in range(len(types))])
        ax.set_xticklabels(types, rotation=30, ha="right", fontsize=8)
        ax.set_ylabel("accuracy"); ax.set_ylim(0, 1.02); ax.legend(fontsize=7)
        ax.set_title("Per-category accuracy")
        ax.grid(alpha=0.3, axis="y")
        fig.tight_layout()
        fig.savefig(outdir / "per_category.png", dpi=140)
        plt.close(fig)
    print(f"charts → {outdir}")


def md_table(stats):
    rows = ["| system | n | accuracy | F1 | ctx tok | prompt tok | ret ms | ans ms |",
            "|---|---|---|---|---|---|---|---|"]
    for run, s in sorted(stats.items(), key=lambda kv: -kv[1]["acc"]):
        rows.append(f"| {run} | {s['n']} | {s['acc']:.1%} | {s['f1']:.2f} "
                    f"| {s['ctx']:.0f} | {s['prompt']:.0f} | {s['ret_ms']:.0f} | {s['ans_ms']:.0f} |")
    return "\n".join(rows)


def md_types(stats):
    types = sorted({t for s in stats.values() for t in s["by_type"]})
    rows = ["| system | " + " | ".join(types) + " |",
            "|---|" + "---|" * len(types)]
    for run, s in sorted(stats.items(), key=lambda kv: -kv[1]["acc"]):
        cells = [f"{s['by_type'][t][0]}/{s['by_type'][t][1]}" if t in s["by_type"] else "—"
                 for t in types]
        rows.append(f"| {run} | " + " | ".join(cells) + " |")
    return "\n".join(rows)


def md_meta(meta):
    rows = ["| run | dataset | system | answer model | judge model | commit | gpu | elapsed |",
            "|---|---|---|---|---|---|---|---|"]
    for run, m in sorted(meta.items()):
        rows.append(f"| {run} | {m.get('dataset','')} | {m.get('system','')} "
                    f"| {m.get('answer_model','')} | {m.get('judge_model','')} "
                    f"| {str(m.get('commit',''))[:8]} | {m.get('gpu','')} "
                    f"| {m.get('elapsed_s','?')}s |")
    return "\n".join(rows)


def md_published():
    rows = ["| system (published) | benchmark | score | source |", "|---|---|---|---|"]
    for name, bench, score, src in PUBLISHED:
        rows.append(f"| {name} | {bench} | {score:.0%} | {src} |")
    return "\n".join(rows)


def md_agents(agents):
    rows = ["| run | llm | engram acc | engram tok/q | files acc | files tok/q |",
            "|---|---|---|---|---|---|"]
    for a in agents:
        e, f = a["strategies"]["engram"], a["strategies"]["files"]
        rows.append(f"| agent_tokens ({a.get('llm','?')}) | {a.get('llm','')} "
                    f"| {e['accuracy']:.0%} | {e['tokens_per_q']} "
                    f"| {f['accuracy']:.0%} | {f['tokens_per_q']} |")
    return "\n".join(rows)


def md_retrieval(retrieval):
    rows = ["| run | k | scored | recall all@k | recall any@k | recall frac | nDCG | p50 ms |",
            "|---|---|---|---|---|---|---|---|"]
    for run, r in sorted(retrieval.items()):
        o = r.get("overall", {})
        rows.append(f"| {run} | {r.get('k','')} | {r.get('scored_rows','')} "
                    f"| {o.get('recall_all',0):.1%} | {o.get('recall_any',0):.1%} "
                    f"| {o.get('recall_frac',0):.1%} | {o.get('ndcg',0):.3f} "
                    f"| {o.get('ms_p50',0):.0f} |")
    return "\n".join(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dirs", nargs="*", default=[str(BENCH / "out")],
                    help="downloaded results folders (default: bench/out)")
    ap.add_argument("--out", default=str(BENCH / "RESULTS.md"))
    a = ap.parse_args()

    rows, meta, skipped, agents, retrieval = load_runs([Path(d) for d in a.dirs])
    # split by dataset prefix so lme/loco tables stay separate
    by_ds = defaultdict(dict)
    for run, recs in rows.items():
        for qid, r in recs.items():
            ds = r.get("dataset") or run.split("_")[0]
            by_ds[ds][run] = recs if run in by_ds[ds] else {}
            by_ds[ds][run][qid] = r
    stats_by_ds = {ds: summarize(rr) for ds, rr in by_ds.items()}

    doc = ["# Engram benchmark results",
           "",
           "Rows = one per question. `ctx tok` = context tokens handed to the answer "
           "model. All runs share the same answer+judge model per session (see "
           "run metadata), seed 0, temperature 0.",
           ""]
    for ds, stats in sorted(stats_by_ds.items()):
        if not stats:
            continue
        doc += [f"## {ds}", "", md_table(stats), "", "### per-category", "",
                md_types(stats), ""]
        charts(stats, BENCH / "charts" / ds)
    if retrieval:
        doc += ["## retrieval probe", "", md_retrieval(retrieval), ""]
    if agents:
        doc += ["## agent token efficiency", "", md_agents(agents), ""]
    if meta:
        doc += ["## run metadata", "", md_meta(meta), ""]
    if skipped:
        doc += ["## skipped systems", ""]
        doc += [f"- **{k}**: {v}" for k, v in sorted(skipped.items())]
        doc += [""]
    doc += ["## published reference scores (different models/settings — not "
            "head-to-head)", "", md_published(), "",
            "_Generated by bench/aggregate.py — see bench/kaggle/README.md for "
            "reproduction._"]
    Path(a.out).write_text("\n".join(doc) + "\n")
    print(f"wrote {a.out}")


if __name__ == "__main__":
    main()
