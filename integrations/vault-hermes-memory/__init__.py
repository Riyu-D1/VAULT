"""VAULT memory provider for Hermes Agent.

The provider deliberately owns no server process. It uses Hermes's configured MCP entry
(default name: ``vault``) through ``PluginContext.call_mcp`` and injects concise, cited recall
before non-trivial turns. VAULT remains local-first: markdown is the source of truth and the
server may be a local stdio process or the desktop sidecar's loopback HTTP MCP endpoint.
"""

from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

try:
    from agent.memory_provider import MemoryProvider, is_trivial_prompt
except Exception:  # lets static checks run outside Hermes
    class MemoryProvider:  # type: ignore[no-redef]
        pass

    def is_trivial_prompt(query: str) -> bool:  # type: ignore[no-redef]
        return len(query.strip()) < 8 or query.strip().lower() in {
            "hi", "hello", "hey", "thanks", "thank you", "ok", "okay"
        }


_NAME = "vault-memory"
_HEADER = "Recalled from VAULT (local memory; cite paths when used):"
_DEFAULTS = {
    "server": "vault",
    "budget_ms": 900,
    "rpc_timeout_seconds": 4,
    "budget_tokens": 1400,
    "max_chars": 3200,
    "enabled": True,
}
logger = logging.getLogger("vault_memory")


def _mapping(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _config_file(hermes_home: Optional[str]) -> Dict[str, Any]:
    if not hermes_home:
        return {}
    try:
        with open(os.path.join(hermes_home, "vault-memory.json"), "r", encoding="utf-8") as fh:
            return _mapping(json.load(fh))
    except Exception:
        return {}


def _settings(hermes_home: Optional[str] = None) -> Dict[str, Any]:
    out = dict(_DEFAULTS)
    try:
        from hermes_cli.config import load_config_readonly

        cfg = _mapping(load_config_readonly())
        section = _mapping(_mapping(cfg.get("memory")).get(_NAME))
        for key in out:
            if key in section:
                out[key] = section[key]
    except Exception:
        pass
    for key, value in _config_file(hermes_home).items():
        if key in out:
            out[key] = value
    try:
        out["budget_ms"] = max(100, int(out["budget_ms"]))
        out["rpc_timeout_seconds"] = min(20, max(1, int(out["rpc_timeout_seconds"])))
        out["budget_tokens"] = min(8000, max(256, int(out["budget_tokens"])))
        out["max_chars"] = min(12000, max(600, int(out["max_chars"])))
    except Exception:
        out.update({k: v for k, v in _DEFAULTS.items() if k in out})
    return out


def _trivial(query: str) -> bool:
    try:
        return bool(is_trivial_prompt(query))
    except Exception:
        q = query.strip().lower()
        return len(q) < 8 or q.startswith("/") or q in {"hi", "hello", "hey", "thanks"}


def _extract_json(envelope: Any) -> Any:
    """Accept the envelope shapes used by Hermes MCP wrappers and parse VAULT JSON text."""
    if isinstance(envelope, dict):
        if envelope.get("ok") is False:
            raise RuntimeError(str(envelope.get("error") or "MCP call failed"))
        result = envelope.get("result", envelope)
        if isinstance(result, dict) and isinstance(result.get("content"), list):
            parts = []
            for item in result["content"]:
                if isinstance(item, dict) and item.get("type") == "text":
                    parts.append(str(item.get("text") or ""))
            result = "\n".join(parts)
        if isinstance(result, str):
            try:
                return json.loads(result)
            except ValueError:
                return {"text": result}
        return result
    return envelope


class VaultMemoryProvider(MemoryProvider):
    """Small synchronous provider. Recall failure never blocks or fails the user's turn."""

    @property
    def name(self) -> str:
        return _NAME

    def __init__(self, context: Any = None) -> None:
        self._collector_context = context
        self._context = None
        self._settings = dict(_DEFAULTS)
        self._last_warning = ""

    def is_available(self) -> bool:
        # Deliberately no network or process probing here; MCP startup happens lazily.
        return bool(self._settings.get("enabled", True))

    def initialize(self, session_id: str, **kwargs: Any) -> None:
        self._settings = _settings(str(kwargs.get("hermes_home") or "") or None)
        self._session_id = session_id

    def _ctx(self) -> Any:
        if callable(getattr(self._collector_context, "call_mcp", None)):
            return self._collector_context
        if self._context is not None:
            return self._context
        from hermes_cli.plugins import PluginContext, PluginManifest, get_plugin_manager

        self._context = PluginContext(PluginManifest(name=_NAME, key=_NAME), get_plugin_manager())
        return self._context

    def _mcp(self, tool: str, arguments: Dict[str, Any], timeout: Optional[float] = None) -> Any:
        server = str(self._settings.get("server") or "vault")
        seconds = timeout or float(self._settings.get("rpc_timeout_seconds") or 4)
        return _extract_json(self._ctx().call_mcp(server, tool, arguments, timeout=seconds))

    def prefetch(self, query: str, *, session_id: str = "") -> str:
        if not self._settings.get("enabled", True) or _trivial(query):
            return ""
        started = time.monotonic()
        try:
            payload = self._mcp(
                "recall",
                {
                    "question": query,
                    "budget_tokens": int(self._settings.get("budget_tokens") or 1400),
                },
                timeout=max(1.0, float(self._settings.get("budget_ms", 900)) / 1000.0),
            )
            context = str(_mapping(payload).get("context") or "")
            if not context.strip():
                return ""
            max_chars = int(self._settings.get("max_chars") or 3200)
            if len(context) > max_chars:
                context = context[: max_chars - 1].rstrip() + "…"
            return _HEADER + "\n" + context
        except PermissionError as exc:
            self._last_warning = f"VAULT MCP permission refused: {exc}"
        except Exception as exc:
            # A slow or absent local memory engine must not degrade Hermes conversations.
            self._last_warning = f"VAULT recall unavailable: {type(exc).__name__}"
            logger.debug("vault-memory recall failed after %.1fms", (time.monotonic() - started) * 1000, exc_info=True)
        return ""

    def queue_prefetch(self, query: str, *, session_id: str = "") -> None:
        return None

    def sync_turn(self, user: str, assistant: str, *, session_id: str = "", messages: Any = None) -> None:
        # Deliberately no automatic surveillance-style transcript archiving. Hermes memory writes
        # are mirrored only by on_memory_write; explicit VAULT writes stay user/agent-initiated.
        return None

    def on_memory_write(
        self,
        action: str,
        target: str,
        content: str,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        if action != "add" or not str(content or "").strip():
            return
        try:
            self._mcp("remember", {"content": str(content).strip()}, timeout=2.0)
        except Exception:
            logger.debug("vault-memory mirror write failed", exc_info=True)

    def system_prompt_block(self) -> str:
        return ""

    def get_tool_schemas(self) -> List[Dict[str, Any]]:
        return []

    def handle_tool_call(self, tool_name: str, args: Dict[str, Any], **kwargs: Any) -> Any:
        raise RuntimeError(f"unknown VAULT memory tool: {tool_name}")

    def get_config_schema(self) -> List[Dict[str, Any]]:
        return [
            {"key": "server", "description": "Hermes MCP server entry for VAULT", "default": "vault", "required": False},
            {"key": "budget_tokens", "description": "Maximum recall context tokens", "default": 1400, "required": False},
        ]

    def save_config(self, values: Dict[str, Any], hermes_home: str) -> None:
        path = os.path.join(hermes_home, "vault-memory.json")
        data = _config_file(hermes_home)
        data.update({k: v for k, v in values.items() if k in _DEFAULTS})
        os.makedirs(hermes_home, exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, sort_keys=True)

    def recall_status(self) -> Any:
        return None

    def shutdown(self) -> None:
        return None


def register(ctx: Any) -> None:
    ctx.register_memory_provider(VaultMemoryProvider(ctx))
