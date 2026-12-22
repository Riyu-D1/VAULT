"""End-to-end Hindsight retain -> recall -> answer test against a strict mock LLM.

The mock mimics vLLM with ``--max-model-len 8192``: any request whose
``max_tokens`` (or ``max_completion_tokens``) exceeds 8192, or whose
``prompt_tokens + max_tokens`` exceeds 8192, is rejected with HTTP 400, just
like vLLM. Hindsight 1.3.0's default ``retain_max_completion_tokens=64000``
fails this check; the budgets applied by ``servers.start_hindsight_api`` must
pass it end-to-end against the real ``hindsight-api`` server (embedded pg0 DB).

Run: python bench/kaggle/lib/test_hindsight_strict_e2e.py   (or pytest)
"""

import json
import math
import os
import shutil
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Keep artifacts inside bench/kaggle/kaggle_out (gitignored). Must be set
# before nbcommon/competitors/servers are imported.
os.environ.setdefault(
    "BENCH_OUT_ROOT",
    str(Path(__file__).resolve().parents[1] / "kaggle_out" / "test_hindsight_strict"),
)

try:
    import tiktoken
    _ENC = tiktoken.get_encoding("cl100k_base")
except Exception:  # pragma: no cover - fallback when tiktoken is absent
    _ENC = None

MEMORY_TEXT = "Alice loves AI and vector databases."
QUESTION = "What does Alice love?"
MODEL = "Qwen/Qwen2.5-32B-Instruct-AWQ"
MAX_MODEL_LEN = 8192
EMBED_DIM = 384


def _count_tokens(text: str) -> int:
    if _ENC is not None:
        return len(_ENC.encode(text, disallowed_special=()))
    return max(1, len(text) // 4)


def _content_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        bits = []
        for part in content:
            if isinstance(part, dict):
                bits.append(str(part.get("text") or part.get("content") or ""))
            else:
                bits.append(str(part))
        return "\n".join(bits)
    if content is None:
        return ""
    return json.dumps(content, ensure_ascii=False)


def _prompt_tokens(body: dict) -> int:
    parts = []
    messages = body.get("messages") or []
    for m in messages:
        if not isinstance(m, dict):
            parts.append(str(m))
            continue
        parts.append(str(m.get("role", "")))
        parts.append(_content_text(m.get("content", "")))
        for call in m.get("tool_calls") or []:
            parts.append(json.dumps(call, ensure_ascii=False))
    for key in ("response_format", "tools", "tool_choice", "functions"):
        if body.get(key):
            parts.append(json.dumps(body[key], ensure_ascii=False))
    # Per-message chat-template overhead approximation.
    return _count_tokens("\n".join(parts)) + 4 * (len(messages) + 2)


def _resolve_ref(node: dict, root: dict):
    if not isinstance(node, dict):
        return node
    if "$ref" in node:
        ref = node["$ref"]
        name = ref.rsplit("/", 1)[-1]
        for key in ("$defs", "definitions"):
            defs = root.get(key) or {}
            if name in defs:
                return defs[name]
        return {}
    return node


def _schema_instance(schema, root: dict, prompt: str):
    """Generate a minimal schema-valid JSON value."""
    schema = _resolve_ref(schema, root)
    if not isinstance(schema, dict):
        return None
    if "const" in schema:
        return schema["const"]
    if "enum" in schema and schema["enum"]:
        return schema["enum"][0]
    for combo in ("anyOf", "oneOf"):
        if combo in schema:
            options = [o for o in schema[combo] if not (isinstance(o, dict) and o.get("type") == "null")]
            if not options:
                # Nullable field: prefer null unless explicitly required/non-null.
                return None
            return _schema_instance(options[0], root, prompt)
    if "allOf" in schema:
        merged = {}
        for part in schema["allOf"]:
            part = _resolve_ref(part, root)
            if isinstance(part, dict):
                merged.update(part)
        return _schema_instance(merged, root, prompt)

    typ = schema.get("type")
    if isinstance(typ, list):
        non_null = [t for t in typ if t != "null"]
        typ = non_null[0] if non_null else "null"
    if typ is None:
        if "properties" in schema:
            typ = "object"
        elif "items" in schema:
            typ = "array"
        else:
            return None

    if typ == "object":
        props = schema.get("properties") or {}
        required = schema.get("required") or []
        out = {}
        for name in required:
            if name in props:
                out[name] = _schema_instance(props[name], root, prompt)
        return out
    if typ == "array":
        count = int(schema.get("minItems") or 0)
        return [_schema_instance(schema.get("items") or {}, root, prompt) for _ in range(count)]
    if typ == "string":
        if schema.get("format") == "date-time":
            return "2023-05-01T09:00:00"
        return "N/A"
    if typ == "integer":
        return int(schema.get("minimum", 0))
    if typ == "number":
        return float(schema.get("minimum", 0))
    if typ == "boolean":
        return False
    if typ == "null":
        return None
    return None


def _extract_chunk_content(prompt: str) -> str:
    marker = "Content:\n"
    pos = prompt.rfind(marker)
    if pos == -1:
        return MEMORY_TEXT
    body = prompt[pos + len(marker):]
    stop = body.find("\n\nWrite each fact")
    if stop != -1:
        body = body[:stop]
    body = " ".join(body.split())
    return body[:600] or MEMORY_TEXT


def _retain_response(schema: dict, prompt: str) -> dict | None:
    """Return a real ExtractedFact payload when the schema is retain's."""
    defs = schema.get("$defs") or schema.get("definitions") or {}
    props = schema.get("properties") or {}
    if "facts" not in props:
        return None
    items = props["facts"].get("items") or {}
    ref = items.get("$ref")
    fact_schema = defs.get(ref.rsplit("/", 1)[-1], {}) if ref else items
    required = set(fact_schema.get("required") or [])
    if not {"what", "when", "where", "who", "why"}.issubset(required):
        return None
    content = _extract_chunk_content(prompt)
    fact = {
        "what": content,
        "when": "N/A",
        "where": "N/A",
        "who": "N/A",
        "why": "N/A",
        "fact_kind": "conversation",
        "fact_type": "world",
        "entities": ["Alice"],
    }
    # Fill any other required top-level properties.
    out = {"facts": [fact]}
    for name in schema.get("required") or []:
        if name not in out:
            out[name] = _schema_instance(props.get(name, {}), schema, prompt)
    return out


def _structured_kind(schema: dict) -> str:
    """Classify a non-retain structured request (consolidation vs generic)."""
    defs = schema.get("$defs") or schema.get("definitions") or {}
    props = schema.get("properties") or {}
    facts = props.get("facts")
    if isinstance(facts, dict):
        items = facts.get("items") or {}
        ref = items.get("$ref")
        fact_schema = defs.get(ref.rsplit("/", 1)[-1], {}) if ref else items
        fact_props = set((fact_schema.get("properties") or {}).keys())
        if fact_props & {"fact_id", "adds", "new", "existing", "deletes"}:
            return "consolidation"
    return "structured"


def _answer_from_context(prompt: str) -> str:
    marker = "History Chats:"
    pos = prompt.find(marker)
    if pos == -1:
        marker = "Context:"
        pos = prompt.find(marker)
    if pos == -1:
        return "ok"
    body = prompt[pos + len(marker):]
    for line in body.splitlines():
        line = line.strip()
        if line and ("Alice" in line or "love" in line.lower()):
            return line[:240]
    return "ok"


class _StrictMockHandler(BaseHTTPRequestHandler):
    server_version = "StrictMock/1.0"

    def _json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _error(self, message: str, status: int = 400, code: str = "invalid_request_error") -> None:
        self._json({"error": {"message": message, "type": "invalid_request_error", "code": code}}, status)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path.endswith("/models"):
            self._json({
                "object": "list",
                "data": [{"id": MODEL, "object": "model", "created": 0, "owned_by": "strict-mock"}],
            })
        else:
            self._json({"detail": "not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            self._error("invalid JSON body")
            return
        path = urllib.parse.urlparse(self.path).path
        if path.endswith("/embeddings"):
            self._embeddings(body)
        elif path.endswith("/chat/completions"):
            self._chat(body)
        else:
            self._json({"detail": "not found"}, 404)

    def _embeddings(self, body: dict) -> None:
        raw_inputs = body.get("input", [])
        if isinstance(raw_inputs, str):
            inputs = [raw_inputs]
        elif isinstance(raw_inputs, list):
            inputs = raw_inputs
        else:
            inputs = [str(raw_inputs)]
        dim = int(body.get("dimensions") or EMBED_DIM)
        vec = [1.0 / math.sqrt(dim)] * dim
        data = [
            {"object": "embedding", "index": i, "embedding": vec}
            for i in range(len(inputs))
        ]
        self._json({
            "object": "list",
            "data": data,
            "model": body.get("model", "mock-embed"),
            "usage": {"prompt_tokens": 1, "total_tokens": 1},
        })

    def _chat(self, body: dict) -> None:
        max_tokens = body.get("max_tokens")
        if max_tokens is None:
            max_tokens = body.get("max_completion_tokens")
        prompt_tokens = _prompt_tokens(body)
        server = self.server
        violation = None
        if max_tokens is not None:
            try:
                max_tokens = int(max_tokens)
            except Exception:
                violation = f"invalid max_tokens value: {max_tokens!r}"
        else:
            max_tokens = None
        if violation is None and max_tokens is not None and max_tokens > server.max_model_len:
            violation = (
                f"This model's maximum context length is {server.max_model_len} tokens. "
                f"However, you requested {max_tokens} max_tokens."
            )
        if violation is None:
            requested = (max_tokens if max_tokens is not None else 1)
            if prompt_tokens + requested > server.max_model_len:
                violation = (
                    f"This model's maximum context length is {server.max_model_len} tokens. "
                    f"However, you requested {prompt_tokens + requested} tokens "
                    f"({prompt_tokens} in the messages, {requested} in the completion)."
                )
        if violation is not None:
            with server.lock:
                server.violations.append({
                    "prompt_tokens": prompt_tokens,
                    "max_tokens": max_tokens,
                    "message": violation,
                })
            self._error(violation, 400, "context_length_exceeded")
            return

        response_format = body.get("response_format")
        schema = None
        if isinstance(response_format, dict):
            if response_format.get("type") == "json_schema":
                schema = (response_format.get("json_schema") or {}).get("schema")
            elif response_format.get("type") == "json_object":
                schema = {}
        prompt = "\n".join(_content_text(m.get("content", "")) for m in (body.get("messages") or [])
                           if isinstance(m, dict))

        if schema is not None:
            payload = _retain_response(schema, prompt) if schema else None
            if payload is not None:
                call_kind = "retain"
            else:
                call_kind = _structured_kind(schema)
                payload = _schema_instance(schema or {"type": "object"}, schema or {}, prompt)
                if not isinstance(payload, dict):
                    payload = {}
            content = json.dumps(payload, ensure_ascii=False)
            structured = True
        else:
            content = _answer_from_context(prompt)
            call_kind = "answer" if content != "ok" else "chat"
            if content == "ok" and "Say 'ok'" in prompt:
                content = "ok"
            structured = False

        completion_tokens = _count_tokens(content)
        with server.lock:
            server.chat_calls.append({
                "kind": call_kind,
                "prompt_tokens": prompt_tokens,
                "max_tokens": max_tokens,
                "structured": structured,
                "finish_reason": "stop",
            })
            if max_tokens is not None:
                server.max_reported_total = max(
                    server.max_reported_total, prompt_tokens + max_tokens
                )

        self._json({
            "id": f"chatcmpl-{uuid.uuid4().hex[:12]}",
            "object": "chat.completion",
            "created": int(time.time()),
            "model": body.get("model", MODEL),
            "choices": [{
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": "stop",
            }],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": prompt_tokens + completion_tokens,
            },
        })

    def log_message(self, *args):
        pass


class StrictMockServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, max_model_len: int = MAX_MODEL_LEN):
        super().__init__(("127.0.0.1", 0), _StrictMockHandler)
        self.max_model_len = max_model_len
        self.lock = threading.Lock()
        self.violations: list[dict] = []
        self.chat_calls: list[dict] = []
        self.max_reported_total = 0

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server_address[1]}/v1"

    def reset_stats(self) -> None:
        with self.lock:
            self.violations.clear()
            self.chat_calls.clear()
            self.max_reported_total = 0


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _post_json(url: str, payload: dict, timeout: int = 30):
    body = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
    return urllib.request.urlopen(req, timeout=timeout)


def _test_strictness_control(base_url: str) -> None:
    """Prove the mock rejects the 1.3.0 default and an over-budget prompt+completion."""
    try:
        _post_json(base_url + "/chat/completions", {
            "model": MODEL,
            "messages": [{"role": "user", "content": "hello"}],
            "max_tokens": 64000,
        })
    except urllib.error.HTTPError as e:
        assert e.code == 400, f"expected 400 for max_tokens=64000, got {e.code}"
        detail = e.read().decode()
        assert "64000" in detail, f"400 body did not mention 64000: {detail!r}"
    else:
        raise AssertionError("strict mock unexpectedly accepted max_tokens=64000")

    long_prompt = "word " * 5000  # ~5000+ tokens
    try:
        _post_json(base_url + "/chat/completions", {
            "model": MODEL,
            "messages": [{"role": "user", "content": long_prompt}],
            "max_tokens": 4096,
        })
    except urllib.error.HTTPError as e:
        assert e.code == 400, f"expected 400 for prompt+max_tokens > 8192, got {e.code}"
    else:
        raise AssertionError("strict mock unexpectedly accepted prompt+max_tokens > 8192")
    print("strictness control ok: mock rejects max_tokens>8192 and prompt+max_tokens>8192 with HTTP 400")


def _tail(path: Path, lines: int = 40) -> str:
    if not path.exists():
        return "(no log)"
    return "\n".join(path.read_text(errors="replace").splitlines()[-lines:])


def test_hindsight_retain_recall_answer_against_strict_vllm_mock() -> None:
    exe = shutil.which("hindsight-api")
    if not exe:
        raise RuntimeError(
            "hindsight-api executable not found; install hindsight-api-slim[embedded-db]==1.3.0"
        )

    mock = StrictMockServer(MAX_MODEL_LEN)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    base_url = mock.base_url
    _test_strictness_control(base_url)
    mock.reset_stats()

    # Import after BENCH_OUT_ROOT is set; patch endpoint globals so the real
    # hindsight-api subprocess and competitors.chat talk to the strict mock.
    import competitors
    import nbcommon
    import servers

    saved = {
        "env": {k: os.environ.get(k) for k in (
            "HINDSIGHT_URL", "HINDSIGHT_API_RERANKER_PROVIDER",
            "BENCH_LLM_PORT", "BENCH_EMBED_PORT", "BENCH_EMBED_MODEL", "BENCH_LLM_MODEL",
            "HINDSIGHT_CLIENT_TIMEOUT", "BENCH_MOCK_LLM",
        )},
        "attrs": {
            "nbcommon": {k: getattr(nbcommon, k) for k in ("LLM_BASE_URL", "EMBED_BASE_URL", "LLM_MODEL", "EMBED_MODEL")},
            "servers": {k: getattr(servers, k) for k in ("LLM_BASE_URL", "EMBED_BASE_URL", "LLM_MODEL", "EMBED_MODEL")},
            "competitors": {k: getattr(competitors, k) for k in ("LLM_BASE_URL", "LLM_MODEL")},
        },
    }
    proc = None
    api_port = _free_port()
    try:
        for mod in (nbcommon, servers):
            mod.LLM_BASE_URL = base_url
            mod.EMBED_BASE_URL = base_url
            mod.LLM_MODEL = MODEL
            mod.EMBED_MODEL = "mock-embed"
        competitors.LLM_BASE_URL = base_url
        competitors.LLM_MODEL = MODEL

        # "rrf" is Hindsight's in-process passthrough reranker (no model download).
        os.environ["HINDSIGHT_API_RERANKER_PROVIDER"] = "rrf"
        os.environ["HINDSIGHT_CLIENT_TIMEOUT"] = "180"
        os.environ.pop("BENCH_MOCK_LLM", None)

        # Real hindsight-api with embedded pg0 database + new budget env vars.
        proc = servers.start_hindsight_api(MODEL, database_url="pg0", port=api_port)

        async def jupyter_cell():
            import asyncio
            adapter = competitors.HindsightAdapter()
            adapter.reset("strict_e2e_" + uuid.uuid4().hex[:8])
            adapter.ingest({
                "sessions": [[
                    {"role": "user", "content": MEMORY_TEXT},
                    {"role": "assistant", "content": "Noted."},
                ]],
                "dates": ["2023/05/01 (Mon) 09:00"],
            })
            ctx, n_items = adapter.context(QUESTION, 3000)
            assert "Alice" in ctx, f"recall context missing memory: {ctx!r}"
            assert n_items >= 1, f"expected at least 1 recalled item, got {n_items}"
            hyp, _ = competitors.answer("lme_s", ctx, QUESTION)
            assert hyp and "Alice" in hyp, f"unexpected answer from mock: {hyp!r}"
            print(f"e2e ok: retain -> recall (n_items={n_items}, ctx={ctx[:120]!r}) -> answer={hyp[:120]!r}")
            adapter.close()

        # HindsightAdapter runs its own background client loop; the notebook
        # condition (an already-running asyncio loop) is preserved here.
        import asyncio
        asyncio.run(jupyter_cell())

        # Auto-consolidation is queued after retain and runs in the in-process
        # worker; wait for its call so its completion budget is checked too.
        deadline = time.time() + 20
        while time.time() < deadline:
            with mock.lock:
                kinds = [c["kind"] for c in mock.chat_calls]
            if "consolidation" in kinds:
                break
            time.sleep(0.25)
        # Let any in-flight retry/validation follow-up finish before asserting.
        time.sleep(0.5)

        with mock.lock:
            kinds = [c["kind"] for c in mock.chat_calls]
            calls = list(mock.chat_calls)
            violations = list(mock.violations)
            max_total = mock.max_reported_total
        assert not violations, f"strict mock rejected requests: {violations[:3]}"
        assert calls, "expected at least one LLM call"
        assert "retain" in kinds, f"expected a structured retain call, got kinds={kinds}"
        assert "consolidation" in kinds, f"expected an auto-consolidation call, got kinds={kinds}"
        print(
            f"strict mock ok: {len(calls)} chat call(s) {kinds}, "
            f"max(prompt_tokens+max_tokens)={max_total} <= {MAX_MODEL_LEN}, "
            "0 HTTP 400 violations"
        )
    finally:
        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except Exception:
                    proc.kill()
        mock.shutdown()
        mock.server_close()
        for k, v in saved["env"].items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        for mod_name, attrs in saved["attrs"].items():
            mod = {"nbcommon": nbcommon, "servers": servers, "competitors": competitors}[mod_name]
            for k, v in attrs.items():
                setattr(mod, k, v)
        if proc is not None and os.environ.get("HINDSIGHT_TEST_SHOW_LOG") == "1":
            print("--- hindsight-api.log tail ---")
            print(_tail(servers.LOG_DIR / "hindsight-api.log"))


if __name__ == "__main__":
    test_hindsight_retain_recall_answer_against_strict_vllm_mock()
    print("PASS: hindsight strict-mock retain -> recall -> answer e2e test")
