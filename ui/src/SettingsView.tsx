import { useState } from "react";
import { HardDrive, FolderOpen, DatabaseBackup, Play, Square, RefreshCw, Settings2, ShieldCheck, Clock3, CheckCircle2 } from "lucide-react";
import type { BackupResult, DesktopState, EngineInfo } from "./types";
import { Badge, Button, Panel } from "./components";
import { desktop, isTauri, pickFolder } from "./desktop";
import { formatBytes } from "./utils";

export function SettingsView({
  state,
  refresh,
}: {
  state: DesktopState | null;
  refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [backupResult, setBackupResult] = useState<BackupResult | null>(null);
  const engine: EngineInfo | null = state?.engine ?? null;
  const cfg = state?.config ?? null;

  async function run<T>(label: string, fn: () => Promise<T>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function chooseVault() {
    const picked = await pickFolder("Choose VAULT memory folder", cfg?.vaultPath ?? undefined);
    if (!picked) return;
    await run("vault", async () => {
      await desktop.setVaultPath(picked);
      await desktop.startEngine(picked);
    });
  }

  async function chooseBackup() {
    const picked = await pickFolder("Choose backup folder on your external drive", cfg?.backup.folder ?? undefined);
    if (!picked) return;
    await run("backup-config", async () => {
      await desktop.setBackupConfig(true, picked, cfg?.backup.intervalHours ?? 24);
    });
  }

  return (
    <div className="settings-screen screen" data-testid="settings-screen">
      <div className="view-header glass-header">
        <div>
          <div className="eyebrow"><Settings2 size={13} /> local-first storage</div>
          <h1>Storage, sidecar, and backups</h1>
          <p>Your memory folder stays plain Markdown. Snapshots go to an external drive when it is connected.</p>
        </div>
        <Badge tone="green"><ShieldCheck size={13} /> zero cloud required</Badge>
      </div>
      {!isTauri() && <Panel className="notice-panel">Browser preview mode: native folder access, process control, and backup scheduling are enabled inside the Tauri app.</Panel>}
      {error && <div className="error-box">{error}</div>}

      <div className="settings-grid">
        <Panel className="settings-card">
          <div className="panel-heading"><HardDrive size={17} /><div><h3>Memory folder</h3><p>Canonical Markdown source of truth.</p></div></div>
          <div className="storage-path">{cfg?.vaultPath ?? "No folder selected yet"}</div>
          <div className="settings-actions">
            <Button variant="primary" onClick={chooseVault} disabled={!isTauri() || busy !== null}><FolderOpen size={15} /> Choose folder</Button>
            <Button variant="subtle" onClick={() => run("start", () => desktop.startEngine(cfg?.vaultPath ?? ""))} disabled={!isTauri() || !cfg?.vaultPath || busy !== null}><Play size={15} /> Start sidecar</Button>
            <Button variant="subtle" onClick={() => run("stop", () => desktop.stopEngine())} disabled={!isTauri() || !engine?.running || busy !== null}><Square size={15} /> Stop</Button>
          </div>
          <div className="engine-meter">
            <div><span>sidecar</span><Badge tone={engine?.ready ? "green" : engine?.running ? "amber" : "neutral"}>{engine?.ready ? "ready" : engine?.running ? "starting" : "stopped"}</Badge></div>
            <div><span>launcher</span><b>{engine?.launcher ?? "—"}</b></div>
            <div><span>loopback</span><b>{engine?.baseUrl ?? "—"}</b></div>
          </div>
          {engine?.lastError && <div className="error-box">{engine.lastError}</div>}
        </Panel>

        <Panel className="settings-card">
          <div className="panel-heading"><DatabaseBackup size={17} /><div><h3>External-drive snapshots</h3><p>Scheduled when the drive appears.</p></div></div>
          <div className="storage-path">{cfg?.backup.folder ?? "No backup folder selected"}</div>
          <div className="volume-list">
            {(state?.externalVolumes ?? []).map((v) => <button key={v} onClick={() => run("volume", () => desktop.setBackupConfig(true, `${v}/VAULT Backups`, 24))}>{v}</button>)}
            {!state?.externalVolumes?.length && <span>No external volumes detected right now.</span>}
          </div>
          <label className="toggle-row"><input type="checkbox" checked={cfg?.backup.enabled ?? false} onChange={(e) => run("toggle-backup", () => desktop.setBackupConfig(e.target.checked, cfg?.backup.folder ?? null, cfg?.backup.intervalHours ?? 24))} disabled={!isTauri()} /> enable scheduled snapshots</label>
          <label className="field-label inline">interval hours <input className="number-input" type="number" min={1} max={168} value={cfg?.backup.intervalHours ?? 24} onChange={(e) => run("interval", () => desktop.setBackupConfig(cfg?.backup.enabled ?? false, cfg?.backup.folder ?? null, Number(e.target.value) || 24))} /></label>
          <div className="settings-actions">
            <Button variant="subtle" onClick={chooseBackup} disabled={!isTauri() || busy !== null}><FolderOpen size={15} /> Choose backup folder</Button>
            <Button variant="primary" onClick={() => run("backup", async () => setBackupResult(await desktop.backupNow()))} disabled={!isTauri() || !cfg?.backup.folder || busy !== null}><DatabaseBackup size={15} /> Backup now</Button>
          </div>
          <div className="engine-meter">
            <div><span>last backup</span><b>{cfg?.backup.lastBackup ?? "never"}</b></div>
            <div><span>schedule</span><b>{cfg?.backup.enabled ? `every ${cfg.backup.intervalHours}h when connected` : "off"}</b></div>
          </div>
          {backupResult && <div className="success-box"><CheckCircle2 size={15} /> {backupResult.files} files · {formatBytes(backupResult.bytes)} copied to {backupResult.snapshotPath}</div>}
        </Panel>

        <Panel className="settings-card wide">
          <div className="panel-heading"><Clock3 size={17} /><div><h3>Sidecar logs</h3><p>Useful for engine startup diagnostics.</p></div><Button variant="subtle" size="sm" onClick={() => run("refresh", async () => {})}><RefreshCw size={14} /> Refresh</Button></div>
          <pre className="engine-log">{(engine?.logs ?? []).slice(-28).join("\n") || "No engine logs yet."}</pre>
        </Panel>
      </div>
    </div>
  );
}
