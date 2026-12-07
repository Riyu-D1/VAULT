"""Minimal zero-dependency Python SDK for a running VAULT server."""
from __future__ import annotations

import json
import urllib.request
from typing import Any


class VaultClient:
    def __init__(self, base_url: str = "http://localhost:7123"):
        self.base_url = base_url.rstrip("/")

    def _req(self, path: str, body: Any = None, method: str | None = None) -> Any:
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(
            self.base_url + path,
            data=data,
            method=method or ("POST" if body is not None else "GET"),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read().decode())

    def retain(self, bank: str, content: str, agent: str | None = None,
               source_type: str | None = None, source_ref: str | None = None,
               timestamp: str | None = None) -> Any:
        return self._req("/api/memory/retain", {
            "bank": bank, "content": content, "agent": agent,
            "sourceType": source_type, "sourceRef": source_ref, "timestamp": timestamp,
        })

    def recall_memory(self, bank: str, question: str, agent: str | None = None,
                      budget_tokens: int = 2048) -> Any:
        return self._req("/api/memory/recall", {
            "bank": bank, "question": question, "agent": agent, "budgetTokens": budget_tokens,
        })

    def reflect(self, bank: str, topic: str | None = None, agent: str | None = None,
                persist: bool = False) -> Any:
        return self._req("/api/memory/reflect", {
            "bank": bank, "topic": topic, "agent": agent, "persist": persist,
        })

    def recall(self, question: str, budget_tokens: int = 2048) -> Any:
        return self._req("/api/recall", {"question": question, "budget_tokens": budget_tokens})

    def search(self, query: str, budget_tokens: int = 1024) -> Any:
        return self._req("/api/search", {"query": query, "budget_tokens": budget_tokens})

    def banks(self) -> Any:
        return self._req("/api/memory/banks")

    def write_memory_block(self, bank: str, label: str, value: str,
                           agent: str | None = None, description: str | None = None,
                           read_only: bool = False) -> Any:
        from urllib.parse import quote
        return self._req(f"/api/memory/banks/{quote(bank)}/blocks/{quote(label)}", {
            "value": value, "agent": agent, "description": description, "readOnly": read_only,
        })

    def memory_blocks(self, bank: str) -> Any:
        from urllib.parse import quote
        return self._req(f"/api/memory/banks/{quote(bank)}/blocks")

    def query_properties(self, **filter_spec: Any) -> Any:
        return self._req("/api/query", filter_spec)

    def export_vault(self) -> Any:
        return self._req("/api/export", {})
