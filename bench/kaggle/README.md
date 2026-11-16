# Running the Engram benchmarks on Kaggle

All benchmark runs happen on Kaggle's free GPU notebooks — nothing needs a
paid API key. Models are served locally inside each notebook (vLLM on T4 /
A100, llama.cpp fallback on P100 or CPU), answering **and** judging share the
same model for fairness, and every run writes resumable per-question JSONL
checkpoints to `/kaggle/working/results/`.

## What's here

| path | purpose |
|---|---|
| `longmemeval/` | `longmemeval.ipynb` + `kernel-metadata.json` — LongMemEval-S across all systems |
| `locomo/` | `locomo.ipynb` + `kernel-metadata.json` — LoCoMo cats 1–4 |
| `agent_tokens/` | `agent_tokens.ipynb` + `kernel-metadata.json` — agent token-efficiency eval |
| `run_all/` | `run_all.ipynb` + `kernel-metadata.json` — everything in sequence |
| `lib/nbcommon.py` | env/secrets/datasets/checkpoint/result helpers |
| `lib/servers.py` | starts the local LLM (vLLM→llama.cpp) + embed server |
| `lib/embed_server.py` | OpenAI-compatible `/v1/embeddings` via sentence-transformers (CPU-safe) |
| `lib/competitors.py` | mem0 / basic-memory / hindsight / graphiti adapters (best-effort, SKIP on failure) |
| `lib/pipeline.py` | `run_lme()`, `run_locomo()`, `run_agent()`, `run_all()` |
| `gen_notebooks.py` | regenerates the four .ipynb files (run after editing) |

## One-time setup (your machine)

```bash
pip install kaggle
mkdir -p ~/.kaggle && cp ~/Downloads/kaggle.json ~/.kaggle/  # API token from kaggle.com → Settings
chmod 600 ~/.kaggle/kaggle.json
```

## Push the repo somewhere Kaggle can reach it

Notebooks `git clone` Engram at a pinned commit. Push your repo to GitHub
(any private/public remote works) and edit each notebook's config cell:

```python
REPO_URL = "https://github.com/you/engram.git"
COMMIT   = "<commit hash>"   # already pinned to the harness commit
```

Or set them as Kaggle Secrets named `ENGRAM_REPO` / `ENGRAM_COMMIT` (Settings
→ Add-ons → Secrets) — the notebook reads them automatically.

## Optional: Kaggle Secrets

Add via Kaggle → your kernel → Add-ons → Secrets. All optional:

| secret | effect |
|---|---|
| `ENGRAM_REPO`, `ENGRAM_COMMIT` | which repo/commit to clone |
| `OPENAI_API_KEY` | sets `BENCH_LLM_API_KEY` — only needed if you point `BENCH_LLM_BASE_URL` at a hosted API instead of the in-notebook server |
| `HF_TOKEN` | for gated HF dataset/model downloads |
| `NEO4J_URI`/`NEO4J_USER`/`NEO4J_PASSWORD` | enables the graphiti (Zep) adapter; skipped otherwise |

No secret is ever printed or written to results.

## Push + run a kernel

```bash
cd bench/kaggle/longmemeval
# edit kernel-metadata.json "id" to "<your-username>/engram-longmemeval"
kaggle kernels push
kaggle kernels status <your-username>/engram-longmemeval   # poll until complete
```

Repeat for `locomo/`, `agent_tokens/`, or just push `run_all/` once.
GPU is already enabled in each `kernel-metadata.json`; Kaggle assigns
T4×2 or P100 (~30 GPU-hours/week, 12 h max per session).

### Quick smoke first

Set `SUBSET = 5` (or `50`) in the config cell — a 5-question run finishes in
minutes and validates the full ingest → retrieve → answer → judge →
checkpoint loop. On a CPU-only kernel set `USE_MOCK = True` to skip the LLM
server entirely.

### Resuming a timed-out session

Every question appends one line to `/kaggle/working/results/<run>.jsonl`.
If the session hits the 12 h limit, just `kaggle kernels push` again — the
notebook skips completed qids, strips transient `error` rows, and retries
only what's missing.

## Download results + aggregate

```bash
kaggle kernels output <your-username>/engram-longmemeval -p results/longmemeval
kaggle kernels output <your-username>/engram-locomo     -p results/locomo
kaggle kernels output <your-username>/engram-agent_tokens -p results/agent_tokens

python bench/aggregate.py results/longmemeval results/locomo results/agent_tokens \
    --out bench/RESULTS.md
```

`aggregate.py` merges the folders, drops infra-error rows, and writes
accuracy/F1/token/latency tables, per-category breakdowns, run metadata
(models, seed, commit, GPU, timings), published competitor reference scores,
and `bench/charts/<dataset>/*.png`.

## Systems under test

- **TS harness** (`bench/run.ts`): `engram`, `engram-bm25`, `engram-vec`
  (ablations), `naive-rag`, `naive-fts`, `fullctx`, `oracle`, `hindsight`
- **Python adapters** (`lib/competitors.py`): `mem0`, `basic-memory`,
  `hindsight-py`, `graphiti` — best-effort; a system that can't run on the
  kernel (e.g. graphiti without a graph DB) is recorded as SKIPPED in
  `results/<dataset>_<system>.skipped.txt`, never faked.

## Local verification (no GPU needed)

```bash
BENCH_MOCK_LLM=1 ENGRAM_EMBED_BACKEND=none BENCH_DATA_DIR=bench/fixtures \
BENCH_OUT_DIR=/tmp/out BENCH_WORK_DIR=/tmp/work \
npx tsx bench/run.ts --dataset lme_s --system engram --subset 5

python bench/aggregate.py /tmp/out --out /tmp/RESULTS.md
```

CI runs exactly this on every push (5 questions, mocked LLM, fixture data).
