import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { BackupResult, DesktopConfig, DesktopState, EngineInfo, ImportPlan } from "./types";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function pickFolder(title: string, defaultPath?: string): Promise<string | null> {
  if (isTauri()) {
    const picked = await open({
      title,
      directory: true,
      multiple: false,
      recursive: true,
      canCreateDirectories: true,
      defaultPath,
    });
    return typeof picked === "string" ? picked : null;
  }
  const manual = window.prompt(`${title}\nEnter an absolute folder path (browser fallback):`, defaultPath ?? "");
  return manual?.trim() || null;
}

export const desktop = {
  state: () => invoke<DesktopState>("desktop_state"),
  setVaultPath: (path: string) => invoke<DesktopConfig>("set_vault_path", { path }),
  setBackupConfig: (enabled: boolean, folder: string | null, intervalHours?: number) =>
    invoke<DesktopConfig>("set_backup_config", { enabled, folder, intervalHours }),
  startEngine: (vaultPath: string) => invoke<EngineInfo>("start_engine", { vaultPath }),
  stopEngine: () => invoke<EngineInfo>("stop_engine"),
  engineStatus: () => invoke<EngineInfo>("engine_status"),
  importObsidian: (source: string, targetVault: string, dryRun: boolean) =>
    invoke<ImportPlan>("import_obsidian", { source, targetVault, dryRun }),
  backupNow: () => invoke<BackupResult>("backup_now"),
};
