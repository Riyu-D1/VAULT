"""Minimal OpenAI-compatible embeddings server.

Usage: python embed_server.py <model_name> <port>
Exposes POST /v1/embeddings {model, input:[str]} → {data:[{embedding:[float]}]}
so the TS harness (ENGRAM_EMBED_BASE_URL) and competitor adapters share one
local embedder. Default on Kaggle: nomic-ai/nomic-embed-text-v1.5 (matches
the production Ollama default; query/document prefixes are applied client-side
by Engram, so the server must embed raw text — do not add prompts here).
"""

import os
import sys
import threading

import uvicorn
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI()
_model = None
_model_name = "nomic-embed-text"
_model_device = "cpu"
_lock = threading.RLock()
_batch_size = int(os.environ.get("BENCH_EMBED_BATCH_SIZE", "4"))


def _patch_nomic_transformers5(model):
    """Restore the transformers-v4 mask helper expected by nomic-bert remote code.

    nomic-embed-text-v1.5 loads nomic-bert-2048@7710840, whose forward() calls
    self.get_extended_attention_mask(). transformers v5 removed that method
    from PreTrainedModel. The upstream compatibility commit is still unmerged,
    so bind the bidirectional-encoder implementation locally. Inputs here are
    plain token batches (no causal/encoder-decoder masks), so the simple v4
    broadcast semantics are exact for this server.
    """
    import types
    import torch

    def get_extended_attention_mask(self, attention_mask, input_shape, dtype=None):
        del input_shape
        if dtype is None:
            try:
                dtype = self.dtype
            except Exception:
                dtype = next(self.parameters()).dtype
        if attention_mask.dim() == 2:
            extended = attention_mask[:, None, None, :]
        elif attention_mask.dim() == 3:
            extended = attention_mask[:, None, :, :]
        else:
            extended = attention_mask
        extended = extended.to(dtype=dtype)
        return (1.0 - extended) * torch.finfo(dtype).min

    for module in model.modules():
        if type(module).__name__ == "NomicBertModel" and not hasattr(module, "get_extended_attention_mask"):
            module.get_extended_attention_mask = types.MethodType(get_extended_attention_mask, module)
            print("patched nomic-bert transformers-v5 attention-mask shim", flush=True)
        # transformers v5 meta-device initialization does not materialize this
        # non-persistent rotary/attention buffer reliably. Restore the scalar
        # used by the eager fallback path (the preferred SDPA path ignores it).
        if hasattr(module, "head_dim") and hasattr(module, "norm_factor"):
            try:
                device = next(module.parameters()).device
                dtype = torch.get_default_dtype()
                module.norm_factor = torch.sqrt(
                    torch.tensor(module.head_dim, dtype=torch.float32, device=device)
                ).to(dtype)
            except Exception:
                pass


def _default_device() -> str:
    requested = os.environ.get("BENCH_EMBED_DEVICE", "auto")
    if requested != "auto":
        return requested or "cpu"
    try:
        import torch
        if not torch.cuda.is_available():
            return "cpu"
        if torch.cuda.device_count() > 1:
            return "cuda:1"
        name = torch.cuda.get_device_name(0)
        total_gib = torch.cuda.get_device_properties(0).total_memory / 1024**3
        if "T4" in name or total_gib <= 16:
            return "cpu"
        return "cuda:0"
    except Exception:
        return "cpu"


def _trust_remote_code() -> bool:
    return os.environ.get("BENCH_EMBED_TRUST_REMOTE_CODE", "0").lower() in {"1", "true", "yes"}


def get_model():
    global _model, _model_device
    with _lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer
            device = _default_device()
            trust_remote = _trust_remote_code()
            model = SentenceTransformer(
                _model_name,
                device=device,
                trust_remote_code=trust_remote,
            )
            if device.startswith("cuda") and os.environ.get("BENCH_EMBED_FP16", "1") != "0":
                try:
                    model = model.half()
                except Exception as e:
                    print(f"embedding fp16 conversion unavailable: {e}", flush=True)
            if trust_remote and "nomic" in _model_name.lower():
                _patch_nomic_transformers5(model)
            warmup_text = "embedding warmup " + ("representative document tokens " * 220)
            model.encode(
                [warmup_text[:6000]] * _batch_size,
                batch_size=_batch_size,
                normalize_embeddings=True,
            )
            _model = model
            _model_device = device
            print(
                f"embedding model loaded: {_model_name} device={device} "
                f"batch_size={_batch_size} trust_remote_code={trust_remote}",
                flush=True,
            )
    return _model


def encode_texts(texts: list[str]):
    with _lock:
        return get_model().encode(
            texts,
            batch_size=_batch_size,
            normalize_embeddings=True,
        )


class EmbReq(BaseModel):
    model: str | None = None
    input: str | list[str]


@app.get("/health")
def health():
    # Exercise the model, not just uvicorn: the benchmark must fail fast here
    # rather than silently falling back to BM25 when embeddings are broken.
    vec = encode_texts(["embedding health check"])[0]
    return {
        "ok": True,
        "dim": len(vec),
        "model": _model_name,
        "device": _model_device,
        "batch_size": _batch_size,
    }


@app.post("/v1/embeddings")
def embeddings(req: EmbReq):
    texts = [req.input] if isinstance(req.input, str) else req.input
    vecs = encode_texts(texts)
    return {
        "object": "list",
        "model": req.model or _model_name,
        "data": [
            {"object": "embedding", "index": i, "embedding": v.tolist()}
            for i, v in enumerate(vecs)
        ],
    }


if __name__ == "__main__":
    _model_name = sys.argv[1] if len(sys.argv) > 1 else "BAAI/bge-small-en-v1.5"
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8001
    get_model()
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
