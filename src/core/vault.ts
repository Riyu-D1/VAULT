import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname, relative, normalize } from "node:path";
import type { VaultIndexer } from "./index.js";
import type { VaultConfig } from "./db.js";

/** Resolve a vault-relative path safely (no traversal). */
export function safeJoin(vaultRoot: string, rel: string): string | null {
  const p = normalize(join(vaultRoot, rel));
  const root = normalize(vaultRoot);
  if (p !== root && !p.startsWith(root + "/")) return null;
  return p;
}

export function notePath(vaultRoot: string, rel: string): string | null {
  let clean = rel.replace(/^\/+/, "");
  // Notes may be addressed without an extension for convenience, but real
  // Obsidian resources (.canvas, .base, attachments) must round-trip byte-for-
  // byte under their original filenames rather than gaining a bogus .md suffix.
  if (!/\.[A-Za-z0-9][A-Za-z0-9_-]*$/.test(clean)) clean = clean.replace(/\.md$/i, "") + ".md";
  return safeJoin(vaultRoot, clean);
}

export function readNote(vaultRoot: string, rel: string): string | null {
  const p = notePath(vaultRoot, rel);
  if (!p || !existsSync(p)) return null;
  return readFileSync(p, "utf8");
}

export function writeNote(
  idx: VaultIndexer,
  rel: string,
  content: string
): { path: string } | { error: string } {
  const p = notePath(idx.vaultRoot, rel);
  if (!p) return { error: "path escapes vault" };
  mkdirSync(dirname(p), { recursive: true });
  const had = existsSync(p);
  const isMarkdown = /\.md$/i.test(p);
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n?/);
  const body = !isMarkdown || fmMatch ? content : `---\ncreated: ${today()}\n---\n\n${content}`;
  writeFileSync(p, body);
  idx.indexFile(p);
  idx.queueEmbed();
  return { path: relative(idx.vaultRoot, p).split("\\").join("/") };
}

export function appendNote(
  idx: VaultIndexer,
  rel: string,
  content: string,
  heading?: string
): { path: string } | { error: string } {
  const p = notePath(idx.vaultRoot, rel);
  if (!p) return { error: "path escapes vault" };
  const existing = existsSync(p) ? readFileSync(p, "utf8") : "";
  let next: string;
  if (heading && existing) {
    // insert at end of the named section (before next heading of <= level)
    const lines = existing.split("\n");
    const target = heading.toLowerCase();
    let start = -1;
    let level = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (m && m[2].trim().toLowerCase() === target) {
        start = i;
        level = m[1].length;
        break;
      }
    }
    if (start === -1) {
      next = existing.replace(/\n*$/, "\n") + `\n## ${heading}\n\n${content}\n`;
    } else {
      let end = lines.length;
      for (let i = start + 1; i < lines.length; i++) {
        const m = lines[i].match(/^(#{1,6})\s/);
        if (m && m[1].length <= level) {
          end = i;
          break;
        }
      }
      lines.splice(end, 0, "", content.trim());
      next = lines.join("\n");
    }
  } else {
    next = existing.replace(/\n*$/, "\n\n") + content.trim() + "\n";
  }
  writeFileSync(p, next);
  idx.indexFile(p);
  idx.queueEmbed();
  return { path: relative(idx.vaultRoot, p).split("\\").join("/") };
}

const today = () => new Date().toISOString().slice(0, 10);

export function dailyNote(
  idx: VaultIndexer,
  cfg: VaultConfig,
  date?: string
): { path: string; created: boolean } {
  const d = date || today();
  const rel = `${cfg.dailyFolder}/${d}.md`;
  const abs = join(idx.vaultRoot, rel);
  if (existsSync(abs)) return { path: rel, created: false };
  mkdirSync(dirname(abs), { recursive: true });
  const tpl = loadTemplate(idx.vaultRoot, cfg, "daily");
  const content = tpl
    ? renderTemplate(tpl, { date: d, title: d })
    : `---\ndate: ${d}\ntags: [daily]\n---\n\n# ${d}\n\n`;
  writeFileSync(abs, content);
  idx.indexFile(abs);
  return { path: rel, created: true };
}

export function listTemplates(vaultRoot: string, cfg: VaultConfig): string[] {
  const dir = join(vaultRoot, cfg.templatesFolder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.replace(/\.md$/, ""));
}

function loadTemplate(vaultRoot: string, cfg: VaultConfig, name: string): string | null {
  const p = join(vaultRoot, cfg.templatesFolder, `${name}.md`);
  if (existsSync(p)) return readFileSync(p, "utf8");
  const legacy = join(vaultRoot, ".engram/templates", `${name}.md`);
  return existsSync(legacy) ? readFileSync(legacy, "utf8") : null;
}

function formatDatePattern(pattern: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return pattern
    .replace(/YYYY/g, String(now.getFullYear()))
    .replace(/MM/g, pad(now.getMonth() + 1))
    .replace(/DD/g, pad(now.getDate()))
    .replace(/HH/g, pad(now.getHours()))
    .replace(/mm/g, pad(now.getMinutes()));
}

/** Obsidian-compatible core template substitution: {{title}}, {{date}},
 * {{time}}, and formatted forms such as {{date:YYYY-MM-DD}}. Unknown variables
 * are preserved rather than silently deleted. */
export function renderTemplate(
  tpl: string,
  vars: Record<string, string>
): string {
  const now = new Date();
  return tpl.replace(/\{\{(\w+)(?::([^{}]+))?\}\}/g, (_, k, fmt) => {
    if (fmt && (k === "date" || k === "time")) return formatDatePattern(fmt, now);
    if (k === "date" && !vars.date) return formatDatePattern("YYYY-MM-DD", now);
    if (k === "time" && !vars.time) return formatDatePattern("HH:mm", now);
    return vars[k] ?? `{{${k}${fmt ? `:${fmt}` : ""}}}`;
  });
}

export function newFromTemplate(
  idx: VaultIndexer,
  cfg: VaultConfig,
  rel: string,
  templateName: string
): { path: string } | { error: string } {
  const tpl = loadTemplate(idx.vaultRoot, cfg, templateName);
  if (!tpl) return { error: `template '${templateName}' not found` };
  const title = rel.replace(/\.md$/i, "").split("/").pop()!;
  return writeNote(idx, rel, renderTemplate(tpl, { title, date: today() }));
}

export function listNotes(idx: VaultIndexer, prefix = ""): string[] {
  return idx.db
    .allFiles()
    .map((f) => f.path)
    .filter((p) => p.startsWith(prefix));
}

export function vaultTree(idx: VaultIndexer): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const f of idx.db.allFiles()) {
    const parts = f.path.split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      node = (node[parts[i]] ??= {}) as Record<string, unknown>;
    }
    node[parts[parts.length - 1]] = f.path;
  }
  return root;
}
