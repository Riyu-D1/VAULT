"""Start local OpenAI-compatible servers for answering/judging + embeddings.

LLM: prefers vLLM (T4/A100). Falls back to llama-cpp-python's server when
vLLM can't run (e.g. P100 sm60 or no GPU). Both expose /v1/chat/completions.

Embeddings: a small FastAPI shim around sentence-transformers exposing
/v1/embeddings — uses a spare GPU when available and CPU otherwise.
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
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


_APT_UPDATED = False


def _apt_install(packages: list[str]) -> None:
    """Install Debian/Ubuntu packages in the ephemeral Kaggle container."""
    global _APT_UPDATED
    if not shutil.which("apt-get"):
        raise RuntimeError("apt-get is unavailable; install PostgreSQL + pgvector another way")
    env = {**os.environ, "DEBIAN_FRONTEND": "noninteractive"}
    if not _APT_UPDATED:
        print("$ apt-get update -qq")
        subprocess.run(["apt-get", "update", "-qq"], check=True, env=env)
        _APT_UPDATED = True
    cmd = ["apt-get", "install", "-y", "-qq", *packages]
    print("$ " + " ".join(cmd))
    subprocess.run(cmd, check=True, env=env)


def _run_capture(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


def _as_postgres(args: list[str]) -> subprocess.CompletedProcess:
    """Run a command as the postgres OS user without sudo password prompts."""
    if shutil.which("runuser"):
        cmd = ["runuser", "-u", "postgres", "--", *args]
    else:
        cmd = ["su", "-s", "/bin/sh", "postgres", "-c", " ".join(shlex.quote(a) for a in args)]
    return _run_capture(cmd)


def _postgres_sql(sql: str, database: str = "postgres") -> str:
    p = _as_postgres(["psql", "-v", "ON_ERROR_STOP=1", "-X", "-A", "-t", "-q", "-d", database, "-c", sql])
    if p.returncode:
        raise RuntimeError(f"postgres SQL failed: {sql[:120]}\n{p.stdout[-2000:]}")
    return (p.stdout or "").strip()


def _postgres_major() -> str:
    out = subprocess.check_output(["psql", "--version"], text=True)
    m = re.search(r"psql \(PostgreSQL\) (\d+)", out)
    if not m:
        raise RuntimeError(f"could not parse PostgreSQL version from {out!r}")
    return m.group(1)


def _vector_extension_installed() -> bool:
    try:
        sharedir = Path(subprocess.check_output(["pg_config", "--sharedir"], text=True).strip())
        return (sharedir / "extension" / "vector.control").exists()
    except Exception:
        return False


def _install_pgvector() -> None:
    """Install pgvector from the distro when possible, otherwise build the pinned source."""
    if _vector_extension_installed():
        print("pgvector extension already installed")
        return
    major = _postgres_major()
    package = f"postgresql-{major}-pgvector"
    available = subprocess.run(
        f"apt-cache show {shlex.quote(package)} >/dev/null 2>&1", shell=True
    ).returncode == 0 if shutil.which("apt-cache") else False
    if available:
        _apt_install([package])
    else:
        print(f"{package} not packaged here; building pinned pgvector v0.8.3 from source")
        _apt_install([
            f"postgresql-server-dev-{major}", "build-essential", "git", "ca-certificates",
        ])
        build_dir = Path(tempfile.mkdtemp(prefix="pgvector-build-"))
        subprocess.run([
            "git", "clone", "--depth", "1", "--branch", "v0.8.3",
            "https://github.com/pgvector/pgvector.git", str(build_dir),
        ], check=True)
        subprocess.run(["make", "-C", str(build_dir), "-j2"], check=True)
        subprocess.run(["make", "-C", str(build_dir), "install"], check=True)
    if not _vector_extension_installed():
        raise RuntimeError("pgvector installation completed but vector.control is still missing")


def _start_postgres_cluster() -> None:
    """Start (and if necessary create) the Debian PostgreSQL cluster."""
    if shutil.which("pg_lsclusters"):
        clusters = [ln for ln in subprocess.check_output(["pg_lsclusters", "--no-header"], text=True).splitlines() if ln.strip()]
        if not clusters:
            major = _postgres_major()
            print(f"no PostgreSQL cluster exists; creating {major}/main")
            subprocess.run(["pg_createcluster", major, "main", "--start"], check=True)
            clusters = [ln for ln in subprocess.check_output(["pg_lsclusters", "--no-header"], text=True).splitlines() if ln.strip()]
        for ln in clusters:
            parts = ln.split()
            if len(parts) >= 4 and parts[3].lower() != "online":
                print(f"starting PostgreSQL cluster {parts[0]}/{parts[1]}")
                subprocess.run(["pg_ctlcluster", parts[0], parts[1], "start"], check=True)
    else:
        subprocess.run(["service", "postgresql", "start"], check=True)

    deadline = time.time() + 120
    while time.time() < deadline:
        ready = subprocess.run(["pg_isready", "-h", "127.0.0.1", "-p", "5432"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if ready.returncode == 0:
            try:
                _postgres_sql("SELECT 1")
                print("PostgreSQL is accepting local connections")
                return
            except Exception:
                pass
        time.sleep(2)
    raise RuntimeError("PostgreSQL did not become ready within 120 seconds")


def ensure_postgres_pgvector() -> str:
    """Install/start PostgreSQL + pgvector and return a local Hindsight database URL.

    Kaggle containers are ephemeral and private to this kernel. Localhost TCP is
    therefore switched to trust auth (no committed password) solely so the API
    process can connect to its database. The function verifies both pg_isready
    and `CREATE EXTENSION vector` before returning.
    """
    existing = os.environ.get("HINDSIGHT_API_DATABASE_URL", "")
    if existing.startswith(("postgresql://", "postgres://")):
        print("using preconfigured Hindsight PostgreSQL database")
        return existing

    if not shutil.which("psql"):
        _apt_install(["postgresql", "postgresql-contrib", "postgresql-server-dev-all"])
    _install_pgvector()
    _start_postgres_cluster()

    hba_file = Path(_postgres_sql("SHOW hba_file;"))
    hba = hba_file.read_text()
    marker = "# Hindsight benchmark ephemeral localhost trust"
    if marker not in hba:
        hba_file.write_text(
            marker + "\n"
            "local all all trust\n"
            "host all all 127.0.0.1/32 trust\n"
            "host all all ::1/128 trust\n"
            + hba
        )
        _postgres_sql("SELECT pg_reload_conf();")
        print("enabled trust auth for localhost-only benchmark PostgreSQL")

    # Wait until TCP auth and SQL are both healthy, not just the postmaster.
    deadline = time.time() + 60
    while time.time() < deadline:
        tcp = subprocess.run(
            ["psql", "-h", "127.0.0.1", "-U", "postgres", "-d", "postgres", "-X", "-A", "-t", "-q", "-c", "SELECT 1"],
            text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )
        if tcp.returncode == 0 and tcp.stdout.strip() == "1":
            break
        time.sleep(2)
    else:
        raise RuntimeError(f"PostgreSQL TCP health check failed: {tcp.stdout[-1000:]}")

    if _postgres_sql("SELECT count(*) FROM pg_database WHERE datname='hindsight'") != "1":
        p = _as_postgres(["createdb", "hindsight"])
        if p.returncode:
            raise RuntimeError(f"could not create hindsight database: {p.stdout[-1000:]}")
    _postgres_sql("CREATE EXTENSION IF NOT EXISTS vector", database="hindsight")
    version = _postgres_sql("SELECT extversion FROM pg_extension WHERE extname='vector'", database="hindsight")
    port = _postgres_sql("SHOW port") or "5432"
    url = f"postgresql://postgres@127.0.0.1:{port}/hindsight"
    os.environ["HINDSIGHT_API_DATABASE_URL"] = url
    print(f"PostgreSQL + pgvector healthy (pgvector {version}) at {url}")
    return url


def hindsight_token_budgets(model: str = LLM_MODEL) -> dict[str, str]:
    """Token budgets that keep Hindsight prompts + completions inside vLLM's context.

    Hindsight 1.3.0 defaults to ``retain_max_completion_tokens=64000`` and
    ``retain_chunk_size=3000``; against an 8192-token vLLM server every retain
    call fails with HTTP 400. Budgets scale with the effective context length
    and respect explicit ``HINDSIGHT_API_*`` overrides.
    """
    max_ctx = int(
        os.environ.get("BENCH_EFFECTIVE_MAX_CTX")
        or ("8192" if "32B" in model else "32768")
    )
    if max_ctx <= 8192:
        defaults = {
            "HINDSIGHT_API_RETAIN_CHUNK_SIZE": "1500",
            "HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS": "2048",
            "HINDSIGHT_API_CONSOLIDATION_MAX_TOKENS": "512",
            "HINDSIGHT_API_CONSOLIDATION_MAX_COMPLETION_TOKENS": "1024",
            "HINDSIGHT_API_CONSOLIDATION_SOURCE_FACTS_MAX_TOKENS": "1024",
            "HINDSIGHT_API_CONSOLIDATION_SOURCE_FACTS_MAX_TOKENS_PER_OBSERVATION": "256",
            "HINDSIGHT_API_REFLECT_MAX_CONTEXT_TOKENS": "4096",
            "HINDSIGHT_API_REFLECT_MAX_COMPLETION_TOKENS": "1024",
        }
    else:
        defaults = {
            "HINDSIGHT_API_RETAIN_CHUNK_SIZE": "3000",
            "HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS": "4096",
            "HINDSIGHT_API_CONSOLIDATION_MAX_TOKENS": "1024",
            "HINDSIGHT_API_CONSOLIDATION_MAX_COMPLETION_TOKENS": "2048",
            "HINDSIGHT_API_CONSOLIDATION_SOURCE_FACTS_MAX_TOKENS": "2048",
            "HINDSIGHT_API_CONSOLIDATION_SOURCE_FACTS_MAX_TOKENS_PER_OBSERVATION": "256",
            "HINDSIGHT_API_REFLECT_MAX_CONTEXT_TOKENS": str(max(4096, max_ctx // 2)),
            "HINDSIGHT_API_REFLECT_MAX_COMPLETION_TOKENS": "2048",
        }
    out = {k: os.environ.get(k, v) for k, v in defaults.items()}
    chunk = int(out["HINDSIGHT_API_RETAIN_CHUNK_SIZE"])
    completion = int(out["HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS"])
    if completion <= chunk:
        raise RuntimeError(
            "Hindsight requires HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS "
            f"({completion}) > HINDSIGHT_API_RETAIN_CHUNK_SIZE ({chunk}); "
            "lower the chunk size or raise the completion budget"
        )
    return out


def start_hindsight_api(model: str, database_url: str | None = None, port: int = 8888) -> subprocess.Popen:
    """Start the real hindsight-api server against the benchmark's local services."""
    database_url = database_url or ensure_postgres_pgvector()
    env = os.environ.copy()
    budgets = hindsight_token_budgets(model)
    env.update(budgets)
    env.update({
        "HINDSIGHT_API_DATABASE_URL": database_url,
        "HINDSIGHT_API_VECTOR_EXTENSION": "pgvector",
        "HINDSIGHT_API_LLM_PROVIDER": "openai",
        "HINDSIGHT_API_LLM_BASE_URL": LLM_BASE_URL,
        "HINDSIGHT_API_LLM_API_KEY": "local",
        "HINDSIGHT_API_LLM_MODEL": model,
        "HINDSIGHT_API_LLM_TIMEOUT": os.environ.get("HINDSIGHT_API_LLM_TIMEOUT", "600"),
        "HINDSIGHT_API_LLM_MAX_CONCURRENT": os.environ.get("BENCH_CONCURRENCY", "4"),
        "HINDSIGHT_API_LLM_OPENAI_COMPATIBLE_ENFORCE_SCHEMA": "true",
        "HINDSIGHT_API_EMBEDDINGS_PROVIDER": "openai",
        "HINDSIGHT_API_EMBEDDINGS_OPENAI_BASE_URL": EMBED_BASE_URL,
        "HINDSIGHT_API_EMBEDDINGS_OPENAI_API_KEY": "local",
        "HINDSIGHT_API_EMBEDDINGS_OPENAI_MODEL": EMBED_MODEL,
        "HINDSIGHT_API_RERANKER_PROVIDER": os.environ.get("HINDSIGHT_API_RERANKER_PROVIDER", "onnx"),
        "HINDSIGHT_API_HOST": "127.0.0.1",
        "HINDSIGHT_API_PORT": str(port),
    })
    exe = shutil.which("hindsight-api")
    if not exe:
        raise RuntimeError("hindsight-api executable not found; pip install hindsight-api first")
    proc = _spawn([exe, "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"], "hindsight-api.log", env=env)
    if not wait_http(f"http://localhost:{port}/health", timeout=900, proc=proc):
        raise RuntimeError("hindsight-api did not become ready; see logs/hindsight-api.log")
    os.environ["HINDSIGHT_URL"] = f"http://localhost:{port}"
    print(f"hindsight-api serving on :{port} with LLM {model} and embeddings {EMBED_MODEL}")
    return proc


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
            max_ctx = int(os.environ.get("BENCH_MAX_CTX", "8192" if "32B" in model else "32768"))
            cmd = [
                sys.executable, "-m", "vllm.entrypoints.openai.api_server",
                "--model", model, "--port", str(port),
                "--max-model-len", str(max_ctx),
                "--gpu-memory-utilization", gpu_mem,
                "--tensor-parallel-size", str(tp),
                "--max-num-seqs", os.environ.get("BENCH_VLLM_MAX_NUM_SEQS", "2" if "32B" in model else ("8" if is_t4 else "32")),
                "--disable-log-requests",
            ]
            if any(("T4" in g or "P100" in g) for g in gpus):
                cmd += ["--dtype", "half"]
            proc = _spawn(cmd, "vllm.log")
            if wait_http(f"{LLM_BASE_URL}/models", timeout=2700, proc=proc):
                os.environ["BENCH_EFFECTIVE_MAX_CTX"] = str(max_ctx)
                print(f"vLLM serving {model} on :{port} (tensor_parallel={tp}, max_ctx={max_ctx})")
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
    os.environ["BENCH_EFFECTIVE_MAX_CTX"] = os.environ.get("BENCH_MAX_CTX", "16384")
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
