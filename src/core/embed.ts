// Local embeddings, two interchangeable backends (never requires a paid API):
//   - "ollama"       : http://$OLLAMA_HOST/api/embed (default model nomic-embed-text)
//   - "transformers" : @huggingface/transformers ONNX, model cached in ~/.engram/models
// Backend order comes from ENGRAM_EMBED_BACKEND (default: ollama first if
// reachable, else transformers). If both fail, engine runs BM25-only.

import { homedir } from "node:os";
import { join } from "node:path";

const OLLAMA_HOST = process.env.OLLAMA_HOST || "http://localhost:11434";
const OLLAMA_MODEL = process.env.ENGRAM_OLLAMA_EMBED_MODEL || "nomic-embed-text";
const HF_MODEL = process.env.ENGRAM_EMBED_MODEL || "Snowflake/snowflake-arctic-embed-s";
// OpenAI-compatible embeddings endpoint (vLLM, our Kaggle embed server, or any
// /v1/embeddings API). Set ENGRAM_EMBED_BASE_URL to enable.
const OAI_BASE = process.env.ENGRAM_EMBED_BASE_URL || "";
const OAI_KEY = process.env.ENGRAM_EMBED_API_KEY || "";
const OAI_MODEL = process.env.ENGRAM_EMBED_OPENAI_MODEL || "nomic-embed-text";

export let embeddingsAvailable: boolean | null = null;
export let embedBackend: string | null = null;

export function modelCacheDir(): string {
  return join(homedir(), ".engram", "models");
}

function normalize(v: number[] | Float32Array): Float32Array {
  const f = v instanceof Float32Array ? v : new Float32Array(v);
  let n = 0;
  for (let i = 0; i < f.length; i++) n += f[i] * f[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < f.length; i++) f[i] /= n;
  return f;
}

/** Embedding models truncate silently at their context window (nomic: 2048
 * tokens in default Ollama config). Feeding a 20k-token chunk wastes minutes of
 * CPU on tokens that are then discarded — and oversized batches time out. We
 * truncate explicitly instead: head-heavy with a tail slice, so both the chunk
 * topic and late-appearing facts are represented. ~6000 chars ≈ 1500 tokens. */
export function truncateForEmbedding(text: string, maxChars = 6000): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head;
  return text.slice(0, head) + "\n[...]\n" + text.slice(-tail);
}

async function ollamaUp(): Promise<boolean> {
  try {
    const r = await fetch(`${OLLAMA_HOST}/api/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function embedOllama(texts: string[]): Promise<Float32Array[] | null> {
  try {
    const r = await fetch(`${OLLAMA_HOST}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: OLLAMA_MODEL, input: texts }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { embeddings?: number[][] };
    if (!j.embeddings?.length) return null;
    return j.embeddings.map((e) => normalize(e));
  } catch {
    return null;
  }
}

async function embedOpenAI(texts: string[]): Promise<Float32Array[] | null> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (OAI_KEY) headers.Authorization = `Bearer ${OAI_KEY}`;
    const r = await fetch(`${OAI_BASE.replace(/\/$/, "")}/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: OAI_MODEL, input: texts }),
      signal: AbortSignal.timeout(Number(process.env.ENGRAM_EMBED_TIMEOUT_MS || 600_000)),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { data?: { embedding: number[] }[] };
    if (!j.data?.length) return null;
    return j.data.map((d) => normalize(d.embedding));
  } catch {
    return null;
  }
}

let pipelinePromise: Promise<unknown> | null = null;

async function getPipeline(): Promise<unknown> {
  if (!pipelinePromise) {
    pipelinePromise = (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.cacheDir = modelCacheDir();
      env.allowRemoteModels = true;
      return await pipeline("feature-extraction", HF_MODEL, { dtype: "q8" });
    })();
  }
  return pipelinePromise;
}

async function embedTransformers(texts: string[]): Promise<Float32Array[] | null> {
  try {
    const pipe = (await getPipeline()) as (
      t: string[],
      o: { pooling: string; normalize: boolean }
    ) => Promise<{ dims: number[]; data: Float32Array }>;
    const pooling = process.env.ENGRAM_EMBED_POOLING || (HF_MODEL.toLowerCase().includes("snowflake-arctic") ? "cls" : "mean");
    const out = await pipe(texts, { pooling, normalize: true });
    const dim = out.dims[out.dims.length - 1];
    const res: Float32Array[] = [];
    for (let i = 0; i < texts.length; i++) {
      res.push(out.data.slice(i * dim, (i + 1) * dim) as Float32Array);
    }
    return res;
  } catch (e) {
    if (process.env.ENGRAM_DEBUG) console.error("[embed transformers] failed:", e);
    return null;
  }
}

let backendOrder: string[] | null = null;

async function resolveOrder(): Promise<string[]> {
  if (backendOrder) return backendOrder;
  const want = (process.env.ENGRAM_EMBED_BACKEND || "auto").toLowerCase();
  if (want === "none" || want === "off") backendOrder = [];
  else if (want === "ollama") backendOrder = ["ollama"];
  else if (want === "transformers") backendOrder = ["transformers"];
  else if (want === "openai") backendOrder = OAI_BASE ? ["openai"] : [];
  else if (OAI_BASE) backendOrder = ["openai", "transformers"];
  else backendOrder = (await ollamaUp()) ? ["ollama", "transformers"] : ["transformers"];
  return backendOrder;
}

export type EmbedKind = "document" | "query";

function modelNameForBackend(backend: string): string {
  return backend === "ollama" ? OLLAMA_MODEL : backend === "openai" ? OAI_MODEL : HF_MODEL;
}

/** Retrieval models are trained with asymmetric prompts. Using the raw query
 * for both sides measurably degrades nomic/e5/arctic retrieval, so prefixes are
 * part of the embedding contract and overridable for custom servers. */
export function embedPrefix(backend: string, kind: EmbedKind): string {
  const custom = kind === "query" ? process.env.ENGRAM_EMBED_QUERY_PREFIX : process.env.ENGRAM_EMBED_DOC_PREFIX;
  if (custom !== undefined) return custom;
  const model = modelNameForBackend(backend).toLowerCase();
  if (model.includes("nomic-embed")) return kind === "query" ? "search_query: " : "search_document: ";
  if (model.includes("snowflake-arctic")) {
    return kind === "query" ? "Represent this sentence for searching relevant passages: " : "";
  }
  if (/(^|[\/-])e5|bge-/.test(model)) return kind === "query" ? "query: " : "passage: ";
  return "";
}

export function embeddingSignature(): string {
  const backend = embedBackend ?? "unknown";
  return [backend, modelNameForBackend(backend), embedPrefix(backend, "document"), embedPrefix(backend, "query")].join("|");
}

export async function embed(texts: string[], kind: EmbedKind = "document"): Promise<Float32Array[] | null> {
  for (const b of await resolveOrder()) {
    const prefixed = texts.map((t) => embedPrefix(b, kind) + truncateForEmbedding(t));
    const r =
      b === "ollama" ? await embedOllama(prefixed)
      : b === "openai" ? await embedOpenAI(prefixed)
      : await embedTransformers(prefixed);
    if (r && r.length) {
      embeddingsAvailable = true;
      embedBackend = b;
      return r;
    }
  }
  embeddingsAvailable = false;
  return null;
}

export async function embedQuery(text: string): Promise<Float32Array | null> {
  const r = await embed([text], "query");
  return r ? r[0] : null;
}
