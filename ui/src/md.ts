// markdown-it configured for Obsidian-flavored rendering:
// [[wikilinks]], ![[embeds]], #tags, callouts, ==highlights==, ^blockids

import MarkdownIt from "markdown-it";
import type StateInline from "markdown-it/lib/rules_inline/state_inline.mjs";

function wikilinks(md: MarkdownIt) {
  md.inline.ruler.push("wikilink", (state: StateInline, silent: boolean) => {
    const start = state.pos;
    if (state.src.startsWith("![[", start) || state.src.startsWith("[[", start)) {
      const embed = state.src.startsWith("![[", start);
      const off = embed ? 3 : 2;
      const end = state.src.indexOf("]]", start + off);
      if (end === -1) return false;
      const inner = state.src.slice(start + off, end);
      const [targetFull, alias] = inner.split("|");
      const [target, ref] = targetFull.split("#");
      if (!silent) {
        const token = state.push(embed ? "wiki_embed" : "wikilink", "", 0);
        token.content = target.trim();
        token.info = ref?.trim() ?? "";
        token.meta = { alias: alias?.trim() };
      }
      state.pos = end + 2;
      return true;
    }
    return false;
  });
  md.renderer.rules.wikilink = (tokens, idx) => {
    const t = tokens[idx];
    const label = t.meta?.alias || t.info || t.content;
    return `<a class="wikilink" href="#" data-note="${encodeURIComponent(t.content)}">${escapeHtml(label)}</a>`;
  };
  md.renderer.rules.wiki_embed = (tokens, idx) => {
    const t = tokens[idx];
    return `<span class="wiki-embed" data-note="${encodeURIComponent(t.content)}">[[${escapeHtml(t.content)}]]</span>`;
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function obsidianExtras(md: MarkdownIt) {
  // callouts: > [!note] Title
  const origBQ = md.renderer.rules.blockquote_open;
  md.renderer.rules.blockquote_open = (tokens, idx, opts, env, self) => {
    const next = tokens.slice(idx + 1).find((t) => t.type === "inline");
    if (next?.content.startsWith("[!")) {
      const m = next.content.match(/^\[!(\w+)\]([+-]?)\s?(.*)/);
      if (m) {
        next.content = next.content.slice(m[0].length);
        return `<blockquote class="callout callout-${m[1].toLowerCase()}"><div class="callout-title">${escapeHtml(m[3] || m[1])}</div>`;
      }
    }
    return origBQ ? origBQ(tokens, idx, opts, env, self) : "<blockquote>";
  };
  // ==highlight==
  md.inline.ruler.push("mark", (state, silent) => {
    if (state.src.startsWith("==", state.pos)) {
      const end = state.src.indexOf("==", state.pos + 2);
      if (end === -1) return false;
      if (!silent) {
        const token = state.push("mark_open", "mark", 1);
        token.markup = "==";
        const t2 = state.push("text", "", 0);
        t2.content = state.src.slice(state.pos + 2, end);
        const t3 = state.push("mark_close", "mark", -1);
        t3.markup = "==";
      }
      state.pos = end + 2;
      return true;
    }
    return false;
  });
}

export function createRenderer(): MarkdownIt {
  const md = new MarkdownIt({ html: true, linkify: true, breaks: false });
  wikilinks(md);
  obsidianExtras(md);
  return md;
}

/** Strip frontmatter from raw markdown for preview (rendered separately). */
export function stripFrontmatter(src: string): string {
  return src.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

/** Parse frontmatter loosely for the properties panel. */
export function parseFrontmatter(src: string): Record<string, unknown> | null {
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return null;
  const out: Record<string, unknown> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) {
      const v = kv[2].trim();
      out[kv[1]] = v.startsWith("[") ? v.replace(/[[\]]/g, "").split(",").map((s) => s.trim()).filter(Boolean) : v.replace(/^["']|["']$/g, "");
    }
  }
  return out;
}
