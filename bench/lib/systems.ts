// Memory systems under test. Every system returns {context, tokens, ms, extra}
// for a question; the runner then answers + judges identically for all.

import { embedQuery } from "../../src/core/embed.js";
import { recall, search } from "../../src/core/retrieve.js";
import type { VaultIndexer } from "../../src/core/index.js";
import type { ChunkRow } from "../../src/core/db.js";
import { countTokens } from "./llm.js";
import { verbatimRetrieve } from "./verbatim.js";

export interface QMeta {
  now?: Date;
  questionDate?: string;
  budgetTokens: number;
  // LongMemEval source item, required by external per-haystack systems.
  lmeItem?: import("./datasets.js").LmeItem;
  workDir?: string;
}

export interface CtxResult {
  context: string;
  tokens: number;
  ms: number;
  nItems?: number;
}

export interface MemorySystem {
  name: string;
  needsIndex: boolean; // false for pure-LLM baselines
  needsEmbeddings?: boolean; // default true when indexed
  getContext(idx: VaultIndexer | null, question: string, meta: QMeta): Promise<CtxResult>;
}

function packChunks(chunks: { text: string; ref: string; date?: string }[], budget: number): CtxResult {
  const lines: string[] = [];
  let used = 0;
  let i = 0;
  for (const c of chunks) {
    const t = countTokens(c.text) + 16;
    if (used + t > budget && lines.length) break;
    lines.push(`[${++i}] ${c.ref}${c.date ? ` (${c.date})` : ""}\n${c.text}`);
    used += t;
  }
  return { context: lines.join("\n\n"), tokens: used, ms: 0, nItems: lines.length };
}

// ---------- Engram full pipeline ----------
export const engram: MemorySystem = {
  name: "engram",
  needsIndex: true,
  async getContext(idx, question, meta) {
    const t0 = Date.now();
    const r = await recall(idx!.db, question, {
      budgetTokens: meta.budgetTokens,
      now: meta.now,
    });
    return { context: r.context, tokens: r.tokensUsed, ms: Date.now() - t0, nItems: r.hits.length };
  },
};

// ---------- ablation: BM25 only ----------
export const engramBm25: MemorySystem = {
  name: "engram-bm25",
  needsIndex: true,
  async getContext(idx, question, meta) {
    const t0 = Date.now();
    const r = await recall(idx!.db, question, {
      budgetTokens: meta.budgetTokens,
      now: meta.now,
      embed: false,
    });
    return { context: r.context, tokens: r.tokensUsed, ms: Date.now() - t0, nItems: r.hits.length };
  },
};

// ---------- ablation: vector only, no temporal/graph ----------
export const engramVec: MemorySystem = {
  name: "engram-vec",
  needsIndex: true,
  async getContext(idx, question, meta) {
    const t0 = Date.now();
    const hits = await search(idx!.db, question, {
      budgetTokens: meta.budgetTokens,
      now: new Date(0), // disable temporal by anchoring far past
    });
    const r = packChunks(
      hits.map((h) => ({
        text: h.snippet,
        ref: `${h.path}${h.headingPath ? "#" + h.headingPath : ""}`,
        date: h.dates[0],
      })),
      meta.budgetTokens
    );
    return { ...r, ms: Date.now() - t0, nItems: hits.length };
  },
};

// ---------- naive RAG: vector top-k, whole chunks, no fusion/dates ----------
export const naiveRag: MemorySystem = {
  name: "naive-rag",
  needsIndex: true,
  async getContext(idx, question, meta) {
    const t0 = Date.now();
    const v = await embedQuery(question);
    if (!v) return { context: "", tokens: 0, ms: Date.now() - t0 };
    const rows = idx!.db.db
      .prepare(`SELECT chunk_id, distance FROM chunks_vec WHERE embedding MATCH ? AND k = 12`)
      .all(Buffer.from(v.buffer, v.byteOffset, v.byteLength)) as {
      chunk_id: number;
      distance: number;
    }[];
    const chunks = rows.map((r) => {
      const c = idx!.db.db.prepare("SELECT * FROM chunks WHERE id=?").get(r.chunk_id) as ChunkRow;
      return {
        text: c.text.length > 1600 ? c.text.slice(0, 1600) + "…" : c.text,
        ref: c.path,
        date: c.dates.split(",")[0] || undefined,
      };
    });
    const r = packChunks(chunks, meta.budgetTokens);
    return { ...r, ms: Date.now() - t0 };
  },
};

// ---------- naive FTS: BM25 top-k on raw session text ----------
export const naiveFts: MemorySystem = {
  name: "naive-fts",
  needsIndex: true,
  needsEmbeddings: false,
  async getContext(idx, question, meta) {
    const t0 = Date.now();
    const terms = question
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2)
      .map((w) => `"${w}"`);
    const rows = terms.length
      ? (idx!.db.db
          .prepare(
            `SELECT c.* FROM chunks_fts JOIN chunks c ON c.id=chunks_fts.rowid
             WHERE chunks_fts MATCH ? ORDER BY rank LIMIT 12`
          )
          .all(terms.join(" OR ")) as ChunkRow[])
      : [];
    const r = packChunks(
      rows.map((c) => ({
        text: c.text.length > 1600 ? c.text.slice(0, 1600) + "…" : c.text,
        ref: c.path,
        date: c.dates.split(",")[0] || undefined,
      })),
      meta.budgetTokens
    );
    return { ...r, ms: Date.now() - t0 };
  },
};


// ---------- verbatim external memory (MIT; real engine through Python bridge) ----------
export const verbatim: MemorySystem = {
  name: "verbatim",
  needsIndex: false,
  needsEmbeddings: false,
  async getContext(_idx, question, meta) {
    if (!meta.lmeItem) throw new Error("verbatim system requires QMeta.lmeItem");
    if (!meta.workDir) throw new Error("verbatim system requires QMeta.workDir");
    const t0 = Date.now();
    const r = await verbatimRetrieve(meta.lmeItem, meta.workDir, {
      tokenBudget: meta.budgetTokens,
      qx: !/^(0|false|off)$/i.test(process.env.VERBATIM_QX || ""),
    });
    const context = r.context ?? "";
    return {
      context,
      tokens: countTokens(context),
      ms: Date.now() - t0,
      nItems: r.doc_ids?.length ?? 0,
    };
  },
};

export const SYSTEMS: Record<string, MemorySystem> = {
  engram,
  "engram-bm25": engramBm25,
  "engram-vec": engramVec,
  "naive-rag": naiveRag,
  "naive-fts": naiveFts,
  verbatim,
};
