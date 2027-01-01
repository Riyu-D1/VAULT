"""Benchmark pipeline driver — the single entry point the notebooks call.

    from pipeline import run_lme, run_locomo, run_agent, run_all

Each function:
  1. ensures its dataset is downloaded into DATA_DIR (resume-safe)
  2. runs every requested system: TS systems via `npx tsx bench/run.ts`
     (which checkpoints one JSONL row/question into RESULTS_DIR), Python
     competitor adapters via competitors.run_competitor
  3. strips transient error rows before resuming so they retry
  4. prints + writes a summary.json

TS-side systems: engram, engram-bm25, engram-vec, naive-rag, naive-fts,
fullctx, oracle, hindsight(-ts adapter). Python-side: mem0, basic-memory,
hindsight-py, graphiti — each best-effort, recorded SKIPPED on failure.
"""

import hashlib
import json
import os
import shlex
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from nbcommon import (  # noqa: E402
    COMMIT, DATA_DIR, EMBED_BASE_URL, LLM_BASE_URL, LLM_MODEL, REPO_DIR,
    RESULTS_DIR, done_qids, ensure_datasets, print_summary, run_env,
    strip_error_rows,
)

TS_SYSTEMS = {"engram", "engram-bm25", "engram-vec", "naive-rag", "naive-fts",
              "fullctx", "oracle", "hindsight"}
PY_SYSTEMS = {"mem0", "basic-memory", "hindsight-py", "graphiti"}
PY_PACKAGES = {"mem0": "mem0ai", "basic-memory": "basic-memory",
               "hindsight-py": "hindsight-client==1.3.0", "graphiti": "graphiti-core"}
DEFAULT_SYSTEMS = ["engram", "naive-fts", "naive-rag", "fullctx", "mem0",
                   "basic-memory", "hindsight-py", "graphiti"]


def deadline_exceeded() -> bool:
    deadline = float(os.environ.get("BENCH_DEADLINE_EPOCH", "0") or 0)
    return bool(deadline and time.time() >= deadline)


def deadline_note() -> bool:
    if deadline_exceeded():
        print("benchmark deadline reached; incomplete questions remain for the next resumed kernel")
        return True
    return False


def _tsx(system: str, dataset: str, subset: int | None, stride: int, offset: int,
         budget: int, answer: str, judge: str, tag: str | None) -> int:
    run = tag or f"{dataset}_{system}"
    cmd = ["npx", "tsx", "bench/run.ts", "--dataset", dataset, "--system", system,
           "--budget", str(budget), "--answer", answer, "--judge", judge,
           "--stride", str(stride), "--offset", str(offset), "--tag", run]
    concurrency = os.environ.get("BENCH_CONCURRENCY", "4")
    if concurrency != "1":
        cmd += ["--concurrency", concurrency]
    if subset:
        cmd += ["--subset", str(subset)]
    print(f"$ {' '.join(cmd)}")
    rc = subprocess.call(cmd, cwd=REPO_DIR, env=run_env())
    if rc:
        (RESULTS_DIR / f"{dataset}_{system}.skipped.txt").write_text(
            f"{system} SKIPPED on {dataset}: bench/run.ts exited with status {rc}\n"
        )
    return rc


def _items_lme() -> list[dict]:
    data = json.loads((DATA_DIR / "longmemeval_s_cleaned.json").read_text())
    return [{
        "qid": it["question_id"],
        "type": it["question_type"] + ("/abs" if it["question_id"].endswith("_abs") else ""),
        "question": it["question"], "answer": it["answer"],
        "question_date": it["question_date"], "sessions": [
            [dict(turn, source_ref=f"s{i:03}:t{j + 1}") for j, turn in enumerate(session)]
            for i, session in enumerate(it["haystack_sessions"])
        ],
        "dates": it["haystack_dates"],
    } for it in data]


def _locomo_text(turn):
    caption = " ".join((turn.get("blip_caption") or "").split())
    text = " ".join(turn["text"].split())
    return " ".join(part for part in (text, f"[Image caption: {caption}]" if caption else "") if part)


def _items_locomo() -> list[dict]:
    """Flatten LoCoMo conversations into per-question items (stable qids)."""
    data = json.loads((DATA_DIR / "locomo10.json").read_text())
    items = []
    for conv in data:
        sid = conv["sample_id"]
        sessions = []
        keys = sorted((k for k in conv["conversation"] if k.startswith("session_")
                       and k.count("_") == 1), key=lambda k: int(k.split("_")[1]))
        for k in keys:
            sessions.append([{"role": t["speaker"], "content": _locomo_text(t), "source_ref": t["dia_id"],
                              "date": conv["conversation"].get(f"{k}_date_time", "")}
                             for t in conv["conversation"][k]])
        for i, qa in enumerate(conv["qa"]):
            cat = qa.get("category", 0)
            if cat not in (1, 2, 3, 4):
                continue  # cat 5 = adversarial/unanswerable, judged differently
            ans = qa.get("answer")
            if ans is None:
                continue
            items.append({
                "qid": f"{sid}#{i}", "type": f"cat{cat}",
                "question": qa["question"], "answer": str(ans),
                "sessions": sessions, "group": sid,
            })
    return items


def _select_items(items, dataset, stride, offset, subset):
    selected = [item for i, item in enumerate(items) if (i + offset) % stride == 0]
    if not subset or dataset != "locomo" or subset >= len(selected):
        return selected[:subset]
    groups = {}
    for item in selected:
        groups.setdefault((item["group"], item["type"]), []).append(item)
    return [group[i] for i in range(max(map(len, groups.values())))
            for group in groups.values() if i < len(group)][:subset]


def _run_python_system(name: str, dataset: str, items: list[dict],
                       subset: int | None, stride: int, offset: int,
                       budget: int, answer: str, judge: str) -> None:
    pkg = PY_PACKAGES.get(name)
    if pkg:
        cmd = [sys.executable, "-m", "pip", "install", "-q", *shlex.split(pkg)]
        print(f"$ {' '.join(cmd)}")
        subprocess.run(cmd, check=False)
    import competitors
    real = {"hindsight-py": "hindsight"}.get(name, name)
    out_file = RESULTS_DIR / f"{dataset}_{name}.jsonl"
    try:
        adapter = competitors.ADAPTERS[real]()
    except Exception as e:
        competitors.record_skipped(name, dataset, f"{type(e).__name__}: {e}")
        return
    todo = _select_items(items, dataset, stride, offset, subset)
    workers = int(os.environ.get("BENCH_PY_CONCURRENCY", "4" if name == "mem0" else "1"))
    meta = {
        "run": f"{dataset}_{name}", "dataset": dataset, "system": name,
        "answer_model": answer, "judge_model": judge, "seed": 0,
        "commit": COMMIT, "gpu": os.environ.get("BENCH_GPU", ""),
        "llm_backend": f"openai:{LLM_BASE_URL}", "subset": subset,
        "budget_tokens": budget, "stride": stride, "offset": offset,
        "concurrency": workers,
        "data_hash": hashlib.sha256(json.dumps(todo, sort_keys=True).encode()).hexdigest(),
        "settings": {key: value for key, value in os.environ.items()
                     if key in ("BENCH_MOCK_LLM", "HINDSIGHT_RECALL_BUDGET", "EMBED_MODEL", "EMBED_BASE_URL")},
    }
    meta_file = out_file.with_suffix(".meta.json")
    if out_file.exists():
        prior = json.loads(meta_file.read_text()) if meta_file.exists() else {}
        prior.pop("started_at", None)
        if prior != meta:
            raise ValueError(f"Run configuration changed for {out_file}. Use a separate results directory.")
        strip_error_rows(out_file)
    meta["started_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    meta_file.write_text(json.dumps(meta, indent=2))
    competitors.run_competitor(
        name, adapter, todo, dataset, out_file,
        adapter_factory=competitors.ADAPTERS[real], workers=workers,
        budget=budget, answer_model=answer, judge_model=judge,
    )


def run_retrieval_probe(stride: int = 20, limit: int | None = None, tag: str = "kaggle_probe") -> None:
    """Fast iteration loop: gold-session retrieval metrics without answer/judge
    cost. Validates the vector channel end-to-end before expensive QA runs."""
    if deadline_note():
        return
    ensure_datasets("longmemeval_s_cleaned.json")
    cmd = ["npx", "tsx", "bench/retrieval.ts", "--dataset", "lme_s",
           "--stride", str(stride), "--embed", "--tag", tag]
    if limit:
        cmd += ["--limit", str(limit)]
    rc = subprocess.call(cmd, cwd=REPO_DIR, env=run_env())
    if rc:
        raise RuntimeError(f"retrieval probe exited with status {rc}")


def run_lme(systems=DEFAULT_SYSTEMS, subset: int | None = None, stride: int = 1,
            offset: int = 0, budget: int = 3000, answer: str | None = None,
            judge: str | None = None) -> None:
    answer = answer or LLM_MODEL
    judge = judge or answer
    ensure_datasets("longmemeval_s_cleaned.json")
    items = _items_lme()
    for s in systems:
        if deadline_note():
            break
        print(f"\n=== {s} (lme_s) ===")
        if s in TS_SYSTEMS:
            _tsx(s, "lme_s", subset, stride, offset, budget, answer, judge, None)
        elif s in PY_SYSTEMS:
            _run_python_system(s, "lme_s", items, subset, stride, offset, budget, answer, judge)
        else:
            print(f"unknown system {s}")
    print_summary()


def run_locomo(systems=DEFAULT_SYSTEMS, subset: int | None = None,
               budget: int = 3000, answer: str | None = None,
               judge: str | None = None) -> None:
    answer = answer or LLM_MODEL
    judge = judge or answer
    ensure_datasets("locomo10.json")
    items = _items_locomo()
    for s in systems:
        if deadline_note():
            break
        print(f"\n=== {s} (locomo) ===")
        if s in TS_SYSTEMS:
            _tsx(s, "locomo", subset, 1, 0, budget, answer, judge, None)
        elif s in PY_SYSTEMS:
            _run_python_system(s, "locomo", items, subset, 1, 0, budget, answer, judge)
        else:
            print(f"unknown system {s}")
    print_summary()


def run_agent(llm: str | None = None, tag: str | None = None,
              embed: bool = True) -> None:
    if deadline_note():
        return
    cmd = ["npx", "tsx", "bench/agent.ts"]
    if llm:
        cmd += ["--llm", llm]
    if tag:
        cmd += ["--tag", tag]
    if not embed:
        cmd += ["--embed", "false"]
    print(f"$ {' '.join(cmd)}")
    rc = subprocess.call(cmd, cwd=REPO_DIR, env=run_env())
    if rc:
        (RESULTS_DIR / "agent_tokens.skipped.txt").write_text(
            f"agent_tokens SKIPPED: bench/agent.ts exited with status {rc}\n"
        )


def run_all(subset: int | None = None, systems=DEFAULT_SYSTEMS,
            answer: str | None = None) -> None:
    run_retrieval_probe(limit=subset)
    run_lme(systems=systems, subset=subset, answer=answer)
    run_locomo(systems=systems, subset=subset, answer=answer)
    run_agent(llm=answer, tag="kaggle")


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("--bench", choices=["lme", "locomo", "agent", "retrieval", "all"], default="all")
    p.add_argument("--subset", type=int, default=None)
    p.add_argument("--systems", default=",".join(DEFAULT_SYSTEMS))
    p.add_argument("--answer", default=None)
    p.add_argument("--stride", type=int, default=1)
    a = p.parse_args()
    sys.path.insert(0, str(Path(__file__).parent))
    sysl = [s.strip() for s in a.systems.split(",") if s.strip()]
    if a.bench in ("retrieval", "all"):
        run_retrieval_probe(limit=a.subset)
    if a.bench in ("lme", "all"):
        run_lme(systems=sysl, subset=a.subset, stride=a.stride, answer=a.answer)
    if a.bench in ("locomo", "all"):
        run_locomo(systems=sysl, subset=a.subset, answer=a.answer)
    if a.bench in ("agent", "all"):
        run_agent(llm=a.answer)
