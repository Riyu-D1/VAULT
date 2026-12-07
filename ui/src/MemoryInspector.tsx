import { useMemo, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { Brain, CheckCircle2, Database, FileText, GitBranch, HelpCircle, Layers, Search, Send, Sparkles, Type, Zap } from "lucide-react";
import type { MemoryFact, MemoryStats, RecallResult, SearchHit } from "./types";
import { Badge, Button, EmptyState, Panel } from "./components";

const channelInfo: Record<string, { label: string; detail: string; icon: ReactNode }> = {
  bm25: { label: "lexical", detail: "exact terms ranked with BM25 full-text search", icon: <Type size={13} /> },
  strict: { label: "strict lexical", detail: "all important query terms matched together", icon: <Type size={13} /> },
  vec: { label: "semantic", detail: "embedding similarity found meaning beyond exact words", icon: <Sparkles size={13} /> },
  graph: { label: "graph", detail: "entity and wikilink neighbourhood contributed evidence", icon: <GitBranch size={13} /> },
  temporal: { label: "temporal", detail: "date words or explicit time windows affected ranking", icon: <Layers size={13} /> },
  title: { label: "title", detail: "note title/path matched the query directly", icon: <FileText size={13} /> },
  facts: { label: "typed facts", detail: "structured memory facts matched subject, predicate, or object", icon: <Database size={13} /> },
};

export function MemoryInspector({
  facts,
  stats,
  recall,
  remember,
  onOpen,
}: {
  facts: MemoryFact[];
  stats: MemoryStats | null;
  recall: (question: string) => Promise<RecallResult>;
  remember: (content: string) => Promise<void>;
  onOpen: (path: string) => void;
}) {
  const [question, setQuestion] = useState("Why does Alice own the Apollo thermal work?");
  const [result, setResult] = useState<RecallResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [filter, setFilter] = useState("");

  const hits = useMemo(() => result?.hits ?? [], [result]);
  const filteredFacts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return facts.filter((f) => !q || `${f.subject} ${f.predicate} ${f.object} ${f.text}`.toLowerCase().includes(q)).slice(0, 24);
  }, [facts, filter]);

  async function run() {
    if (!question.trim()) return;
    setBusy(true);
    try {
      setResult(await recall(question.trim()));
    } finally {
      setBusy(false);
    }
  }

  async function saveMemory() {
    if (!memoryDraft.trim()) return;
    await remember(memoryDraft.trim());
    setMemoryDraft("");
  }

  return (
    <div className="inspector-screen screen" data-testid="inspector-screen">
      <div className="view-header glass-header">
        <div>
          <div className="eyebrow"><Brain size={13} /> explainable memory</div>
          <h1>Memory inspector</h1>
          <p>Ask why something was recalled, inspect channel votes, and audit the evidence.</p>
        </div>
        <div className="stats-orbit">
          <div><b>{stats?.activeFacts ?? 0}</b><span>active facts</span></div>
          <div><b>{stats?.entities ?? 0}</b><span>entities</span></div>
          <div><b>{stats?.observations ?? 0}</b><span>observations</span></div>
        </div>
      </div>

      <div className="inspector-grid">
        <Panel className="recall-panel">
          <div className="panel-heading"><HelpCircle size={16} /><div><h3>Recall interrogation</h3><p>Hybrid retrieval with receipts.</p></div></div>
          <div className="question-box">
            <textarea value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Recall question" />
            <Button variant="primary" onClick={run} disabled={busy}><Send size={15} /> {busy ? "Recalling…" : "Recall"}</Button>
          </div>
          {result ? (
            <motion.div className="recall-output" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
              <div className="recall-meta"><Badge tone="cyan">{result.tokens ?? result.tokensUsed ?? 0} tokens</Badge><Badge>{result.n ?? hits.length} cited hits</Badge></div>
              <pre>{result.context}</pre>
            </motion.div>
          ) : (
            <div className="recall-placeholder">Run recall to see the exact context block an agent receives.</div>
          )}
          <div className="channel-legend">
            {Object.entries(channelInfo).map(([id, c]) => <span key={id} title={c.detail}>{c.icon}{c.label}</span>)}
          </div>
        </Panel>

        <Panel className="why-panel">
          <div className="panel-heading"><Zap size={16} /><div><h3>Why recalled?</h3><p>Every hit carries its channel votes and provenance.</p></div></div>
          <div className="why-list">
            {hits.map((h, i) => <WhyCard key={`${h.path}-${i}`} hit={h} index={i} onOpen={onOpen} />)}
            {!hits.length && <EmptyState icon={<Search size={26} />} title="No recall hits yet" detail="The explanation cards appear after running a recall query." />}
          </div>
        </Panel>

        <Panel className="facts-panel">
          <div className="panel-heading"><Database size={16} /><div><h3>Fact ledger</h3><p>Typed memory derived from Markdown evidence.</p></div></div>
          <div className="fact-filter"><Search size={14} /><input placeholder="Filter facts…" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
          <div className="fact-list">
            {filteredFacts.map((f) => (
              <button key={f.id} className={`fact-row ${f.status}`} onClick={() => onOpen(f.path)}>
                <div className="fact-row-top"><b>{f.subject || "Unknown"}</b><Badge tone={f.status === "active" ? "green" : "amber"}>{f.status}</Badge></div>
                <p><span>{f.predicate.replace(/_/g, " ")}</span> {f.object}</p>
                <small>{f.date} · {f.path} · {Math.round(f.confidence * 100)}% confidence</small>
              </button>
            ))}
          </div>
          <div className="remember-box">
            <h4>Remember something</h4>
            <textarea placeholder="A durable fact your agents should remember…" value={memoryDraft} onChange={(e) => setMemoryDraft(e.target.value)} />
            <Button variant="primary" size="sm" onClick={saveMemory} disabled={!memoryDraft.trim()}><CheckCircle2 size={14} /> Write to daily memory</Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}

function WhyCard({ hit, index, onOpen }: { hit: SearchHit; index: number; onOpen: (path: string) => void }) {
  return (
    <motion.article className="why-card" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: index * 0.05 }}>
      <div className="why-card-top">
        <div><b>{hit.path}</b><span>{hit.heading || "note"} · lines {hit.lines?.join("–")}</span></div>
        <Badge tone={hit.confidence === "strong" ? "green" : hit.confidence === "weak" ? "amber" : "cyan"}>{hit.confidence ?? "ranked"}</Badge>
      </div>
      <p>{hit.snippet}</p>
      <div className="channel-votes">
        {hit.channels.map((c) => {
          const info = channelInfo[c] ?? { label: c, detail: "retrieval channel", icon: <Zap size={13} /> };
          return <span key={c} title={info.detail}>{info.icon}{info.label}</span>;
        })}
      </div>
      <div className="why-actions"><Button variant="subtle" size="sm" onClick={() => onOpen(hit.path)}>Open evidence</Button><small>score {hit.score.toFixed(3)}</small></div>
    </motion.article>
  );
}
