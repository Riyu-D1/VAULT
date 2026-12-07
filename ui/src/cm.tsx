// CodeMirror 6 markdown editor with [[wikilink]] autocomplete.

import { useEffect, useRef } from "react";
import { EditorView, keymap, placeholder, lineNumbers } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { autocompletion, startCompletion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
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
  { tag: tags.heading, color: "var(--label)", fontWeight: "600" },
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
        "&": { height: "100%", fontSize: "14px", backgroundColor: "transparent" },
        ".cm-content": {
          fontFamily: "'SF Mono', 'Cascadia Code', Menlo, monospace",
          padding: "16px 20px",
          caretColor: "var(--accent)",
        },
        ".cm-line": { padding: "0 2px" },
        "&.cm-focused": { outline: "none" },
        ".cm-scroller": { overflow: "auto", fontFamily: "inherit" },
        ".cm-wikilink": { color: "var(--accent)", textDecoration: "underline", cursor: "pointer" },
      },
      { dark }
    );
    // click on [[wikilink]] opens the note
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
      // Cmd/Ctrl+S save, Cmd+K handled globally
      keydown: (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "s") {
          e.preventDefault();
          handlers.current.onSave();
          return true;
        }
        return false;
      },
    });
    const state = EditorState.create({
      doc: initial,
      extensions: [
        lineNumbers(),
        history(),
        markdown({ base: markdownLanguage }),
        syntaxHighlighting(quietHighlight, { fallback: true }),
        autocompletion({ override: [wikilinkCompletion(() => notesRef.current)] }),
        placeholder("Start writing… [[ links to other notes ]]"),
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

  useEffect(() => {
    startCompletion; // noop keep import
  }, []);

  return <div ref={host} className="cm-host" />;
}
