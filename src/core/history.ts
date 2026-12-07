import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import type { VaultIndexer } from "./index.js";

function git(idx: VaultIndexer, args: string[]) {
  return spawnSync("git", ["-C", idx.vaultRoot, "-c", "user.name=VAULT", "-c", "user.email=vault@localhost", ...args], { encoding: "utf8" });
}

export function isGitRepo(idx: VaultIndexer): boolean {
  return existsSync(join(idx.vaultRoot, ".git")) || git(idx, ["rev-parse", "--is-inside-work-tree"]).status === 0;
}

export function initHistory(idx: VaultIndexer) {
  if (!isGitRepo(idx)) {
    const r = git(idx, ["init"]);
    if (r.status !== 0) throw new Error(r.stderr || "git init failed");
  }
  return { initialized: true };
}

/** Snapshot one vault file (or the whole vault when path is omitted). Uses
 * per-command identity, never mutates the user's git config. */
export function snapshot(idx: VaultIndexer, path?: string, message?: string) {
  initHistory(idx);
  const target = path ?? ".";
  const add = git(idx, ["add", "--", target]);
  if (add.status !== 0) throw new Error(add.stderr || "git add failed");
  const diff = git(idx, ["diff", "--cached", "--quiet"]);
  if (diff.status === 0) return { committed: false, reason: "no changes" };
  const commit = git(idx, ["commit", "-m", message ?? `vault snapshot ${new Date().toISOString()}`]);
  if (commit.status !== 0) throw new Error(commit.stderr || "git commit failed");
  const sha = git(idx, ["rev-parse", "HEAD"]).stdout.trim();
  return { committed: true, sha };
}

export function fileHistory(idx: VaultIndexer, path: string, limit = 50) {
  if (!isGitRepo(idx)) return [];
  const r = git(idx, ["log", `--max-count=${limit}`, "--format=%H%x09%ad%x09%s", "--date=iso", "--", path]);
  if (r.status !== 0) return [];
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [sha, date, ...msg] = line.split("\t");
    return { sha, date, message: msg.join("\t") };
  });
}

export function fileAtRevision(idx: VaultIndexer, path: string, sha: string): string | null {
  const r = git(idx, ["show", `${sha}:${path}`]);
  return r.status === 0 ? r.stdout : null;
}

/** Restore a file to an earlier revision and index the restored content. The
 * restore itself is committed as a new change, so undo is reversible. */
export function restoreFile(idx: VaultIndexer, path: string, sha: string) {
  const content = fileAtRevision(idx, path, sha);
  if (content === null) throw new Error(`no version of ${path} at ${sha}`);
  const abs = join(idx.vaultRoot, path);
  if (!abs.startsWith(idx.vaultRoot)) throw new Error("path escapes vault");
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  idx.indexFile(abs);
  const snap = snapshot(idx, path, `restore ${path} from ${sha.slice(0, 8)}`);
  return { path, restoredFrom: sha, snapshot: snap };
}
