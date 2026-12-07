import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import type { EngramDB } from "./db.js";
import type { VaultIndexer } from "./index.js";
import { readNote, writeNote } from "./vault.js";

export interface Mention {
  path: string;
  line: number;
  snippet: string;
  kind: "linked" | "unlinked";
}

/** Obsidian-style unlinked mentions: occurrences of a note title/basename that
 * are not already inside a wikilink. Case-insensitive, phrase-boundary aware. */
export function unlinkedMentions(db: EngramDB, notePath: string): Mention[] {
  const title = notePath.split("/").pop()!.replace(/\.md$/i, "");
  if (title.length < 2) return [];
  const rows = db.db.prepare("SELECT path,id,text,start_line FROM chunks WHERE path != ?").all(notePath) as { path: string; id: number; text: string; start_line: number }[];
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^\\[\\w])${esc}(?![\\w\\]])`, "i");
  const linkedRows = db.db.prepare("SELECT DISTINCT src_path FROM links WHERE dst_path=? OR lower(dst_target)=lower(?)").all(notePath, title) as { src_path: string }[];
  const linkedPaths = new Set(linkedRows.map((r) => r.src_path));
  const out: Mention[] = [];
  for (const r of rows) {
    if (linkedPaths.has(r.path)) continue;
    const lines = r.text.split("\n");
    lines.forEach((line, i) => {
      if (re.test(line)) out.push({ path: r.path, line: r.start_line + i, snippet: line.trim().slice(0, 240), kind: "unlinked" });
    });
  }
  return out.slice(0, 200);
}

export interface AutoLinkSuggestion {
  sourcePath: string;
  targetPath: string;
  targetTitle: string;
  line: number;
  snippet: string;
  confidence: number;
  reason: string;
}

export function autoLinkSuggestions(db: EngramDB, sourcePath: string): AutoLinkSuggestion[] {
  const src = db.getFile(sourcePath);
  if (!src) return [];
  const rows = db.db.prepare("SELECT text,start_line FROM chunks WHERE path=? ORDER BY seq").all(sourcePath) as { text: string; start_line: number }[];
  const files = db.allFiles().filter((f) => f.path !== sourcePath && f.path.endsWith(".md"));
  const existing = new Set((db.db.prepare("SELECT dst_path FROM links WHERE src_path=? AND dst_path IS NOT NULL").all(sourcePath) as { dst_path: string }[]).map((r) => r.dst_path));
  const out: AutoLinkSuggestion[] = [];
  for (const f of files) {
    if (existing.has(f.path)) continue;
    const title = f.path.split("/").pop()!.replace(/\.md$/i, "");
    if (title.length < 3) continue;
    const esc = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^\\[\\w])${esc}(?![\\w\\]])`, "i");
    for (const row of rows) {
      const lines = row.text.split("\n");
      const i = lines.findIndex((line) => re.test(line) && !line.trim().startsWith("```"));
      if (i >= 0) {
        out.push({
          sourcePath,
          targetPath: f.path,
          targetTitle: title,
          line: row.start_line + i,
          snippet: lines[i].trim().slice(0, 240),
          confidence: title.includes(" ") ? 0.92 : 0.78,
          reason: `unlinked exact mention of note title '${title}'`,
        });
        break;
      }
    }
  }
  return out.sort((a, b) => b.confidence - a.confidence).slice(0, 100);
}

/** Apply one auto-link suggestion by replacing the first plain-text occurrence
 * outside wikilinks/code fences. Returns false when the exact mention is not found. */
export function applyAutoLink(idx: VaultIndexer, suggestion: AutoLinkSuggestion): boolean {
  const text = readNote(idx.vaultRoot, suggestion.sourcePath);
  if (!text) return false;
  const title = suggestion.targetTitle;
  const esc = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|[^\\[\\w])(${esc})(?![\\w\\]])`, "i");
  const lines = text.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^(```|~~~)/.test(lines[i].trim())) inFence = !inFence;
    if (inFence) continue;
    if (re.test(lines[i])) {
      lines[i] = lines[i].replace(re, `$1[[${title}|$2]]`);
      writeNote(idx, suggestion.sourcePath, lines.join("\n"));
      return true;
    }
  }
  return false;
}

export interface BaseFilter {
  path?: string;
  tag?: string;
  where?: Record<string, unknown>;
  sort?: string; // property name, optional leading '-'
  limit?: number;
}

function cmpOp(value: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    const e = expected as Record<string, unknown>;
    if ("eq" in e) return value === e.eq;
    if ("ne" in e) return value !== e.ne;
    if ("contains" in e) return Array.isArray(value) ? value.includes(e.contains) : String(value ?? "").toLowerCase().includes(String(e.contains).toLowerCase());
    if ("gt" in e) return Number(value) > Number(e.gt);
    if ("lt" in e) return Number(value) < Number(e.lt);
    if ("exists" in e) return e.exists ? value !== undefined && value !== null : value === undefined || value === null;
  }
  if (Array.isArray(value)) return value.includes(expected);
  return value === expected;
}

/** Small Bases-style query engine over Markdown properties. It deliberately
 * stores no data: every row is derived from YAML frontmatter in the vault. */
export function queryProperties(db: EngramDB, filter: BaseFilter) {
  const rows: Record<string, unknown>[] = db.allFiles().map((f) => {
    let fm: Record<string, unknown> = {};
    try { fm = JSON.parse(f.frontmatter || "{}") as Record<string, unknown>; } catch {}
    return { path: f.path, title: f.title, created: f.created, modified: f.modified, ...fm } as Record<string, unknown>;
  }).filter((r) => !filter.path || String(r.path).startsWith(filter.path));
  const tagged = filter.tag
    ? rows.filter((r) => (db.db.prepare("SELECT 1 FROM tags WHERE path=? AND tag=?").get(r.path, filter.tag!.replace(/^#/, "").toLowerCase())))
    : rows;
  const filtered = tagged.filter((r) => Object.entries(filter.where ?? {}).every(([k, e]) => cmpOp(r[k], e)));
  if (filter.sort) {
    const desc = filter.sort.startsWith("-");
    const key = filter.sort.replace(/^-/, "");
    filtered.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")) * (desc ? -1 : 1));
  }
  return filtered.slice(0, filter.limit ?? 500);
}

export function createCanvas(idx: VaultIndexer, rel: string, title: string, notePaths: string[] = []) {
  const clean = rel.endsWith(".canvas") ? rel : `${rel}.canvas`;
  const abs = join(idx.vaultRoot, clean);
  if (!abs.startsWith(idx.vaultRoot)) throw new Error("path escapes vault");
  const nodes = [{ id: "title", type: "text", text: `# ${title}`, x: 0, y: 0, width: 320, height: 120 }];
  notePaths.forEach((p, i) => nodes.push({ id: `n${i}`, type: "file", file: p.endsWith(".md") ? p : `${p}.md`, x: 380, y: i * 180, width: 320, height: 140 } as never));
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, JSON.stringify({ nodes, edges: [] }, null, 2));
  idx.indexFile(abs);
  return { path: clean, nodes: nodes.length };
}

export function exportVault(idx: VaultIndexer, outFile?: string) {
  const dir = join(idx.vaultRoot, ".engram", "exports");
  mkdirSync(dir, { recursive: true });
  const file = outFile ?? join(dir, `vault-export-${new Date().toISOString().slice(0, 10)}.tar.gz`);
  const r = spawnSync("tar", ["-czf", file, "--exclude=.git", "--exclude=.engram", "--exclude=node_modules", "-C", idx.vaultRoot, "."]);
  if (r.status !== 0) throw new Error(`export failed: ${r.stderr.toString().slice(0, 200)}`);
  return { path: file, bytes: existsSync(file) ? readFileSync(file).length : 0 };
}
