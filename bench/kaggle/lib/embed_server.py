"""Minimal OpenAI-compatible embeddings server.

Usage: python embed_server.py <model_name> <port>
Exposes POST /v1/embeddings {model, input:[str]} → {data:[{embedding:[float]}]}
so the TS harness (ENGRAM_EMBED_BASE_URL) and competitor adapters share one
local embedder. Default on Kaggle: nomic-ai/nomic-embed-text-v1.5 (matches
the production Ollama default; query/document prefixes are applied client-side
by Engram, so the server must embed raw text — do not add prompts here).
"""

import sys

import uvicorn
from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI()
_model = None
_model_name = "nomic-embed-text"


def get_model():
    global _model
    if _model is None:
        from sentence_transformers import SentenceTransformer
        _model = SentenceTransformer(_model_name, trust_remote_code=True)
    return _model


class EmbReq(BaseModel):
    model: str | None = None
    input: str | list[str]


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/v1/embeddings")
def embeddings(req: EmbReq):
    texts = [req.input] if isinstance(req.input, str) else req.input
    vecs = get_model().encode(texts, normalize_embeddings=True)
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
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
