# Charts from benchmark JSONL rows -> bench/out/*.png
# Usage: python3 bench/lib/chart.py bench/out/lmes_*.jsonl --out bench/out
#
# Emits: accuracy_vs_tokens.png (headline scatter), accuracy_by_type.png
# (grouped per-question-type bars). Pure matplotlib, no LLM needed.

import json
import sys
import argparse
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def load(fp):
    recs = []
    for line in Path(fp).read_text().splitlines():
        if line.strip():
            try:
                recs.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return recs


def name(fp):
    n = Path(fp).stem
    for p in ("lmes_", "locomo_"):
        n = n.replace(p, "")
    return n


def acc(recs):
    return sum(1 for r in recs if r.get("correct")) / max(1, len(recs))


def mean_ctx(recs):
    return sum(r.get("ctxTokens", 0) for r in recs) / max(1, len(recs))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--out", default="bench/out")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    runs = [(name(f), load(f)) for f in a.files]
    runs = [(n, r) for n, r in runs if r]

    # 1) accuracy vs mean context tokens — the headline plot
    fig, ax = plt.subplots(figsize=(7, 4.5))
    for n, recs in runs:
        ax.scatter(mean_ctx(recs), acc(recs) * 100, s=90, zorder=3)
        ax.annotate(f"{n} ({acc(recs)*100:.0f}%, n={len(recs)})",
                    (mean_ctx(recs), acc(recs) * 100),
                    textcoords="offset points", xytext=(8, 4), fontsize=8)
    ax.set_xlabel("mean context tokens per question")
    ax.set_ylabel("accuracy %")
    ax.set_title("Accuracy vs context tokens (same answer+judge model)")
    ax.grid(alpha=0.3)
    fig.tight_layout()
    fig.savefig(out / "accuracy_vs_tokens.png", dpi=150)

    # 2) per-question-type grouped bars
    types = sorted({r.get("type", "?") for _, recs in runs for r in recs})
    if types:
        fig, ax = plt.subplots(figsize=(9, 4.5))
        w = 0.8 / max(1, len(runs))
        x = range(len(types))
        for i, (n, recs) in enumerate(runs):
            vals = []
            for t in types:
                sub = [r for r in recs if r.get("type") == t]
                vals.append(acc(sub) * 100 if sub else 0)
            ax.bar([xi + i * w for xi in x], vals, w, label=n)
        ax.set_xticks([xi + 0.4 for xi in x])
        ax.set_xticklabels(types, rotation=20, ha="right", fontsize=8)
        ax.set_ylabel("accuracy %")
        ax.set_title("Accuracy by question type")
        ax.legend(fontsize=8)
        ax.grid(axis="y", alpha=0.3)
        fig.tight_layout()
        fig.savefig(out / "accuracy_by_type.png", dpi=150)

    print(f"wrote {out}/accuracy_vs_tokens.png, {out}/accuracy_by_type.png")


if __name__ == "__main__":
    main()
