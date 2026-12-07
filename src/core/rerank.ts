// Optional local cross-encoder reranking. The model is ONNX/int8 through
// @huggingface/transformers, cached locally, and never requires a paid API.

import { homedir } from "node:os";
import { join } from "node:path";

const MODEL = process.env.ENGRAM_RERANK_MODEL || "Xenova/ms-marco-MiniLM-L-6-v2";
let loadPromise: Promise<{ tok: unknown; model: unknown } | null> | null = null;

export function rerankerEnabled(): boolean {
  const v = (process.env.ENGRAM_RERANKER || "").toLowerCase();
  return v === "1" || v === "true" || v === "on" || !!process.env.ENGRAM_RERANK_MODEL;
}

async function load(): Promise<{ tok: unknown; model: unknown } | null> {
  if (!rerankerEnabled()) return null;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import("@huggingface/transformers");
        env.cacheDir = join(homedir(), ".engram", "models");
        env.allowRemoteModels = true;
        const [tok, model] = await Promise.all([
          AutoTokenizer.from_pretrained(MODEL),
          AutoModelForSequenceClassification.from_pretrained(MODEL, { dtype: "q8" }),
        ]);
        return { tok, model };
      } catch (e) {
        if (process.env.ENGRAM_DEBUG) console.error("[rerank] load failed:", e);
        return null;
      }
    })();
  }
  return loadPromise;
}

/** Score query/document pairs. Returns null when unavailable; callers must
 * treat this as an optional refinement, not a hard dependency. */
export async function rerankPairs(query: string, docs: string[]): Promise<number[] | null> {
  const loaded = await load();
  if (!loaded || !docs.length) return null;
  try {
    const tok = loaded.tok as (texts: string[], opts: Record<string, unknown>) => Promise<Record<string, unknown>>;
    const model = loaded.model as (inputs: Record<string, unknown>) => Promise<{ logits: { data: ArrayLike<number> } }>;
    const queries = docs.map(() => query.slice(0, 1200));
    const passages = docs.map((d) => d.slice(0, 4200));
    const inputs = await tok(queries, {
      text_pair: passages,
      padding: true,
      truncation: true,
      max_length: 384,
    });
    const out = await model(inputs);
    return Array.from(out.logits.data).slice(0, docs.length);
  } catch (e) {
    if (process.env.ENGRAM_DEBUG) console.error("[rerank] inference failed:", e);
    return null;
  }
}

export function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}
