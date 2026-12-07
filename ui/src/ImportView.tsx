import { useState } from "react";
import { motion } from "motion/react";
import { CheckCircle2, FileArchive, FolderOpen, FolderSearch, Import, Play, ScanSearch, ShieldCheck } from "lucide-react";
import type { ImportPlan } from "./types";
import { Badge, Button, EmptyState, Panel } from "./components";
import { desktop, isTauri, pickFolder } from "./desktop";
import { formatBytes } from "./utils";

function demoPlan(source: string, targetVault: string): ImportPlan {
  return {
    source,
    targetVault,
    targetRoot: `Imported/${source.split("/").filter(Boolean).pop() ?? "Obsidian Vault"}`,
    importRootName: source.split("/").filter(Boolean).pop() ?? "Obsidian Vault",
    notes: 1284,
    attachments: 312,
    totalBytes: 48_200_000,
    wikilinks: 6912,
    tags: 932,
    frontmatterNotes: 1098,
    creates: 1280,
    updates: 4,
    skips: 312,
    dryRun: true,
    operations: [
      { source: "Projects/Apollo.md", target: "Imported/Second Brain/Projects/Apollo.md", kind: "note", action: "create", bytes: 4230, sha256: "a1" },
      { source: "People/Alice Chen.md", target: "Imported/Second Brain/People/Alice Chen.md", kind: "note", action: "update", bytes: 1820, sha256: "b2" },
      { source: "Assets/thermal-diagram.png", target: "Imported/Second Brain/Assets/thermal-diagram.png", kind: "attachment", action: "skip", bytes: 928000, sha256: "c3" },
      { source: "Daily/2026-04-11.md", target: "Imported/Second Brain/Daily/2026-04-11.md", kind: "note", action: "create", bytes: 1024, sha256: "d4" },
    ],
  };
}

export function ImportView({ defaultTarget, onImported }: { defaultTarget?: string | null; onImported: () => void }) {
  const [source, setSource] = useState("");
  const [target, setTarget] = useState(defaultTarget ?? "");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [busy, setBusy] = useState<"scan" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function choose(which: "source" | "target") {
    const picked = await pickFolder(which === "source" ? "Choose Obsidian vault folder" : "Choose VAULT memory folder");
    if (!picked) return;
    if (which === "source") setSource(picked); else setTarget(picked);
  }

  async function scan(real = false) {
    setError(null);
    setMessage(null);
    if (!source.trim() || !target.trim()) {
      setError("Choose both the Obsidian source vault and the VAULT target folder.");
      return;
    }
    setBusy(real ? "import" : "scan");
    try {
      const result = isTauri()
        ? await desktop.importObsidian(source.trim(), target.trim(), !real)
        : demoPlan(source.trim(), target.trim());
      setPlan(result);
      if (real) {
        setMessage(`Imported ${result.creates + result.updates} changed files; ${result.skips} unchanged files skipped.`);
        onImported();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="import-screen screen" data-testid="import-screen">
      <div className="view-header glass-header">
        <div>
          <div className="eyebrow"><Import size={13} /> obsidian migration</div>
          <h1>Import without duplication</h1>
          <p>Markdown, frontmatter, tags, [[wikilinks]], and attachments — copied deterministically with a dry-run preview.</p>
        </div>
        <Badge tone="green"><ShieldCheck size={13} /> re-runnable</Badge>
      </div>

      {!isTauri() && <Panel className="notice-panel">Browser preview mode: import actions are simulated here. In the signed desktop shell they use native folder pickers and the local filesystem.</Panel>}

      <div className="import-layout">
        <Panel className="import-form-panel">
          <div className="panel-heading"><FolderSearch size={17} /><div><h3>Source and destination</h3><p>The source is never mutated.</p></div></div>
          <label className="field-label">Obsidian vault folder</label>
          <div className="path-picker"><input value={source} onChange={(e) => setSource(e.target.value)} placeholder="/path/to/Obsidian Vault" /><Button variant="subtle" size="sm" onClick={() => choose("source")}><FolderOpen size={14} /> Pick</Button></div>
          <label className="field-label">VAULT memory folder</label>
          <div className="path-picker"><input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="/path/to/VAULT Memory" /><Button variant="subtle" size="sm" onClick={() => choose("target")}><FolderOpen size={14} /> Pick</Button></div>
          <div className="import-actions">
            <Button variant="primary" onClick={() => scan(false)} disabled={busy !== null}><ScanSearch size={15} /> {busy === "scan" ? "Scanning…" : "Dry-run preview"}</Button>
            <Button variant="default" onClick={() => scan(true)} disabled={!plan || busy !== null}><Play size={15} /> {busy === "import" ? "Importing…" : "Run import"}</Button>
          </div>
          {error && <div className="error-box">{error}</div>}
          {message && <div className="success-box"><CheckCircle2 size={15} /> {message}</div>}
          <div className="import-assurance">
            <h4>Idempotency contract</h4>
            <ul>
              <li>Deterministic target: <code>Imported/&lt;vault name&gt;/…</code></li>
              <li>SHA-256 identical files are skipped on repeat runs</li>
              <li>Changed files update in place; no “copy (2)” duplicates</li>
              <li>Hidden Obsidian internals and node_modules are ignored</li>
            </ul>
          </div>
        </Panel>

        <Panel className="import-preview-panel">
          {!plan ? (
            <EmptyState icon={<FileArchive size={30} />} title="Preview appears here" detail="Run a dry-run before copying anything. VAULT counts notes, links, tags, attachments, and exact skips." />
          ) : (
            <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
              <div className="panel-heading"><ScanSearch size={17} /><div><h3>{plan.dryRun ? "Dry-run preview" : "Import result"}</h3><p>{plan.targetRoot}</p></div></div>
              <div className="import-stat-grid">
                <div><b>{plan.notes}</b><span>notes</span></div>
                <div><b>{plan.attachments}</b><span>attachments</span></div>
                <div><b>{plan.wikilinks}</b><span>wikilinks</span></div>
                <div><b>{plan.tags}</b><span>tags</span></div>
                <div><b>{formatBytes(plan.totalBytes)}</b><span>bytes</span></div>
                <div><b>{plan.frontmatterNotes}</b><span>frontmatter</span></div>
              </div>
              <div className="import-action-summary">
                <Badge tone="green">{plan.creates} create</Badge>
                <Badge tone="amber">{plan.updates} update</Badge>
                <Badge tone="cyan">{plan.skips} skip</Badge>
              </div>
              <div className="operation-table" data-testid="operation-table">
                <div className="operation-row header"><span>action</span><span>kind</span><span>source</span><span>target</span><span>size</span></div>
                {plan.operations.slice(0, 120).map((op, i) => (
                  <div className="operation-row" key={`${op.source}-${i}`}>
                    <span><Badge tone={op.action === "create" ? "green" : op.action === "update" ? "amber" : "cyan"}>{op.action}</Badge></span>
                    <span>{op.kind}</span><span>{op.source}</span><span>{op.target}</span><span>{formatBytes(op.bytes)}</span>
                  </div>
                ))}
                {plan.operations.length > 120 && <div className="operation-more">+ {plan.operations.length - 120} more operations in the full manifest</div>}
              </div>
            </motion.div>
          )}
        </Panel>
      </div>
    </div>
  );
}
