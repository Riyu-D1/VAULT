#!/usr/bin/env python3
"""Bridge from VAULT's TypeScript bench to the external verbatim memory system.

Input: one JSON object on stdin with question, question_date, haystack sessions,
store_dir, verbatim_repo, mode, token budget, and optional feature flags.
Output: one JSON object on stdout. The adapter uses verbatim's real MIT-licensed
AMB provider; no verbatim code is copied into this file.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any


def iso_lme_date(s: str) -> str | None:
    m = re.search(r"(\d{4})/(\d{2})/(\d{2})", s or "")
    if not m:
        if re.match(r"^\d{4}-\d{2}-\d{2}", s or ""):
            return s
        return None
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}T12:00:00Z"


def write_json(obj: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")


def fingerprint_payload(req: dict[str, Any]) -> str:
    material = {
        "sessions": req["haystack_sessions"],
        "dates": req["haystack_dates"],
        "infer": req.get("infer", True),
        "provider": "verbatim-amb/2",
        "vault_adapter": 1,
    }
    blob = json.dumps(material, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(blob).hexdigest()


def configure_env(req: dict[str, Any]) -> None:
    """Recommended LongMemEval recipe from verbatim's RECOMMENDED_ENV.md.

    QX defaults to the same local qwen2.5:1.5b OpenAI-compatible server used by
    the VAULT bench. It can be disabled with qx=false or qx_model="".
    """
    base = {
        "VERBATIM_AMB_NEIGHBOR_W": "0",
        "VERBATIM_AMB_RFX": "8",
        "VERBATIM_AMB_SFX": "auto",
        "VERBATIM_AMB_SFX_TURNS": "6",
        "VERBATIM_AMB_DDIVERSE": "auto",
        "VERBATIM_AMB_QX_TOP": "20",
        "VERBATIM_AMB_QX_TWO": "1",
        "VERBATIM_AMB_QX_NBR": "3",
        "VERBATIM_AMB_QX_DOC_TURNS": "5",
        "VERBATIM_AMB_QX_SINGLE": "2",
        "VERBATIM_AMB_RAW_ENT": "1",
        "VERBATIM_AMB_ENT_SPLICE": "6",
        "VERBATIM_AMB_ENT_NBR": "1",
        "VERBATIM_AMB_ENT_TURNS": "2",
        "VERBATIM_AMB_ENT_TAGS": "1",
        "VERBATIM_AMB_ENT_QXBONUS": "0",
        "VERBATIM_AMB_GEO": "1",
        "VERBATIM_AMB_DATECALC": "1",
        "VERBATIM_AMB_ENUM": "1",
        "VERBATIM_AMB_TSCORE": "2",
        "VERBATIM_AMB_REL_DATE": "2",
        "VERBATIM_AMB_TORDER": "chrono-auto",
        "VERBATIM_AMB_TIMELINE": "all",
        "VERBATIM_AMB_TURN_CLIP": "400",
        "VERBATIM_AMB_TERM_CLIP": "1",
        "VERBATIM_AMB_USERCTX": "4",
        "VERBATIM_AMB_SESS_FULL": "20",
        "VERBATIM_AMB_SESS_FULL_BYTES": "20000",
        "VERBATIM_AMB_TEMPORAL_ONLY": "1",
        # Deterministic measurement mode in verbatim's harness: <=0 maps to a
        # day-long deadline inside the provider, avoiding CPU-contention misses.
        "VERBATIM_AMB_SEARCH_TIMEOUT_MS": "0",
        "VERBATIM_AMB_QX_CACHE": "/tmp/vault-verbatim-qx-cache",
    }
    for k, v in base.items():
        os.environ.setdefault(k, v)
    budget = req.get("token_budget")
    os.environ["VERBATIM_AMB_TOKEN_BUDGET"] = "none" if budget is None else str(int(budget))
    qx_enabled = bool(req.get("qx", True))
    qx_model = str(req.get("qx_model", "qwen2.5:1.5b") or "")
    if qx_enabled and qx_model:
        os.environ["VERBATIM_AMB_QX"] = qx_model
        os.environ.setdefault("OPENAI_BASE_URL", "http://localhost:11435/v1")
        os.environ.setdefault("OPENAI_API_KEY", "dummy")
    else:
        os.environ["VERBATIM_AMB_QX"] = ""


def make_provider(req: dict[str, Any], store_dir: Path):
    repo = str(req.get("verbatim_repo") or os.environ.get("VERBATIM_REPO") or "/Users/deepakdiwan/verbatim")
    if repo not in sys.path:
        sys.path.insert(0, repo)
    from eval.amb.provider import VerbatimAMBProvider  # type: ignore

    provider = VerbatimAMBProvider(
        worker="external",
        infer=bool(req.get("infer", True)),
        encoder="hashing",
        settle_timeout_s=float(req.get("settle_timeout_s", 240)),
    )
    return provider


def session_docs(req: dict[str, Any]) -> list[dict[str, Any]]:
    docs = []
    for i, (session, date) in enumerate(zip(req["haystack_sessions"], req["haystack_dates"])):
        sid = f"s{i:03d}"
        msgs = [
            {"speaker": str(t.get("role", "")), "text": str(t.get("content", ""))}
            for t in session
            if str(t.get("content", ""))
        ]
        docs.append({
            "id": sid,
            "messages": msgs,
            "timestamp": iso_lme_date(str(date)),
            "user_id": "u",
        })
    return docs


def ingest_if_needed(req: dict[str, Any], provider: Any, store_dir: Path) -> dict[str, Any]:
    fp = fingerprint_payload(req)
    marker_file = store_dir / "ingest_complete.json"
    if marker_file.exists():
        try:
            marker = json.loads(marker_file.read_text())
            if marker.get("fingerprint") == fp and marker.get("complete") is True:
                provider.prepare(store_dir, unit_ids=["u"], reset=False)
                return {"cached": True, "fingerprint": fp, "ingest_ms": 0.0, "ingest": marker.get("ingest", {})}
        except Exception:
            pass

    store_dir.mkdir(parents=True, exist_ok=True)
    provider.prepare(store_dir, unit_ids=["u"], reset=True)
    t0 = time.perf_counter()
    stats = provider.ingest(session_docs(req))
    ingest_ms = (time.perf_counter() - t0) * 1000.0
    marker = {
        "complete": True,
        "fingerprint": fp,
        "question_id": req.get("question_id"),
        "ingest": stats,
        "finished_at": time.time(),
    }
    tmp = store_dir / "ingest_complete.json.tmp"
    tmp.write_text(json.dumps(marker, ensure_ascii=False, indent=2))
    tmp.replace(marker_file)
    return {"cached": False, "fingerprint": fp, "ingest_ms": ingest_ms, "ingest": stats}


def install_hit_capture(provider: Any, captured: dict[str, Any]) -> None:
    """Capture post-provider-retrieval session ordering before token packing.

    This is the black-box retrieval order after verbatim's own QX/RFX/entity/
    diversity/date probes but before neighbor expansion and budget truncation.
    """
    orig = provider._deliver

    def capturing_deliver(user_id, index, hits, resolved, **kwargs):
        order = []
        seen = set()
        for r in resolved:
            if r and r.get("doc_id"):
                did = str(r["doc_id"])
                if did not in seen:
                    seen.add(did)
                    order.append(did)
        captured["hit_doc_ids"] = order
        captured["resolved_count"] = len(resolved)
        return orig(user_id, index, hits, resolved, **kwargs)

    provider._deliver = capturing_deliver


def main() -> int:
    try:
        req = json.loads(sys.stdin.read())
        configure_env(req)
        store_dir = Path(req["store_dir"])
        provider = make_provider(req, store_dir)
        try:
            ing = ingest_if_needed(req, provider, store_dir)
            if req.get("mode", "retrieve") == "ensure":
                write_json({"ok": True, "mode": "ensure", **ing})
                return 0

            captured: dict[str, Any] = {}
            install_hit_capture(provider, captured)
            qtime = iso_lme_date(str(req.get("question_date", "")))
            t0 = time.perf_counter()
            docs, raw = provider.retrieve(
                str(req["question"]),
                k=int(req.get("k", 10)),
                user_id="u",
                query_timestamp=qtime,
            )
            retrieve_ms = (time.perf_counter() - t0) * 1000.0
            from eval.amb.provider import context_string  # type: ignore

            context = context_string(docs)
            doc_ids = [
                str(getattr(d, "id", ""))
                for d in docs
                if str(getattr(d, "id", "")).startswith("s") and len(str(getattr(d, "id", ""))) == 4
            ]
            qrec = provider.query_records[-1] if provider.query_records else {}
            hit_doc_ids = captured.get("hit_doc_ids") or doc_ids
            write_json({
                "ok": True,
                "mode": "retrieve",
                "question_id": req.get("question_id"),
                "doc_ids": doc_ids,
                "hit_doc_ids": hit_doc_ids,
                "context": context,
                "raw": raw if isinstance(raw, (dict, list)) else None,
                "retrieve_ms": retrieve_ms,
                "provider_search_ms": qrec.get("search_ms"),
                "provider_retrieve_ms": qrec.get("retrieve_ms"),
                "status": qrec.get("status"),
                "provider_record": qrec,
                **ing,
            })
            return 0
        finally:
            try:
                provider.cleanup()
            except Exception:
                pass
    except Exception as exc:  # bench must see structured failures
        write_json({"ok": False, "error": f"{type(exc).__name__}: {exc}"})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
