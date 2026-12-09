// TypeScript bench bridge to the external verbatim checkout. The Python
// adapter owns ingest/retrieval; this file only serializes requests and
// manages parallel pre-ingestion of independent benchmark haystacks.

import { spawn } from "node:child_process";
import { homedir, cpus } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { LmeItem } from "./datasets.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ADAPTER = join(HERE, "verbatim_adapter.py");

export interface VerbatimOptions {
  tokenBudget?: number;
  qx?: boolean;
  qxModel?: string;
  infer?: boolean;
  settleTimeoutS?: number;
  timeoutMs?: number;
}

export interface VerbatimResult {
  ok: boolean;
  error?: string;
  question_id?: string;
  doc_ids?: string[];
  hit_doc_ids?: string[];
  context?: string;
  retrieve_ms?: number;
  provider_search_ms?: number;
  provider_retrieve_ms?: number;
  status?: string;
  cached?: boolean;
  ingest_ms?: number;
  ingest?: unknown;
  provider_record?: Record<string, unknown>;
}

export function verbatimRepo(): string {
  return process.env.VERBATIM_REPO || join(homedir(), "verbatim");
}

export function verbatimStoreDir(workRoot: string, item: LmeItem): string {
  const safe = item.question_id.replace(/[^A-Za-z0-9_.-]/g, "_");
  return join(workRoot, "verbatim-stores", safe);
}

function truthyEnv(name: string, fallback: boolean): boolean {
  const raw = process.env.VERBATIM_INFER;
  if (name === "VERBATIM_INFER" && raw !== undefined) return !/^(0|false|off)$/i.test(raw);
  return fallback;
}

async function runAdapter(req: Record<string, unknown>, timeoutMs = 20 * 60 * 1000): Promise<VerbatimResult> {
  return await new Promise((resolve, reject) => {
    const child = spawn("python3", [ADAPTER], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`verbatim adapter timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      let parsed: VerbatimResult | null = null;
      try {
        parsed = JSON.parse(stdout.trim().split("\n").pop() || "") as VerbatimResult;
      } catch {
        // fall through to process error
      }
      if (code === 0 && parsed?.ok) resolve(parsed);
      else reject(new Error(parsed?.error || `verbatim adapter exited ${code}: ${stderr.slice(-1200)}`));
    });
    child.stdin.end(JSON.stringify(req));
  });
}

function requestFor(item: LmeItem, workRoot: string, mode: "ensure" | "retrieve", opts: VerbatimOptions): Record<string, unknown> {
  return {
    mode,
    question_id: item.question_id,
    question: item.question,
    question_date: item.question_date,
    haystack_sessions: item.haystack_sessions,
    haystack_dates: item.haystack_dates,
    store_dir: verbatimStoreDir(workRoot, item),
    verbatim_repo: verbatimRepo(),
    token_budget: opts.tokenBudget ?? 16000,
    qx: opts.qx ?? !/^(0|false|off)$/i.test(process.env.VERBATIM_QX || ""),
    qx_model: opts.qxModel ?? process.env.VERBATIM_QX_MODEL ?? "qwen2.5:1.5b",
    infer: opts.infer ?? truthyEnv("VERBATIM_INFER", true),
    settle_timeout_s: opts.settleTimeoutS ?? 300,
    k: 64,
  };
}

export async function verbatimEnsure(item: LmeItem, workRoot: string, opts: VerbatimOptions = {}): Promise<VerbatimResult> {
  return await runAdapter(requestFor(item, workRoot, "ensure", opts), opts.timeoutMs ?? Number(process.env.VERBATIM_TIMEOUT_MS || 20 * 60 * 1000));
}

export async function verbatimRetrieve(item: LmeItem, workRoot: string, opts: VerbatimOptions = {}): Promise<VerbatimResult> {
  return await runAdapter(requestFor(item, workRoot, "retrieve", opts), opts.timeoutMs ?? Number(process.env.VERBATIM_TIMEOUT_MS || 20 * 60 * 1000));
}

/** Parallel pre-ingest independent LongMemEval haystacks. Retrieval remains
 * sequential/latency-clean; this pool exists because verbatim's real write
 * path is CPU/job heavy and each haystack is used by exactly one question. */
export async function prebuildVerbatim(items: LmeItem[], workRoot: string, workers?: number): Promise<void> {
  const width = Math.max(1, workers ?? +(process.env.VERBATIM_PREBUILD_WORKERS || Math.min(6, Math.max(1, cpus().length / 2))));
  let next = 0;
  let done = 0;
  const failures: string[] = [];
  const started = Date.now();
  async function worker(): Promise<void> {
    while (next < items.length) {
      const item = items[next++];
      const label = `${item.question_id} (${done + 1}/${items.length} started)`;
      try {
        const r = await verbatimEnsure(item, workRoot);
        done++;
        console.log(`verbatim prebuild ${done}/${items.length} ${item.question_id} cached=${r.cached ? 1 : 0} ingest_ms=${Math.round(r.ingest_ms ?? 0)} elapsed=${Math.round((Date.now() - started) / 1000)}s`);
      } catch (e) {
        done++;
        failures.push(`${item.question_id}: ${String(e).slice(0, 240)}`);
        console.error(`verbatim prebuild failed ${label}: ${String(e).slice(0, 240)}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  if (failures.length) throw new Error(`verbatim prebuild failures (${failures.length}): ${failures.slice(0, 4).join(" | ")}`);
}
