"""Regression test for the Kaggle run-2 hindsight-py failure:

    hindsight-py SKIPPED on lme_s: RuntimeError: hindsight-api is not ready at
    http://localhost:8888: This event loop is already running

hindsight-client 1.3.0's sync methods (get_version/retain_batch/recall) run
their async implementations with ``loop.run_until_complete`` on the calling
thread's loop. Jupyter/Kaggle kernels execute cell code while an asyncio loop
is already running on that thread, so the constructor's readiness check — and
then every retain/recall — raised before a single HTTP request went out.

This test reproduces the kernel condition by calling the synchronous adapter
from inside ``asyncio.run()`` (a loop running on the calling thread, exactly
like a notebook kernel) and exercises the real Hindsight client against a
local stub hindsight-api — no LLM, no postgres, no external network.

Run: python bench/kaggle/lib/test_hindsight_loop.py   (or pytest on this file)
"""

import asyncio
import json
import os
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MEMORY_TEXT = "Alice loves AI and vector databases."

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


class _StubHandler(BaseHTTPRequestHandler):
    """Minimal hindsight-api: version + retain + recall with valid schemas."""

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
        if path.endswith("/memories/recall"):
            self._json({"results": [{"id": "mem-1", "text": MEMORY_TEXT}]})
        elif path.endswith("/memories"):
            self._json({
                "success": True, "bank_id": bank,
                "items_count": len(body.get("items", [])), "async": False,
            })
        else:
            self._json({"detail": "not found"}, 404)

    def log_message(self, *args):
        pass


def _start_stub() -> tuple[ThreadingHTTPServer, str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _StubHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://localhost:{server.server_address[1]}"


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


def test_adapter_inside_running_loop() -> None:
    server, base_url = _start_stub()
    os.environ["HINDSIGHT_URL"] = base_url
    try:
        async def jupyter_cell():
            # A notebook kernel runs cells on a thread whose asyncio loop is
            # already spinning; asyncio.run gives us the same condition.
            _sync_client_fails_inside_running_loop()

            import competitors
            adapter = competitors.HindsightAdapter()  # readiness check
            adapter.reset("lme_q1")
            adapter.ingest({
                "sessions": [[
                    {"role": "user", "content": "I love AI and vector databases."},
                    {"role": "assistant", "content": "Noted."},
                ]],
                "dates": ["2024-01-01"],
            })
            ctx, n_items = adapter.context("What does Alice love?", 3000)
            assert MEMORY_TEXT in ctx, f"recall context missing memory: {ctx!r}"
            assert n_items == 1, f"expected 1 item, got {n_items}"
            print(f"adapter ok inside running loop: readiness + retain + recall "
                  f"(ctx={ctx!r}, n_items={n_items})")
            adapter.close()

        asyncio.run(jupyter_cell())
    finally:
        server.shutdown()
        os.environ.pop("HINDSIGHT_URL", None)


if __name__ == "__main__":
    test_adapter_inside_running_loop()
    print("PASS: test_adapter_inside_running_loop")
