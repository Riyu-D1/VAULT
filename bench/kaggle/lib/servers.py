"""Start local OpenAI-compatible servers for answering/judging + embeddings.

LLM: prefers vLLM (T4/A100). Falls back to llama-cpp-python's server when
vLLM can't run (e.g. P100 sm60 or no GPU). Both expose /v1/chat/completions.

Embeddings: a small FastAPI shim around sentence-transformers exposing
/v1/embeddings — uses a spare GPU when available and CPU otherwise.
"""

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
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
            is_t4 = any("T4" in g for g in gpus)
            gpu_mem = os.environ.get("BENCH_VLLM_GPU_MEM", "0.80" if is_t4 else "0.90")
            tp = int(os.environ.get("BENCH_VLLM_TP", str(max(1, len(gpus)))))
            cmd = [
                sys.executable, "-m", "vllm.entrypoints.openai.api_server",
                "--model", model, "--port", str(port),
                "--max-model-len", os.environ.get("BENCH_MAX_CTX", "8192" if "32B" in model else "32768"),
                "--gpu-memory-utilization", gpu_mem,
                "--tensor-parallel-size", str(tp),
                "--max-num-seqs", os.environ.get("BENCH_VLLM_MAX_NUM_SEQS", "2" if "32B" in model else ("8" if is_t4 else "32")),
                "--disable-log-requests",
            ]
            if any(("T4" in g or "P100" in g) for g in gpus):
                cmd += ["--dtype", "half"]
            proc = _spawn(cmd, "vllm.log")
            if wait_http(f"{LLM_BASE_URL}/models", timeout=2700, proc=proc):
                print(f"vLLM serving {model} on :{port} (tensor_parallel={tp})")
                return proc
            proc.terminate()
            try:
                proc.wait(timeout=30)
            except Exception:
                proc.kill()
            # A 32B AWQ pair is the preferred quality point on 2xT4, but Kaggle
            # GPU memory varies enough that we must not burn the whole run when
            # profiling or fragmentation makes it impossible. Fall back once to
            # a 14B AWQ single-GPU model before considering llama.cpp.
            if backend == "auto" and "32B" in model:
                fallback = os.environ.get("BENCH_LLM_FALLBACK_MODEL", "Qwen/Qwen2.5-14B-Instruct-AWQ")
                print(f"vLLM could not fit/start {model}; falling back to {fallback} on one GPU")
                # The 14B fallback is intentionally single-GPU: on 2xT4 the
                # second device remains available for embeddings/retrieval, and
                # a small AWQ model does not need tensor-parallel communication.
                old_tp = os.environ.get("BENCH_VLLM_TP")
                os.environ["BENCH_VLLM_TP"] = "1"
                try:
                    return start_llm(fallback, port, backend)
                finally:
                    if old_tp is None:
                        os.environ.pop("BENCH_VLLM_TP", None)
                    else:
                        os.environ["BENCH_VLLM_TP"] = old_tp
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
    env = os.environ.copy()
    env.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")
    proc = _spawn([sys.executable, str(script), model, str(port)], "embed.log", env=env)
    health_url = f"{EMBED_BASE_URL.replace('/v1', '')}/health"
    if not wait_http(health_url, timeout=900, proc=proc):
        raise RuntimeError("embed server failed to become ready; see logs/embed.log")
    try:
        with urllib.request.urlopen(health_url, timeout=30) as r:
            print("embedding health:", r.read().decode()[:500])
    except Exception as e:
        raise RuntimeError(f"embed server health check failed after startup: {e}") from e
    print(f"embeddings serving {model} on :{port}")
    return proc


def verify_llm_canary(model: str = LLM_MODEL, port: int = LLM_PORT, timeout: int = 180) -> None:
    """Run one tiny completion after embeddings have allocated their memory.

    `/models` only proves the API process is listening; the v2 smoke showed that
    the engine can still die on the first real inference when the embedder takes
    the remaining T4 memory. A canary turns that infrastructure failure into an
    immediate notebook error instead of hours of per-question fetch failures.
    """
    url = f"http://localhost:{port}/v1/chat/completions"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": "Reply with exactly: ok"}],
        "temperature": 0,
        "max_tokens": 4,
        "seed": 0,
    }
    body = json.dumps(payload).encode()
    headers = {"Content-Type": "application/json"}
    if os.environ.get("BENCH_LLM_API_KEY"):
        headers["Authorization"] = f"Bearer {os.environ['BENCH_LLM_API_KEY']}"
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.loads(r.read().decode())
        text = data.get("choices", [{}])[0].get("message", {}).get("content", "")
        print(f"llm canary ok on :{port}: {text[:40]!r}")
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, KeyError, IndexError) as e:
        raise RuntimeError(f"LLM canary failed after server startup; see logs/vllm.log ({e})") from e
