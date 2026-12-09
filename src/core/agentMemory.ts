import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { VaultIndexer } from "./index.js";
import { loadConfig, vaultConfigPath, type BankPolicy, type VaultConfig } from "./db.js";
import { appendNote, writeNote } from "./vault.js";
import { recall } from "./retrieve.js";
import { memoryStats, entityProfile, listFacts } from "./memory.js";

export interface RetainInput {
  bank: string;
  content: string;
  agent?: string;
  sourceType?: string;
  sourceRef?: string;
  timestamp?: string;
  confidence?: number;
}

export interface MemoryBankInfo {
  id: string;
  path: string;
  facts: number;
  activeFacts: number;
  policy: BankPolicy;
}

export function cleanBankId(bank: string): string {
  const clean = bank.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) throw new Error("bank id is empty");
  return clean.slice(0, 80);
}

export function bankPath(cfg: VaultConfig, bank: string): string {
  return `${cfg.memoryFolder.replace(/^\/+|\/+$/g, "")}/${cleanBankId(bank)}/`;
}

export function authorizeBank(cfg: VaultConfig, bank: string, agent: string, op: "read" | "write"): void {
  const id = cleanBankId(bank);
  const policy = cfg.banks?.[id];
  if (!policy || policy.public) return;
  const principal = agent || "anonymous";
  const list = op === "read" ? policy.readers : policy.writers;
  // If a list is absent that operation is unrestricted; if present it is explicit.
  if (list && !list.includes(principal) && !list.includes("*")) {
    throw new Error(`agent '${principal}' does not have ${op} access to memory bank '${id}'`);
  }
}

function esc(v: string): string {
  return encodeURIComponent(v).replace(/%20/g, "_");
}

export function retainMemory(idx: VaultIndexer, input: RetainInput) {
  const cfg = loadConfig(idx.vaultRoot);
  const bank = cleanBankId(input.bank);
  const agent = input.agent || "unknown-agent";
  authorizeBank(cfg, bank, agent, "write");
  const now = input.timestamp ? new Date(input.timestamp) : new Date();
  if (Number.isNaN(+now)) throw new Error("invalid timestamp");
  const date = now.toISOString().slice(0, 10);
  const time = now.toISOString().slice(11, 16);
  const rel = `${bankPath(cfg, bank)}${date}.md`;
  if (!existsSync(join(idx.vaultRoot, rel))) {
    writeNote(idx, rel, `---\ndate: ${date}\nbank: ${bank}\ntype: agent-memory\n---\n\n# Memory ${date}\n\n## Entries\n\n`);
  }
  const prov = [
    `bank=${esc(bank)}`,
    `agent=${esc(agent)}`,
    `source_type=${esc(input.sourceType || "api")}`,
    input.sourceRef ? `source_ref=${esc(input.sourceRef)}` : "",
    `written_at=${esc(now.toISOString())}`,
  ].filter(Boolean).join(" ");
  appendNote(idx, rel, `- ${time} — ${input.content.trim()} <!-- provenance:${prov} -->`, "Entries");
  const consolidation = idx.consolidateMemory();
  return { bank, path: rel, retained: input.content.trim(), agent, consolidation };
}

export async function recallMemory(
  idx: VaultIndexer,
  bank: string,
  question: string,
  opts: { agent?: string; budgetTokens?: number; maxHits?: number } = {}
) {
  const cfg = loadConfig(idx.vaultRoot);
  const id = cleanBankId(bank);
  authorizeBank(cfg, id, opts.agent || "anonymous", "read");
  const pathPrefix = bankPath(cfg, id);
  const r = await recall(idx.db, question, {
    budgetTokens: opts.budgetTokens ?? 2048,
    maxHits: opts.maxHits,
    pathPrefix,
  });
  const blocks = listMemoryBlocks(idx, id);
  const blockText = blocks.length
    ? `### Always-visible memory blocks\n\n${blocks.map((b) => `**${b.label}**\n${b.content.trim()}`).join("\n\n")}`
    : "";
  return { ...r, context: blockText ? `${blockText}\n\n${r.context}` : r.context, blocks: blocks.map((b) => ({ label: b.label, path: b.path })), bank: id, pathPrefix };
}

export function listMemoryBanks(idx: VaultIndexer): MemoryBankInfo[] {
  const cfg = loadConfig(idx.vaultRoot);
  const root = join(idx.vaultRoot, cfg.memoryFolder);
  const ids = new Set<string>();
  if (existsSync(root)) {
    for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory()) ids.add(d.name);
  }
  for (const row of idx.db.db.prepare("SELECT DISTINCT bank FROM facts WHERE bank != ''").all() as { bank: string }[]) ids.add(row.bank);
  return [...ids].sort().map((id) => ({
    id,
    path: bankPath(cfg, id),
    facts: (idx.db.db.prepare("SELECT count(*) c FROM facts WHERE bank=?").get(id) as { c: number }).c,
    activeFacts: (idx.db.db.prepare("SELECT count(*) c FROM facts WHERE bank=? AND status='active'").get(id) as { c: number }).c,
    policy: cfg.banks?.[id] ?? { public: true },
  }));
}

export function setBankPolicy(idx: VaultIndexer, bank: string, policy: BankPolicy) {
  const id = cleanBankId(bank);
  const cfg = loadConfig(idx.vaultRoot);
  const next = { ...cfg, banks: { ...(cfg.banks ?? {}), [id]: policy } };
  const p = vaultConfigPath(idx.vaultRoot);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(next, null, 2));
  return { bank: id, policy };
}

export function listConflicts(idx: VaultIndexer, bank?: string) {
  const rows = bank
    ? idx.db.db.prepare(`SELECT DISTINCT c.* FROM conflicts c JOIN facts f ON f.subject=c.subject AND f.predicate=c.predicate WHERE f.bank=? ORDER BY last_seen DESC`).all(cleanBankId(bank))
    : idx.db.db.prepare("SELECT * FROM conflicts ORDER BY last_seen DESC").all();
  return rows;
}

export function factHistory(idx: VaultIndexer, factId: number) {
  return idx.db.db.prepare("SELECT * FROM fact_history WHERE fact_id=? ORDER BY changed_at,id").all(factId);
}

export function writeMemoryBlock(
  idx: VaultIndexer,
  bank: string,
  label: string,
  value: string,
  opts: { agent?: string; description?: string; readOnly?: boolean } = {}
) {
  const cfg = loadConfig(idx.vaultRoot);
  const id = cleanBankId(bank);
  authorizeBank(cfg, id, opts.agent || "anonymous", "write");
  const cleanLabel = label.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!cleanLabel) throw new Error("memory block label is empty");
  const rel = `${bankPath(cfg, id)}blocks/${cleanLabel}.md`;
  const existing = existsSync(join(idx.vaultRoot, rel)) ? readFileSync(join(idx.vaultRoot, rel), "utf8") : "";
  if (/^readonly:\s*true\s*$/m.test(existing)) throw new Error(`memory block '${cleanLabel}' is read-only`);
  writeNote(idx, rel, `---\nlabel: ${cleanLabel}\nbank: ${id}\ntype: memory-block\nreadonly: ${opts.readOnly ? "true" : "false"}\ndescription: ${JSON.stringify(opts.description || "")}\n---\n\n${value.trim()}\n`);
  return { bank: id, label: cleanLabel, path: rel, chars: value.length };
}

export function listMemoryBlocks(idx: VaultIndexer, bank: string) {
  const cfg = loadConfig(idx.vaultRoot);
  const id = cleanBankId(bank);
  const dir = join(idx.vaultRoot, bankPath(cfg, id), "blocks");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => {
    const text = readFileSync(join(dir, f), "utf8");
    return { label: f.replace(/\.md$/, ""), path: `${bankPath(cfg, id)}blocks/${f}`, content: text.replace(/^---[\s\S]*?---\s*/, "") };
  });
}

/** Deterministic reflection: consolidate state, surface open contradictions,
 * and summarize the strongest current observations. The report is plain
 * markdown when persisted, so it remains inspectable and editable by humans. */
export function reflectMemory(
  idx: VaultIndexer,
  bank: string,
  opts: { agent?: string; topic?: string; persist?: boolean } = {}
) {
  const cfg = loadConfig(idx.vaultRoot);
  const id = cleanBankId(bank);
  authorizeBank(cfg, id, opts.agent || "anonymous", "read");
  const consolidation = idx.consolidateMemory();
  const facts = listFacts(idx.db, { limit: 200 }).filter((f) => (f as { bank?: string }).bank === id || !bank);
  const conflicts = listConflicts(idx, id) as Record<string, unknown>[];
  const entities = (idx.db.db.prepare(
    `SELECT e.name,count(*) n FROM entities e JOIN chunk_entities ce ON ce.entity=e.name JOIN chunks c ON c.id=ce.chunk_id
     WHERE c.path LIKE ? GROUP BY e.name ORDER BY n DESC LIMIT 12`
  ).all(`${bankPath(cfg, id)}%`) as { name: string; n: number }[]);
  const lines = [
    `# Reflection${opts.topic ? `: ${opts.topic}` : ""}`,
    "",
    `Bank: \`${id}\` · ${consolidation.activeFacts} active facts · ${consolidation.superseded} superseded in latest consolidation`,
    "",
    "## Current memory state",
    ...facts.filter((f) => f.status === "active").slice(0, 15).map((f) => `- ${f.subject} ${f.predicate.replace(/_/g, " ")}: **${f.object}** (${f.date}, ${f.path})`),
    "",
    "## Open conflicts",
    ...(conflicts.length ? conflicts.map((c) => `- ${c.subject} ${String(c.predicate).replace(/_/g, " ")}: ${c.objects_json}`) : ["- none"]),
    "",
    "## Salient entities",
    ...(entities.length ? entities.map((e) => `- ${e.name} (${e.n} mentions)`) : ["- none"]),
  ];
  const text = lines.join("\n");
  let path: string | undefined;
  if (opts.persist) {
    authorizeBank(cfg, id, opts.agent || "anonymous", "write");
    const date = new Date().toISOString().slice(0, 10);
    path = `${bankPath(cfg, id)}reflections/${date}.md`;
    writeNote(idx, path, `---\ndate: ${date}\nbank: ${id}\ntype: reflection\nagent: ${opts.agent || "anonymous"}\n---\n\n${text}\n`);
  }
  return { bank: id, reflection: text, path, consolidation, conflicts: conflicts.length, stats: memoryStats(idx.db) };
}

export { memoryStats, entityProfile };
