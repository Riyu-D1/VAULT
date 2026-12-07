#!/usr/bin/env python3
"""Generate the Kaggle notebooks under bench/kaggle/<name>/<name>.ipynb.

Each notebook is a thin driver: clone the pinned repo, install deps, start
local OpenAI-compatible servers (vLLM/llama.cpp + sentence-transformers),
then call the matching function in bench/kaggle/lib/pipeline.py. All heavy
logic lives in lib/ so notebooks stay readable and the pipeline is testable.

Run:  python bench/kaggle/gen_notebooks.py
"""

import json
from pathlib import Path

ROOT = Path(__file__).parent
COMMIT = "bba03657fb4749bf0b2e5b8954f61d8dbe5f9ca7"  # update when regenerating


def md(src):
    return {"cell_type": "markdown", "metadata": {}, "source": src.splitlines(keepends=True)}


def code(src):
    return {"cell_type": "code", "execution_count": None, "metadata": {},
            "outputs": [], "source": src.splitlines(keepends=True)}


HEADER = """\
import os, sys, json, pathlib, subprocess

# ───────────── Config — edit me ─────────────
REPO_URL    = os.environ.get("ENGRAM_REPO", "https://github.com/Riyu-D1/VAULT.git")
COMMIT      = os.environ.get("ENGRAM_COMMIT", "{commit}")   # pinned commit
SUBSET      = {subset}            # e.g. 50 → quick run; None → full benchmark
LLM_MODEL   = os.environ.get("BENCH_LLM_MODEL", "Qwen/Qwen2.5-32B-Instruct-AWQ")
EMBED_MODEL = os.environ.get("BENCH_EMBED_MODEL", "nomic-ai/nomic-embed-text-v1.5")
USE_MOCK    = False               # True → mock LLM, smoke-test plumbing on CPU
BUDGET      = 3000                # context budget in tokens for all systems
TIME_BUDGET_HOURS = float(os.environ.get("BENCH_TIME_BUDGET_HOURS", "0"))  # 0 → no graceful stop

if TIME_BUDGET_HOURS:
    import time
    os.environ["BENCH_DEADLINE_EPOCH"] = str(time.time() + TIME_BUDGET_HOURS * 3600)
    print("benchmark deadline:", time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(os.environ["BENCH_DEADLINE_EPOCH"]))))
"""

SECRETS_AND_CLONE = """\
# ───────── Secrets (Kaggle → Add-ons → Secrets) + clone pinned repo ─────────
def _secret(name):
    try:
        from kaggle_secrets import UserSecretsClient
        return UserSecretsClient().get_secret(name)
    except Exception:
        return os.environ.get(name, "")

for _n in ("ENGRAM_REPO", "ENGRAM_COMMIT", "OPENAI_API_KEY", "HF_TOKEN",
           "NEO4J_URI", "NEO4J_USER", "NEO4J_PASSWORD"):
    _v = _secret(_n)
    if _v:
        os.environ[_n] = _v
if os.environ.get("OPENAI_API_KEY"):
    os.environ.setdefault("BENCH_LLM_API_KEY", os.environ["OPENAI_API_KEY"])

REPO = os.environ.get("ENGRAM_REPO", REPO_URL)
COMMIT = os.environ.get("ENGRAM_COMMIT", COMMIT)
ON_KAGGLE = pathlib.Path("/kaggle/working").exists()
WORKDIR = pathlib.Path("/kaggle/working") if ON_KAGGLE else pathlib.Path("kaggle_work")
WORKDIR.mkdir(exist_ok=True)

# Kaggle versions are fresh containers. When the previous version's output is
# attached through kernel_sources (self-chaining), restore its incremental
# results before benchmarking so completed questions are skipped.
if ON_KAGGLE:
    import shutil
    _inroot = pathlib.Path("/kaggle/input")
    for _prior in sorted(_inroot.glob("*/results")) if _inroot.exists() else []:
        shutil.copytree(_prior, WORKDIR / "results", dirs_exist_ok=True)
        print("restored prior results from", _prior)
        break

REPO_DIR = pathlib.Path("/tmp/engram") if ON_KAGGLE else WORKDIR / "engram"
os.environ["ENGRAM_REPO_DIR"] = str(REPO_DIR)

def _sh(c, check=True):
    print("$", c, flush=True)
    r = subprocess.run(c, shell=True)
    if check and r.returncode:
        raise RuntimeError(f"failed: {c}")

if not (REPO_DIR / ".git").exists():
    _sh(f"git clone {REPO} {REPO_DIR}")
_sh(f"git -C {REPO_DIR} fetch origin {COMMIT}", check=False)
_sh(f"git -C {REPO_DIR} checkout {COMMIT}")
os.environ["ENGRAM_COMMIT"] = COMMIT
sys.path.insert(0, str(REPO_DIR / "bench" / "kaggle" / "lib"))
print("repo:", REPO_DIR)
"""

SETUP = """\
# ───────── Install Node, repo deps, Python deps ─────────
from nbcommon import install_node, gpu_info, bench_env_check
bench_env_check()
install_node()
_sh(f"cd {REPO_DIR} && npm ci")
# python deps: embed server + LLM
_sh(f"{sys.executable} -m pip install -q sentence-transformers fastapi uvicorn tiktoken")
try:
    import vllm  # noqa
except ImportError:
    if gpu_info() != "none":
        _sh(f"{sys.executable} -m pip install -q vllm", check=False)  # ~2GB
    else:
        _sh(f"{sys.executable} -m pip install -q 'llama-cpp-python[server]' --extra-index-url https://abetlen.github.io/llama-cpp-python/whl/cpu", check=False)
"""

SERVERS = """\
# ───────── Start local LLM + embeddings (OpenAI-compatible) ─────────
from servers import start_llm, start_embed, verify_llm_canary
from nbcommon import gpu_info

if USE_MOCK:
    os.environ["BENCH_MOCK_LLM"] = "1"

llm_proc = start_llm(LLM_MODEL, backend="none" if USE_MOCK else "auto")
embed_proc = start_embed(EMBED_MODEL)
if not USE_MOCK:
    verify_llm_canary(LLM_MODEL)
"""

FINISH = """\
# ───────── Summary + outputs (in /kaggle/working/results) ─────────
from nbcommon import print_summary, RESULTS_DIR
summary = print_summary()
!ls -la {RESULTS_DIR}
"""

# per-benchmark run cells
RUN_LME = """\
# ───────── LongMemEval-S: every system, same answer+judge model ─────────
from pipeline import run_lme
run_lme(systems=SYSTEMS, subset=SUBSET, stride=STRIDE, budget=BUDGET,
        answer=LLM_MODEL, judge=LLM_MODEL)
"""

RUN_LOCOMO = """\
# ───────── LoCoMo: every system, same answer+judge model ─────────
from pipeline import run_locomo
run_locomo(systems=SYSTEMS, subset=SUBSET, budget=BUDGET,
           answer=LLM_MODEL, judge=LLM_MODEL)
"""

RUN_AGENT = """\
# ───────── Agent token-efficiency eval (deterministic + LLM variants) ─────────
from pipeline import run_agent
run_agent(llm=None if USE_MOCK else LLM_MODEL, tag="kaggle")
"""

RUN_ALL = """\
# ───────── Everything in sequence ─────────
from pipeline import run_all
run_all(subset=SUBSET, systems=SYSTEMS, answer=None if USE_MOCK else LLM_MODEL)
"""

CONFIG_TAIL = 'SYSTEMS    = ["engram", "engram-bm25", "engram-vec", "naive-rag",\n             "naive-fts", "fullctx", "oracle", "mem0",\n             "basic-memory", "hindsight-py", "graphiti"]\nSTRIDE     = 1                    # e.g. 5 → every 5th question'


def nb(title, cells):
    return {
        "cells": cells,
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python", "version": "3.10"},
        },
        "nbformat": 4, "nbformat_minor": 5,
    }


def write(name, title, run_cell, desc, subset_default="None"):
    d = ROOT / name
    d.mkdir(exist_ok=True)
    nbj = nb(title, [
        md(f"# {title}\n\n{desc}\n\nOutputs → `/kaggle/working/results/` "
           "(*.jsonl rows, *.meta.json, summary.json). Resumable: re-running the "
           "kernel continues from completed questions."),
        code(HEADER.format(commit=COMMIT, subset=subset_default) + "\n" + CONFIG_TAIL),
        code(SECRETS_AND_CLONE),
        code(SETUP),
        code(SERVERS),
        code(run_cell),
        code(FINISH),
    ])
    (d / f"{name}.ipynb").write_text(json.dumps(nbj, indent=1))
    slug_name = name.replace("_", "-")
    (d / "kernel-metadata.json").write_text(json.dumps({
        "id": f"YOUR-USERNAME/engram-{slug_name}",
        "title": f"engram-{slug_name}",
        "code_file": f"{name}.ipynb",
        "language": "python",
        "kernel_type": "notebook",
        "is_private": True,
        "enable_gpu": True,
        "enable_tpu": False,
        "enable_internet": True,
        "machine_shape": "NvidiaTeslaT4",
        "dataset_sources": [],
        "competition_sources": [],
        "kernel_sources": [],
    }, indent=2))
    print(f"wrote {d}/{name}.ipynb + kernel-metadata.json")


write("longmemeval", "Engram — LongMemEval-S",
      RUN_LME,
      "Runs LongMemEval-S across Engram and all baseline/competitor systems "
      "with one shared local answer+judge model.")
write("locomo", "Engram — LoCoMo",
      RUN_LOCOMO,
      "Runs the LoCoMo long-conversation benchmark (categories 1–4) across "
      "Engram and all baseline/competitor systems.")
write("agent_tokens", "Engram — Agent Token Efficiency",
      RUN_AGENT,
      "Deterministic + LLM agent task suite measuring accuracy and context "
      "tokens: Engram progressive-disclosure tools vs raw file reading.")
write("run_all", "Engram — All Benchmarks",
      RUN_ALL,
      "Runs LongMemEval-S, LoCoMo, and the agent token-efficiency eval "
      "sequentially in one kernel session.",
      subset_default="None")
