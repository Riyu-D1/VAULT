// Convert benchmark conversational data into a plain-markdown vault.
// One note per session — mirrors how a user's chat-memory vault would look.

import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { initVault, VaultIndexer } from "../../src/core/index.js";
import { renderTurn } from "../../src/core/turns.js";
import type { LmeItem, LocomoTurn } from "./datasets.js";
import { lmeDate, type LocomoConv, locomoSessions } from "./datasets.js";

const esc = (s: string) => s.replace(/\s+/g, " ").trim();

function writeIfChanged(path: string, content: string): void {
  if (!existsSync(path) || readFileSync(path, "utf8") !== content) writeFileSync(path, content);
}


/** LME raw ids leak the answer (`answer_…`). Use positional opaque ids inside
 * benchmark vaults and expose the mapping only to the evaluator. */
export function opaqueLmeSessionId(index: number): string {
  return `s${String(index).padStart(3, "0")}`;
}

export function lmeGoldOpaqueIds(item: LmeItem): string[] {
  return item.answer_session_ids
    .map((raw) => item.haystack_session_ids.indexOf(raw))
    .filter((i) => i !== -1)
    .map(opaqueLmeSessionId);
}

export function locomoTurnText(turn: LocomoTurn): string {
  const caption = esc(turn.blip_caption ?? "");
  return [esc(turn.text), caption && `[Image caption: ${caption}]`].filter(Boolean).join(" ");
}

export function renderLocomoTurn(turn: LocomoTurn): string {
  return renderTurn({ speaker: turn.speaker, ref: turn.dia_id, text: locomoTurnText(turn) });
}

export function lmeTurnId(sessionIndex: number, turnIndex: number): string {
  return `${opaqueLmeSessionId(sessionIndex)}:t${turnIndex + 1}`;
}

/** Write an LME haystack as session notes; returns vault dir. */
export function vaultFromLme(root: string, item: LmeItem): string {
  const dir = join(root, item.question_id);
  if (process.env.BENCH_REUSE_VAULTS !== "1") rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "sessions"), { recursive: true });
  item.haystack_sessions.forEach((session, i) => {
    const date = item.haystack_dates[i] ?? "";
    const iso = lmeDate(date).toISOString().slice(0, 10);
    const sid = opaqueLmeSessionId(i);
    const body = session
      .map((t, j) => renderTurn({ speaker: t.role, ref: lmeTurnId(i, j), text: esc(t.content) }))
      .join("\n\n");
    const md = `---\ndate: ${iso}\nsession_id: ${sid}\ntags: [chat-session]\n---\n\n# Session ${iso} (${sid})\n\n${body}\n`;
    writeIfChanged(join(dir, "sessions", `${iso}_${sid}.md`), md);
  });
  return dir;
}

/** Write a LoCoMo conversation as session notes; returns vault dir. */
export function vaultFromLocomo(root: string, conv: LocomoConv): string {
  const dir = join(root, conv.sample_id.replace(/[^\w-]/g, "_"));
  if (process.env.BENCH_REUSE_VAULTS !== "1") rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "sessions"), { recursive: true });
  for (const s of locomoSessions(conv.conversation)) {
    const body = s.turns.map(t => renderTurn({ speaker: t.speaker, ref: t.dia_id, text: esc(t.text) })).join("\n\n");
    const captions = Object.fromEntries(s.turns.flatMap(turn =>
      turn.blip_caption?.trim() ? [[turn.dia_id, esc(turn.blip_caption)]] : []));
    const md = `---\nturn_captions: ${JSON.stringify(captions)}\ndate: ${s.date}\nsession_id: ${s.id}\ntags: [chat-session]\n---\n\n# ${s.id} ${s.date}\n\n${body}\n`;
    writeIfChanged(join(dir, "sessions", `${s.date}_${s.id}.md`), md);
  }
  return dir;
}

/** Index a vault dir and return the indexer (caller closes). */
export async function indexVault(dir: string, embed = true): Promise<VaultIndexer> {
  initVault(dir);
  const idx = new VaultIndexer(dir);
  // Retrieval-only benchmark iterations reuse immutable haystacks. Scanning
  // every note just to prove that costs far more than retrieval itself on CPU,
  // so make the fast path explicit and opt-in rather than silently stale.
  const cached = existsSync(join(dir, ".engram", "index.db"));
  const stats = cached ? idx.db.stats() : null;
  const complete = !!stats && (!embed || stats.embedded === stats.chunks);
  if (!(process.env.BENCH_SKIP_SCAN === "1" && process.env.BENCH_REUSE_VAULTS === "1" && complete)) {
    await idx.scan({ embed });
  }
  return idx;
}
