import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { EngramDB, loadConfig, engramDirFor, DEFAULT_CONFIG, type VaultConfig } from "./db.js";
import { parseNote, type ParsedNote } from "./parse.js";
import { embed } from "./embed.js";

export interface IndexStats {
  scanned: number;
  indexed: number;
  skipped: number;
  chunks: number;
  embedded: number;
  ms: number;
}

export class VaultIndexer {
  db: EngramDB;
  cfg: VaultConfig;
  private watcher: FSWatcher | null = null;
  private embedQueue: number[] = [];
  private embedding = false;
  onProgress: ((s: { phase: string; done: number; total: number }) => void) | null = null;

  constructor(public vaultRoot: string) {
    this.db = new EngramDB(engramDirFor(vaultRoot));
    this.cfg = loadConfig(vaultRoot);
  }

  private ignore(name: string): boolean {
    return name.startsWith(".") || this.cfg.ignoreDirs.includes(name) || name === "node_modules";
  }

  *walk(dir: string): Generator<string> {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || this.cfg.ignoreDirs.includes(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) yield* this.walk(full);
      else if (e.isFile() && /\.md$/i.test(e.name)) yield full;
    }
  }

  hash(content: string): string {
    return createHash("sha1").update(content).digest("hex");
  }

  /** Index a single file. Returns true if it was (re)parsed. */
  indexFile(absPath: string, content?: string): boolean {
    const rel = relative(this.vaultRoot, absPath).split("\\").join("/");
    let stat;
    try {
      stat = statSync(absPath);
    } catch {
      return false;
    }
    const raw = content ?? readFileSync(absPath, "utf8");
    const hash = this.hash(raw);
    const existing = this.db.getFile(rel);
    if (existing && existing.hash === hash && existing.mtime === stat.mtimeMs) return false;

    const note = parseNote(rel, raw);
    const db = this.db.db;
    const tx = db.transaction(() => {
      // wipe old rows
      const hasVec = this.db.hasVecTable();
      const oldChunks = db.prepare("SELECT id FROM chunks WHERE path=?").all(rel) as {
        id: number;
      }[];
      if (hasVec)
        for (const c of oldChunks)
          db.prepare("DELETE FROM chunks_vec WHERE chunk_id=?").run(c.id);
      db.prepare("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path=?)").run(rel);
      this.db.clearFileData(rel);
      db.prepare(
        `INSERT INTO files(path,mtime,size,hash,title,frontmatter,created,modified,embedded)
         VALUES(?,?,?,?,?,?,?,?,0)`
      ).run(
        rel,
        stat.mtimeMs,
        stat.size,
        hash,
        note.title,
        JSON.stringify(note.frontmatter),
        note.dates[0] ?? null,
        note.dates[note.dates.length - 1] ?? null
      );
      const insChunk = db.prepare(
        `INSERT INTO chunks(path,heading_path,seq,text,start_line,end_line,tokens,dates)
         VALUES(?,?,?,?,?,?,?,?)`
      );
      const insFts = db.prepare(
        "INSERT INTO chunks_fts(rowid,text,heading_path,path) VALUES(?,?,?,?)"
      );
      const insEnt = db.prepare("INSERT OR IGNORE INTO entities(name,canonical) VALUES(?,?)");
      const insCE = db.prepare(
        "INSERT OR IGNORE INTO chunk_entities(chunk_id,entity) VALUES(?,?)"
      );
      const insFact = db.prepare("INSERT INTO facts(chunk_id,text,date) VALUES(?,?,?)");
      const insLink = db.prepare(
        "INSERT OR REPLACE INTO links(src_path,dst_target,dst_path,kind,line) VALUES(?,?,?,?,?)"
      );
      const insTag = db.prepare("INSERT OR IGNORE INTO tags(path,tag) VALUES(?,?)");
      const datesJoined = note.dates.join(",");
      const entitySet = new Set(note.entities.map((e) => e.toLowerCase()));
      note.chunks.forEach((ch, i) => {
        const info = insChunk.run(
          rel,
          ch.headingPath,
          i,
          ch.text,
          ch.startLine,
          ch.endLine,
          ch.tokens,
          datesJoined
        );
        const cid = Number(info.lastInsertRowid);
        insFts.run(cid, ch.text, ch.headingPath, rel);
        for (const e of entitySet) {
          if (ch.text.toLowerCase().includes(e)) {
            insEnt.run(e, e);
            insCE.run(cid, e);
          }
        }
        for (const f of note.facts) {
          if (ch.text.includes(f.text.slice(0, 60))) insFact.run(cid, f.text, f.date);
        }
      });
      // resolve link targets: exact path, "<target>.md", or basename suffix match
      const esc = (s: string) => s.replace(/[%_\\]/g, (c) => "\\" + c);
      const resolve = db.prepare(
        `SELECT path FROM files
         WHERE path=? OR path=? OR path LIKE '%/' || ? ESCAPE '\\'
         ORDER BY length(path) LIMIT 1`
      );
      for (const l of note.links) {
        const t = l.target;
        const dst = (
          resolve.get(t, `${t}.md`, `${esc(t)}.md`) as { path: string } | undefined
        )?.path;
        insLink.run(
          rel,
          t,
          dst ?? null,
          l.embed ? "embed" : l.block ? "block" : l.heading ? "heading" : "wiki",
          l.line
        );
      }
      for (const t of note.tags) insTag.run(rel, t);
    });
    tx();
    return true;
  }

  removeFile(relPath: string) {
    const db = this.db.db;
    const tx = db.transaction(() => {
      const hasVec = this.db.hasVecTable();
      const oldChunks = db.prepare("SELECT id FROM chunks WHERE path=?").all(relPath) as {
        id: number;
      }[];
      if (hasVec)
        for (const c of oldChunks)
          db.prepare("DELETE FROM chunks_vec WHERE chunk_id=?").run(c.id);
      db.prepare("DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path=?)").run(relPath);
      this.db.clearFileData(relPath);
    });
    tx();
  }

  /** Full incremental scan. */
  async scan(opts: { embed?: boolean } = {}): Promise<IndexStats> {
    const t0 = Date.now();
    let scanned = 0, indexed = 0, skipped = 0, chunks = 0;
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const p of this.walk(this.vaultRoot)) paths.push(p);
    for (const abs of paths) {
      const rel = relative(this.vaultRoot, abs).split("\\").join("/");
      seen.add(rel);
      scanned++;
      if (this.indexFile(abs)) indexed++;
      else skipped++;
      if (this.onProgress && scanned % 500 === 0)
        this.onProgress({ phase: "scan", done: scanned, total: paths.length });
    }
    // deleted files
    for (const f of this.db.allFiles()) {
      if (!seen.has(f.path)) this.removeFile(f.path);
    }
    this.resolveLinks();
    chunks = (this.db.db.prepare("SELECT count(*) c FROM chunks").get() as { c: number }).c;
    let embedded = 0;
    if (opts.embed !== false) embedded = await this.embedPending();
    return { scanned, indexed, skipped, chunks, embedded, ms: Date.now() - t0 };
  }

  /** Fill dst_path for links whose target file now exists. */
  resolveLinks() {
    const db = this.db.db;
    const unresolved = db
      .prepare("SELECT DISTINCT dst_target FROM links WHERE dst_path IS NULL")
      .all() as { dst_target: string }[];
    const esc = (s: string) => s.replace(/[%_\\]/g, (c) => "\\" + c);
    const find = db.prepare(
      `SELECT path FROM files
       WHERE path=? OR path=? OR path LIKE '%/' || ? ESCAPE '\\'
       ORDER BY length(path) LIMIT 1`
    );
    const upd = db.prepare("UPDATE links SET dst_path=? WHERE dst_target=? AND dst_path IS NULL");
    for (const { dst_target: t } of unresolved) {
      const hit = (find.get(t, `${t}.md`, `${esc(t)}.md`) as { path: string } | undefined)?.path;
      if (hit) upd.run(hit, t);
    }
  }

  /** Embed up to `limit` chunks that lack vectors. Returns count embedded. */
  async embedPending(limit = Infinity): Promise<number> {
    let done = 0;
    while (done < limit) {
      const batch = this.db.chunksNeedingEmbeddings(Math.min(64, limit - done));
      if (!batch.length) break;
      const vecs = await embed(batch.map((b) => b.text));
      if (!vecs) break; // model unavailable — stay BM25-only
      const tx = this.db.db.transaction(() => {
        for (let i = 0; i < batch.length; i++) this.db.insertEmbedding(batch[i].id, vecs[i]);
      });
      tx();
      done += batch.length;
      if (this.onProgress)
        this.onProgress({ phase: "embed", done, total: done + batch.length });
    }
    // mark files fully embedded
    if (this.db.hasVecTable()) {
      this.db.db.exec(`UPDATE files SET embedded=1 WHERE NOT EXISTS (
        SELECT 1 FROM chunks c WHERE c.path=files.path AND
        NOT EXISTS (SELECT 1 FROM chunks_vec v WHERE v.chunk_id=c.id))`);
    }
    return done;
  }

  queueEmbed() {
    if (this.embedding) return;
    this.embedding = true;
    void (async () => {
      try {
        await this.embedPending();
      } finally {
        this.embedding = false;
      }
    })();
  }

  startWatcher() {
    if (this.watcher) return;
    this.watcher = watch(this.vaultRoot, {
      ignored: (p) => {
        const b = basename(p);
        return b.startsWith(".") || this.cfg.ignoreDirs.includes(b) || b === "node_modules";
      },
      ignoreInitial: true,
      persistent: true,
    });
    let timer: NodeJS.Timeout | null = null;
    const pending = new Map<string, "add" | "change" | "unlink">();
    const flush = () => {
      const ops = [...pending.entries()];
      pending.clear();
      for (const [p, op] of ops) {
        if (!/\.md$/i.test(p)) continue;
        const rel = relative(this.vaultRoot, p).split("\\").join("/");
        try {
          if (op === "unlink") this.removeFile(rel);
          else this.indexFile(p);
        } catch (e) {
          if (process.env.ENGRAM_DEBUG) console.error("[watch]", e);
        }
      }
      this.queueEmbed();
    };
    this.watcher.on("all", (ev, p) => {
      pending.set(p, ev as "add" | "change" | "unlink");
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 300);
    });
  }

  stop() {
    void this.watcher?.close();
    this.watcher = null;
    this.db.close();
  }
}

export function initVault(vaultRoot: string): void {
  const dir = engramDirFor(vaultRoot);
  mkdirSync(dir, { recursive: true });
  const cfgPath = join(dir, "config.json");
  if (!existsSync(cfgPath)) {
    writeFileSync(cfgPath, JSON.stringify(DEFAULT_CONFIG, null, 2));
  }
  mkdirSync(join(dir, "templates"), { recursive: true });
  // keep the index out of git
  const gi = join(vaultRoot, ".gitignore");
  const line = ".engram/index.db*\n";
  if (existsSync(gi)) {
    const cur = readFileSync(gi, "utf8");
    if (!cur.includes(".engram/index.db")) writeFileSync(gi, cur.replace(/\n?$/, "\n") + line);
  } else {
    writeFileSync(gi, line);
  }
}
