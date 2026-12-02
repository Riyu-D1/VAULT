"""Start local OpenAI-compatible servers for answering/judging + embeddings.

LLM: prefers vLLM (T4/A100). Falls back to llama-cpp-python's server when
vLLM can't run (e.g. P100 sm60 or no GPU). Both expose /v1/chat/completions.

Embeddings: a small FastAPI shim around sentence-transformers exposing
/v1/embeddings — runs on CPU, so it works in every environment.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

from nbcommon import (
    EMBED_BASE_URL, EMBED_MODEL, EMBED_PORT, LLM_BASE_URL, LLM_MODEL, LLM_PORT,
    gpu_info, wait_http,
)

LOG_DIR = Path(os.environ.get("BENCH_OUT_ROOT", "/kaggle/working" if Path("/kaggle/working").exists() else "kaggle_out")) / "logs"
LOG_DIR.mkdir(parents=True, exist_ok=True)


def _spawn(cmd: list[str], log: str, env: dict | None = None) -> subprocess.Popen:
    print("$ " + " ".join(cmd))
    f = open(LOG_DIR / log, "w")
    return subprocess.Popen(cmd, stdout=f, stderr=subprocess.STDOUT, env=env)


def _gpu_lines() -> list[str]:
    info = gpu_info()
    return [] if info == "none" else [ln for ln in info.splitlines() if ln.strip()]


def _ensure_llama_cpp() -> bool:
    """Install the fallback only when needed.

    Installing it unconditionally costs minutes on every GPU run; installing it
    lazily still prevents the v1 failure mode where a vLLM startup failure was
    unrecoverable because llama_cpp was absent.
    """
    try:
        import llama_cpp  # noqa: F401
        return True
    except ImportError:
        pass
    cmd = [
        sys.executable, "-m", "pip", "install", "-q", "llama-cpp-python[server]",
        "--extra-index-url", "https://abetlen.github.io/llama-cpp-python/whl/cpu",
    ]
    print("$ " + " ".join(cmd))
    subprocess.run(cmd, check=False)
    try:
        import llama_cpp  # noqa: F401
        return True
    except ImportError:
        return False


def start_llm(model: str = LLM_MODEL, port: int = LLM_PORT, backend: str = "auto") -> subprocess.Popen | None:
    """backend: auto | vllm | llama.cpp | none (mock/external). Returns proc or None."""
    if backend == "none" or os.environ.get("BENCH_MOCK_LLM") == "1":
        print("LLM backend: mock/external — no server started")
        return None
    gpus = _gpu_lines()
    if backend in ("auto", "vllm"):
        try:
            import vllm  # noqa: F401
            gpu_mem = "0.90" if not any("T4" in g for g in gpus) else "0.85"
            tp = int(os.environ.get("BENCH_VLLM_TP", str(max(1, len(gpus)))))
            cmd = [
                sys.executable, "-m", "vllm.entrypoints.openai.api_server",
                "--model", model, "--port", str(port),
                "--max-model-len", os.environ.get("BENCH_MAX_CTX", "24576"),
                "--gpu-memory-utilization", gpu_mem,
                "--tensor-parallel-size", str(tp),
                "--max-num-seqs", os.environ.get("BENCH_VLLM_MAX_NUM_SEQS", "32"),
                "--disable-log-requests",
            ]
            if any(("T4" in g or "P100" in g) for g in gpus):
                cmd += ["--dtype", "half"]
            proc = _spawn(cmd, "vllm.log")
            if wait_http(f"{LLM_BASE_URL}/models", timeout=2700, proc=proc):
                print(f"vLLM serving {model} on :{port} (tensor_parallel={tp})")
                return proc
            proc.terminate()
            if backend == "vllm":
                raise RuntimeError("vLLM failed to become ready; see logs/vllm.log")
        except ImportError:
            if backend == "vllm":
                raise
            print("vllm not installed — trying llama.cpp")
    # llama.cpp fallback (works on P100 + CPU). Model must be a GGUF repo/file.
    if not _ensure_llama_cpp():
        raise RuntimeError("vLLM did not start and the llama.cpp fallback could not be installed")
    gguf = os.environ.get("BENCH_GGUF_MODEL", "bartowski/Qwen2.5-7B-Instruct-GGUF")
    gguf_file = os.environ.get("BENCH_GGUF_FILE", "Qwen2.5-7B-Instruct-Q4_K_M.gguf")
    proc = _spawn(
        [sys.executable, "-m", "llama_cpp.server",
         "--hf_model_repo_id", gguf, "--model", gguf_file,
         "--port", str(port), "--n_ctx", os.environ.get("BENCH_MAX_CTX", "16384"),
         "--n_gpu_layers", "-1" if gpu_info() != "none" else "0"],
        "llamacpp.log",
    )
    if not wait_http(f"{LLM_BASE_URL}/models", timeout=2700, proc=proc):
        raise RuntimeError("llama.cpp server failed to become ready; see logs/llamacpp.log")
    print(f"llama.cpp serving {gguf}/{gguf_file} on :{port}")
    return proc


def start_embed(model: str = EMBED_MODEL, port: int = EMBED_PORT) -> subprocess.Popen:
    script = Path(__file__).with_name("embed_server.py")
    proc = _spawn([sys.executable, str(script), model, str(port)], "embed.log")
    if not wait_http(f"{EMBED_BASE_URL.replace('/v1', '')}/health", timeout=900, proc=proc):
        raise RuntimeError("embed server failed to become ready; see logs/embed.log")
    print(f"embeddings serving {model} on :{port}")
    return proc
