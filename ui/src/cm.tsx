// CodeMirror 6 live-preview markdown editor with [[wikilink]] autocomplete.

import { useEffect, useRef } from "react";
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  placeholder,
  type DecorationSet,
} from "@codemirror/view";
import { EditorState, StateField, type EditorState as CMState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { autocompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

interface EditorProps {
  initial: string;
  notes: string[];
  dark: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onOpenNote: (path: string) => void;
}

const quietHighlight = HighlightStyle.define([
  { tag: tags.heading, color: "var(--label)", fontWeight: "650" },
  { tag: tags.link, color: "var(--accent-label)" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "650" },
  { tag: tags.monospace, color: "var(--secondary-label)" },
  { tag: tags.quote, color: "var(--secondary-label)" },
  { tag: tags.processingInstruction, color: "var(--tertiary-label)" },
  { tag: tags.meta, color: "var(--tertiary-label)" },
]);

function wikilinkCompletion(getNotes: () => string[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 100), ctx.pos);
    const m = before.match(/\[\[([^\]|#]*)$/);
    if (!m) return null;
    const typed = m[1];
    const from = ctx.pos - typed.length;
    const options = getNotes()
      .map((p) => p.replace(/\.md$/i, ""))
      .map((p) => ({ label: p, type: "text" }));
    return { from, options, validFor: /^[^\]|#]*$/ };
  };
}

function parseSimpleFrontmatter(text: string) {
  const rows: [string, string][] = [];
  for (const line of text.split("\n").slice(1)) {
    if (line.trim() === "---") break;
    const match = line.match(/^([A-Za-z0-9_ -]+):\s*(.*)$/);
    if (match) rows.push([match[1].trim(), match[2].trim().replace(/^\[|\]$/g, "")]);
  }
  return rows;
}

class FrontmatterWidget extends WidgetType {
  constructor(readonly source: string) { super(); }
  override eq(other: FrontmatterWidget) { return other.source === this.source; }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-frontmatter-widget";
    box.contentEditable = "false";
    const rows = parseSimpleFrontmatter(this.source).slice(0, 8);
    for (const [key, value] of rows) {
      const row = document.createElement("div");
      row.className = "cm-frontmatter-row";
      const k = document.createElement("span");
      k.textContent = key;
      const v = document.createElement("span");
      v.textContent = value || "—";
      row.append(k, v);
      box.append(row);
    }
    if (!rows.length) box.textContent = "Properties";
    return box;
  }
  override ignoreEvent() { return true; }
}

function frontmatterRange(state: CMState) {
  const doc = state.doc;
  if (doc.lines < 2 || doc.line(1).text.trim() !== "---") return null;
  for (let n = 2; n <= Math.min(doc.lines, 80); n++) {
    const line = doc.line(n);
    if (line.text.trim() === "---") return { from: 0, to: line.to, text: doc.sliceString(0, line.to) };
  }
  return null;
}

function selectionTouches(state: CMState, from: number, to: number) {
  return state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

function liveDecorations(state: CMState): DecorationSet {
  const decorations: { from: number; to: number; decoration: Decoration; line?: boolean }[] = [];
  const fm = frontmatterRange(state);
  if (fm && !selectionTouches(state, fm.from, fm.to)) {
    decorations.push({ from: fm.from, to: fm.to, decoration: Decoration.replace({ widget: new FrontmatterWidget(fm.text), block: true }) });
  }

  for (let lineNo = 1; lineNo <= state.doc.lines; lineNo++) {
    const line = state.doc.line(lineNo);
    if (fm && line.from <= fm.to) continue;
    const active = selectionTouches(state, line.from, line.to);
    const text = line.text;

    const heading = text.match(/^(#{1,6})\s+/);
    if (heading) {
      const level = heading[1].length;
      decorations.push({ from: line.from, to: line.to, decoration: Decoration.line({ class: `cm-live-h${Math.min(level, 3)}` }), line: true });
      if (!active) decorations.push({ from: line.from, to: line.from + heading[0].length, decoration: Decoration.replace({}) });
    }

    if (/^\s*[-*+]\s+/.test(text)) {
      const marker = text.match(/^\s*[-*+]\s+/)![0];
      decorations.push({ from: line.from, to: line.to, decoration: Decoration.line({ class: "cm-live-list-line" }), line: true });
      if (!active) decorations.push({ from: line.from, to: line.from + marker.length, decoration: Decoration.replace({}) });
    }

    if (/^>\s?/.test(text)) {
      decorations.push({ from: line.from, to: line.to, decoration: Decoration.line({ class: "cm-live-quote-line" }), line: true });
      if (!active) decorations.push({ from: line.from, to: line.from + (text.startsWith("> ") ? 2 : 1), decoration: Decoration.replace({}) });
    }

    if (!active) {
      for (const match of text.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g)) {
        const start = line.from + (match.index ?? 0);
        const end = start + match[0].length;
        const bodyStart = start + 2;
        const pipe = match[0].indexOf("|");
        const target = match[1].trim();
        const visibleStart = match[2]
          ? start + pipe + 1
          : bodyStart + target.lastIndexOf("/") + 1;
        const visibleEnd = end - 2;
        decorations.push({ from: start, to: Math.max(bodyStart, visibleStart), decoration: Decoration.replace({}) });
        decorations.push({ from: Math.max(bodyStart, visibleStart), to: visibleEnd, decoration: Decoration.mark({ class: "cm-live-wikilink", attributes: { "data-target": target } }) });
        decorations.push({ from: visibleEnd, to: end, decoration: Decoration.replace({}) });
      }
      for (const match of text.matchAll(/(\*\*|__)(.+?)\1/g)) {
        const start = line.from + (match.index ?? 0);
        const end = start + match[0].length;
        decorations.push({ from: start, to: start + 2, decoration: Decoration.replace({}) });
        decorations.push({ from: end - 2, to: end, decoration: Decoration.replace({}) });
        decorations.push({ from: start + 2, to: end - 2, decoration: Decoration.mark({ class: "cm-live-strong" }) });
      }
      for (const match of text.matchAll(/`([^`]+)`/g)) {
        const start = line.from + (match.index ?? 0);
        const end = start + match[0].length;
        decorations.push({ from: start, to: start + 1, decoration: Decoration.replace({}) });
        decorations.push({ from: end - 1, to: end, decoration: Decoration.replace({}) });
        decorations.push({ from: start + 1, to: end - 1, decoration: Decoration.mark({ class: "cm-live-code" }) });
      }
    }
  }
  return Decoration.set(decorations.map((d) => d.line ? d.decoration.range(d.from, d.from) : d.decoration.range(d.from, d.to)), true);
}

const livePreview = StateField.define<DecorationSet>({
  create: (state) => liveDecorations(state),
  update: (value, tr) => (tr.docChanged || tr.selection ? liveDecorations(tr.state) : value),
  provide: (field) => EditorView.decorations.from(field),
});

export function Editor({ initial, notes, dark, onChange, onSave, onOpenNote }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const handlers = useRef({ onChange, onSave, onOpenNote });
  handlers.current = { onChange, onSave, onOpenNote };

  useEffect(() => {
    if (!host.current) return;
    const theme = EditorView.theme(
      {
        "&": { height: "100%", fontSize: "15px", backgroundColor: "transparent" },
        ".cm-content": {
          fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif",
          padding: "28px 34px 120px",
          caretColor: "var(--accent)",
        },
        ".cm-line": { padding: "0 2px" },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": { overflow: "auto", fontFamily: "inherit" },
      },
      { dark }
    );
    const clickHandler = EditorView.domEventHandlers({
      mousedown: (e, view) => {
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos == null) return;
        const line = view.state.doc.lineAt(pos);
        const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
        let m;
        while ((m = re.exec(line.text))) {
          const s = line.from + m.index;
          const e2 = s + m[0].length;
          if (pos >= s && pos <= e2) {
            e.preventDefault();
            handlers.current.onOpenNote(m[1].trim() + ".md");
            return;
          }
        }
      },
      keydown: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "s") {
          e.preventDefault();
          handlers.current.onSave();
          return true;
        }
        return false;
      },
    });
    const initialFrontmatter = initial.match(/^---\n[\s\S]*?\n---\n?/);
    const state = EditorState.create({
      doc: initial,
      selection: { anchor: initialFrontmatter?.[0].length ?? 0 },
      extensions: [
        history(),
        markdown({ base: markdownLanguage }),
        syntaxHighlighting(quietHighlight, { fallback: true }),
        livePreview,
        autocompletion({ override: [wikilinkCompletion(() => notesRef.current)] }),
        placeholder("Start writing…"),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) handlers.current.onChange(u.state.doc.toString());
        }),
        clickHandler,
        EditorView.lineWrapping,
        theme,
      ],
    });
    const view = new EditorView({ state, parent: host.current });
    viewRef.current = view;
    return () => view.destroy();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view && view.state.doc.toString() !== initial) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: initial } });
    }
  }, [initial]);

  return (
    <div
      ref={host}
      className="cm-host live-editor-host"
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>(".cm-live-wikilink[data-target]");
        if (!link) return;
        e.preventDefault();
        handlers.current.onOpenNote(`${link.dataset.target}.md`);
      }}
    />
  );
}
