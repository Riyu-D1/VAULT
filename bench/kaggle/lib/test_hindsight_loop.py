"""Regression tests for the Kaggle hindsight-py failures.

Run 2: hindsight-client's synchronous methods cannot run inside Jupyter's
already-running event loop. Run 3: the adapter forwarded LongMemEval dates
verbatim (``2023/05/01 (Mon) 09:00``), which the real hindsight-api 1.3.0
rejects with HTTP 422 because ``MemoryItem.timestamp`` must be ISO 8601,
null, or the literal ``unset``.

The stub below is not schema-shaped by hand: it validates retain/recall
payloads with the real server-side pydantic models exported by
``hindsight-api-slim==1.3.0``. When a real server is reachable at
``HINDSIGHT_URL`` (or ``HINDSIGHT_TEST_REAL_URL``), the end-to-end test uses
that server instead; otherwise it uses the schema-validating stub.

Run: python bench/kaggle/lib/test_hindsight_loop.py   (or pytest on this file)
"""

import asyncio
import json
import os
import threading
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Keep test artifacts inside bench/kaggle/kaggle_out, which is gitignored. This
# must be set before competitors/nbcommon are imported inside the tests.
os.environ.setdefault(
    "BENCH_OUT_ROOT",
    str(Path(__file__).resolve().parents[1] / "kaggle_out" / "test_hindsight_loop"),
)

MEMORY_TEXT = "Alice loves AI and vector databases."
LME_DATE = "2023/05/01 (Mon) 09:00"

try:
    from hindsight_api.api.http import RecallRequest, RetainRequest
except ImportError as e:  # pragma: no cover - installation guard
    raise RuntimeError(
        "test_hindsight_loop requires hindsight-api-slim==1.3.0 so the stub "
        "can validate requests with the real server-side OpenAPI/pydantic models"
    ) from e

_VERSION = {
    "api_version": "1.3.0",
    "features": {
        "observations": True, "mcp": False, "worker": False,
        "bank_config_api": True, "bank_llm_health": True,
        "file_upload_api": False, "document_export_api": False,
        "document_import_api": False, "knowledge_banks": False,
        "audit_log": False, "llm_trace": False, "store_document_text": True,
    },
}


def _validation_detail(exc) -> list[dict]:
    return json.loads(json.dumps(exc.errors(include_context=False), default=str))


class _StubHandler(BaseHTTPRequestHandler):
    """Minimal hindsight-api whose request validation is the real 1.3.0 schema."""

    def _json(self, payload: dict, status: int = 200) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.endswith("/version"):
            self._json(_VERSION)
        else:
            self._json({"detail": "not found"}, 404)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length) or b"{}")
        path = urllib.parse.urlparse(self.path).path
        bank = path.split("/banks/")[1].split("/")[0] if "/banks/" in path else "?"

        if self.server.always_422:
            self._json({"detail": [{
                "type": "value_error",
                "loc": ["body", "items", 0, "timestamp"],
                "msg": "Value error, forced identical test failure",
                "input": "forced",
            }]}, 422)
            return

        if path.endswith("/memories/recall"):
            try:
                RecallRequest.model_validate(body)
            except Exception as exc:
                self._json({"detail": _validation_detail(exc)}, 422)
                return
            self._json({"results": [{"id": "mem-1", "text": MEMORY_TEXT, "type": "world"}]})
        elif path.endswith("/memories"):
            try:
                request = RetainRequest.model_validate(body)
            except Exception as exc:
                self._json({"detail": _validation_detail(exc)}, 422)
                return
            self._json({
                "success": True,
                "bank_id": bank,
                "items_count": len(request.items),
                "async": False,
            })
        else:
            self._json({"detail": "not found"}, 404)

    def log_message(self, *args):
        pass


def _start_stub(always_422: bool = False) -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
    server.always_422 = always_422
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://localhost:{server.server_address[1]}"


def _reachable_real_server() -> str | None:
    url = os.environ.get("HINDSIGHT_TEST_REAL_URL") or os.environ.get("HINDSIGHT_URL")
    if not url:
        return None
    try:
        with urllib.request.urlopen(url.rstrip("/") + "/version", timeout=2) as response:
            if response.status == 200:
                return url.rstrip("/")
    except Exception:
        pass
    return None


def _sync_client_fails_inside_running_loop() -> None:
    """Control: the unpatched client sync path must fail the way run 2 did."""
    from hindsight_client import Hindsight
    client = Hindsight(base_url=os.environ["HINDSIGHT_URL"], timeout=30)
    try:
        client.get_version()
    except RuntimeError as e:
        assert "event loop is already running" in str(e), f"unexpected failure: {e}"
        print(f"control ok: sync client reproduces run-2 failure: {e}")
    else:
        raise AssertionError(
            "sync client unexpectedly worked inside a running loop; "
            "the test no longer reproduces the Jupyter condition"
        )


def _assert_raw_lme_date_is_invalid() -> None:
    """Control: the schema itself rejects the run-3 timestamp shape."""
    try:
        RetainRequest.model_validate({
            "items": [{"content": "x", "timestamp": LME_DATE}],
            "async": False,
        })
    except Exception:
        print("schema control ok: raw LongMemEval date is invalid for hindsight-api 1.3.0")
        return
    raise AssertionError("real 1.3.0 schema unexpectedly accepted the raw LongMemEval date")


def test_adapter_inside_running_loop() -> None:
    _assert_raw_lme_date_is_invalid()
    real_url = _reachable_real_server()
    server = None
    if real_url:
        base_url, mode = real_url, "real server"
    else:
        server, base_url = _start_stub()
        mode = "schema-validating stub"
    old_url = os.environ.get("HINDSIGHT_URL")
    os.environ["HINDSIGHT_URL"] = base_url
    try:
        async def jupyter_cell():
            # A notebook kernel runs cells on a thread whose asyncio loop is
            # already spinning; asyncio.run gives us the same condition.
            _sync_client_fails_inside_running_loop()

            import competitors
            adapter = competitors.HindsightAdapter()  # readiness check
            adapter.reset("lme_q1_" + uuid.uuid4().hex[:8])
            adapter.ingest({
                "sessions": [[
                    {"role": "user", "content": MEMORY_TEXT},
                    {"role": "assistant", "content": "Noted."},
                ]],
                "dates": [LME_DATE],
            })
            ctx, n_items = adapter.context("What does Alice love?", 3000)
            assert "Alice loves AI" in ctx, f"recall context missing memory: {ctx!r}"
            assert n_items >= 1, f"expected at least 1 item, got {n_items}"
            print(f"adapter ok inside running loop against {mode}: readiness + retain + recall "
                  f"(ctx={ctx[:160]!r}, n_items={n_items})")
            adapter.close()

        asyncio.run(jupyter_cell())
    finally:
        if server is not None:
            server.shutdown()
        if old_url is None:
            os.environ.pop("HINDSIGHT_URL", None)
        else:
            os.environ["HINDSIGHT_URL"] = old_url


def test_fail_fast_after_five_identical_422s() -> None:
    server, base_url = _start_stub(always_422=True)
    old_url = os.environ.get("HINDSIGHT_URL")
    os.environ["HINDSIGHT_URL"] = base_url
    try:
        import competitors
        import nbcommon

        out_file = nbcommon.RESULTS_DIR / "test_fail_fast.jsonl"
        skipped = nbcommon.RESULTS_DIR / "lme_s_hindsight-py.skipped.txt"
        out_file.unlink(missing_ok=True)
        skipped.unlink(missing_ok=True)

        adapter = competitors.HindsightAdapter()
        items = [{
            "qid": f"failfast_q{i}",
            "type": "single-session-user",
            "question": "What does Alice love?",
            "answer": "AI",
            "sessions": [[{"role": "user", "content": MEMORY_TEXT}]],
            "dates": [LME_DATE],
        } for i in range(7)]
        try:
            competitors.run_competitor(
                "hindsight-py", adapter, items, "lme_s", out_file,
                resume=False, workers=1,
            )
        finally:
            adapter.close()

        rows = out_file.read_text().strip().splitlines()
        assert len(rows) == 5, f"expected exactly 5 error rows before abort, got {len(rows)}"
        assert skipped.exists(), "missing .skipped.txt after five identical 422s"
        assert "5 consecutive identical errors" in skipped.read_text()
        print("fail-fast ok: 5 identical 422s wrote .skipped.txt and stopped before question 6")
    finally:
        server.shutdown()
        if old_url is None:
            os.environ.pop("HINDSIGHT_URL", None)
        else:
            os.environ["HINDSIGHT_URL"] = old_url


if __name__ == "__main__":
    test_adapter_inside_running_loop()
    test_fail_fast_after_five_identical_422s()
    print("PASS: hindsight loop schema, event-loop, and fail-fast regression tests")
