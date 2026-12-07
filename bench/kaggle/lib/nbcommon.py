"""Shared helpers for Engram Kaggle benchmark notebooks.

Imported from the cloned repo inside each notebook:
    import sys; sys.path.insert(0, REPO_DIR + "/bench/kaggle/lib")
    from nbcommon import *

Everything writable goes under OUT_DIR (/kaggle/working on Kaggle, ./kaggle_out
locally) so checkpoints and results survive session restarts.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

# ---------------- paths / config ----------------

ON_KAGGLE = Path("/kaggle/working").exists()
OUT_DIR = Path(os.environ.get("BENCH_OUT_ROOT", "/kaggle/working" if ON_KAGGLE else "kaggle_out"))
RESULTS_DIR = OUT_DIR / "results"       # *.jsonl rows + *.meta.json, one pair per run
DATA_DIR = OUT_DIR / "data"             # downloaded datasets (checkpointed)
WORK_DIR = OUT_DIR / "bench_work"       # per-question scratch vaults (checkpointed)
REPO_DIR = Path(os.environ.get("ENGRAM_REPO_DIR", "/kaggle/working/engram" if ON_KAGGLE else "."))
for d in (RESULTS_DIR, DATA_DIR, WORK_DIR):
    d.mkdir(parents=True, exist_ok=True)

# Repo to install. Set ENGRAM_REPO / ENGRAM_COMMIT via Kaggle Secrets or edit
# the config cell in the notebook.
REPO_URL = os.environ.get("ENGRAM_REPO", "https://github.com/Riyu-D1/VAULT.git")
COMMIT = os.environ.get("ENGRAM_COMMIT", "main")

LLM_MODEL = os.environ.get("BENCH_LLM_MODEL", "Qwen/Qwen2.5-32B-Instruct-AWQ")
EMBED_MODEL = os.environ.get("BENCH_EMBED_MODEL", "nomic-ai/nomic-embed-text-v1.5")
LLM_PORT = int(os.environ.get("BENCH_LLM_PORT", "8000"))
EMBED_PORT = int(os.environ.get("BENCH_EMBED_PORT", "8001"))
LLM_BASE_URL = f"http://localhost:{LLM_PORT}/v1"
EMBED_BASE_URL = f"http://localhost:{EMBED_PORT}/v1"

DATASET_URLS = {
    "longmemeval_s_cleaned.json": os.environ.get(
        "LME_S_URL",
        "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_s_cleaned.json",
    ),
    "longmemeval_oracle.json": os.environ.get(
        "LME_ORACLE_URL",
        "https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned/resolve/main/longmemeval_oracle.json",
    ),
    "locomo10.json": os.environ.get(
        "LOCOMO_URL",
        "https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json",
    ),
}

# ---------------- secrets ----------------

def secret(name: str) -> str:
    """Kaggle Secrets → env var → ''. Never raises, never prints the value."""
    try:
        from kaggle_secrets import UserSecretsClient  # type: ignore
        v = UserSecretsClient().get_secret(name)
        if v:
            return v
    except Exception:
        pass
    return os.environ.get(name, "")


def apply_secrets() -> dict:
    """Map Kaggle secrets into the env vars the harness understands."""
    out = {}
    if (k := secret("OPENAI_API_KEY")):
        os.environ.setdefault("BENCH_LLM_API_KEY", k)
        out["BENCH_LLM_API_KEY"] = "***"
    for sec, env in [("ENGRAM_REPO", "ENGRAM_REPO"), ("ENGRAM_COMMIT", "ENGRAM_COMMIT"),
                     ("HF_TOKEN", "HF_TOKEN"), ("BENCH_LLM_BASE_URL", "BENCH_LLM_BASE_URL")]:
        if (v := secret(sec)):
            os.environ[env] = v
            out[env] = v if "TOKEN" not in env and "KEY" not in env else "***"
    return out

# ---------------- system info ----------------

def gpu_info() -> str:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
            text=True, timeout=15,
        ).strip()
        return out or "none"
    except Exception:
        return "none"


def run_env(extra: dict | None = None) -> dict:
    """Env for bench subprocesses: wires LLM/embed endpoints, out/work dirs,
    GPU + commit metadata into the TS harness."""
    env = os.environ.copy()
    env.update({
        "BENCH_LLM_BASE_URL": LLM_BASE_URL,
        "BENCH_OUT_DIR": str(RESULTS_DIR),
        "BENCH_WORK_DIR": str(WORK_DIR),
        "BENCH_DATA_DIR": str(DATA_DIR),
        "BENCH_GPU": gpu_info(),
        "ENGRAM_COMMIT": COMMIT,
        "ENGRAM_EMBED_BASE_URL": EMBED_BASE_URL,
        "ENGRAM_EMBED_BACKEND": "openai",
        "ENGRAM_EMBED_OPENAI_MODEL": EMBED_MODEL,
    })
    env.update(extra or {})
    return env

# ---------------- process helpers ----------------

def sh(cmd: str, env: dict | None = None, check: bool = True) -> subprocess.CompletedProcess:
    print(f"$ {cmd}", flush=True)
    p = subprocess.run(cmd, shell=True, env=env, text=True,
                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if p.stdout:
        print(p.stdout[-6000:])
    if check and p.returncode != 0:
        raise RuntimeError(f"command failed ({p.returncode}): {cmd}")
    return p


def wait_http(url: str, timeout: int = 1800, proc: subprocess.Popen | None = None) -> bool:
    t0 = time.time()
    while time.time() - t0 < timeout:
        if proc and proc.poll() is not None:
            print(f"server exited with {proc.returncode}")
            return False
        try:
            if urllib.request.urlopen(url, timeout=5).status == 200:
                return True
        except Exception:
            pass
        time.sleep(5)
    return False

# ---------------- repo setup ----------------

def install_node() -> str:
    """Node 20 tarball → /opt/node, returns prepended PATH. No-op if node exists."""
    if shutil.which("node"):
        print(subprocess.check_output(["node", "--version"], text=True).strip())
        return os.environ["PATH"]
    node_dir = Path("/opt/node")
    if not (node_dir / "bin/node").exists():
        v = os.environ.get("NODE_VERSION", "v20.18.0")
        sh(f"curl -fsSL https://nodejs.org/dist/{v}/node-{v}-linux-x64.tar.xz -o /tmp/node.tar.xz")
        node_dir.mkdir(parents=True, exist_ok=True)
        sh(f"tar -xJf /tmp/node.tar.xz -C {node_dir} --strip-components=1")
    os.environ["PATH"] = f"{node_dir}/bin:" + os.environ["PATH"]
    print(subprocess.check_output(["node", "--version"], text=True).strip())
    return os.environ["PATH"]


def clone_repo(repo_url: str | None = None, commit: str | None = None) -> Path:
    repo_url = repo_url or REPO_URL
    commit = commit or COMMIT
    if not (REPO_DIR / ".git").exists():
        sh(f"git clone {repo_url} {REPO_DIR}")
    sh("git fetch origin", env=None, check=False)
    sh(f"git -C {REPO_DIR} fetch origin {commit}", check=False)
    sh(f"git -C {REPO_DIR} checkout {commit}")
    install_node()
    sh("npm ci", env={**os.environ, "PATH": os.environ["PATH"]}, check=True)
    return REPO_DIR


def bench_env_check() -> dict:
    info = {
        "gpu": gpu_info(),
        "python": sys.version.split()[0],
        "on_kaggle": ON_KAGGLE,
        "out_dir": str(OUT_DIR),
    }
    print(json.dumps(info, indent=2))
    return info

# ---------------- datasets ----------------

def ensure_datasets(*names: str) -> list[Path]:
    """Download official dataset files into DATA_DIR (skips existing → resume-safe)."""
    out = []
    for name in names:
        dest = DATA_DIR / name
        out.append(dest)
        if dest.exists() and dest.stat().st_size > 0:
            print(f"dataset {name}: {dest.stat().st_size / 1e6:.1f} MB (cached)")
            continue
        url = DATASET_URLS[name]
        print(f"downloading {name} from {url}")
        req = urllib.request.Request(url)
        if (tok := os.environ.get("HF_TOKEN") or secret("HF_TOKEN")):
            req.add_header("Authorization", f"Bearer {tok}")
        tmp = dest.with_suffix(".part")
        with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as f:
            shutil.copyfileobj(r, f)
        tmp.rename(dest)
        print(f"dataset {name}: {dest.stat().st_size / 1e6:.1f} MB")
    return out

# ---------------- resume helpers ----------------

def done_qids(results_file: Path) -> set:
    if not results_file.exists():
        return set()
    ids = set()
    for line in results_file.read_text().splitlines():
        try:
            ids.add(json.loads(line)["qid"])
        except Exception:
            pass
    return ids


def strip_error_rows(results_file: Path) -> int:
    """Drop transient infra-error rows so a resumed run retries them."""
    if not results_file.exists():
        return 0
    kept, dropped = [], 0
    for line in results_file.read_text().splitlines():
        try:
            r = json.loads(line)
            hyp = str(r.get("hypothesis", ""))
            if (r.get("error") or hyp.startswith(("ERROR", "TypeError", "fetch failed"))
                    or "TypeError: fetch failed" in hyp[:160]):
                dropped += 1
                continue
        except Exception:
            dropped += 1
            continue
        kept.append(line)
    results_file.write_text("\n".join(kept) + ("\n" if kept else ""))
    return dropped

# ---------------- result summaries ----------------

def summarize_run(results_file: Path) -> dict:
    rows = [json.loads(l) for l in results_file.read_text().splitlines() if l.strip()]
    valid = [r for r in rows if not r.get("error")]
    n = len(valid)
    if not n:
        return {"run": results_file.stem, "n": 0}
    by = {}
    for r in valid:
        t = by.setdefault(r.get("type", "?"), [0, 0])
        t[0] += bool(r["correct"]); t[1] += 1
    return {
        "run": results_file.stem,
        "n": n,
        "accuracy": round(sum(r["correct"] for r in valid) / n, 4),
        "f1": round(sum(r.get("f1", 0) for r in valid) / n, 4),
        "ctx_tokens": round(sum(r["ctxTokens"] for r in valid) / n),
        "prompt_tokens": round(sum(r["promptTokens"] for r in valid) / n),
        "retrieval_ms": round(sum(r["retrievalMs"] for r in valid) / n, 1),
        "answer_ms": round(sum(r["answerMs"] for r in valid) / n),
        "per_type": {k: f"{v[0]}/{v[1]}" for k, v in sorted(by.items())},
    }


def _is_retrieval_jsonl(results_file: Path) -> bool:
    """Retrieval probes use a different row schema from QA runs."""
    try:
        for line in results_file.read_text().splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            return "recallAll" in row or "goldRanks" in row
    except Exception:
        pass
    return False


def print_summary() -> dict:
    """Write one machine-readable summary for QA, retrieval, agent, and skips.

    Retrieval probes and QA rows share RESULTS_DIR but have different schemas;
    mixing them previously made the final summary cell fail after the run had
    already done the expensive work.
    """
    qa = []
    for f in sorted(RESULTS_DIR.glob("*.jsonl")):
        if _is_retrieval_jsonl(f):
            continue
        qa.append(summarize_run(f))

    retrieval = {}
    for f in sorted(RESULTS_DIR.glob("*.summary.json")):
        try:
            retrieval[f.name[:-len(".summary.json")]] = json.loads(f.read_text())
        except Exception:
            pass

    agents = []
    for f in sorted(RESULTS_DIR.glob("agent_tokens*.json")):
        try:
            agents.append(json.loads(f.read_text()))
        except Exception:
            pass

    skipped = {}
    for f in sorted(RESULTS_DIR.glob("*.skipped.txt")):
        skipped[f.name[:-len(".skipped.txt")]] = f.read_text().strip()

    out = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "qa": qa,
        "retrieval": retrieval,
        "agent_tokens": agents,
        "skipped": skipped,
    }
    print(json.dumps(out, indent=2))
    (RESULTS_DIR / "summary.json").write_text(json.dumps(out, indent=2))
    return out
