import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { EngramDB, loadConfig, engramDirFor, DEFAULT_CONFIG, type VaultConfig } from "./db.js";
import { parseNote, type ParsedNote } from "./parse.js";
import { embed, embedQuery, embeddingSignature } from "./embed.js";

export interface IndexStats {
  scanned: number;
  indexed: number;
  skipped: number;
  chunks: number;
  embedded: number;
  ms: number;
}

function assetKind(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["png","jpg","jpeg","gif","webp","svg","excalidraw"].includes(ext)) return "image";
  if (["pdf"].includes(ext)) return "pdf";
  if (["mp3","wav","m4a","ogg"].includes(ext)) return "audio";
  if (["mp4","mov","webm"].includes(ext)) return "video";
  if (["canvas"].includes(ext)) return "canvas";
  if (["base"].includes(ext)) return "base";
  return "attachment";
}

function mimeFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", canvas: "application/json", base: "text/plain" }[ext] ?? "application/octet-stream";
}

export function canvasToMarkdown(raw: string): string {
  try {
    const c = JSON.parse(raw) as { nodes?: { type?: string; text?: string; file?: string; label?: string }[]; edges?: unknown[] };
    const lines = ["# Canvas", ""];
    for (const n of c.nodes ?? []) {
      if (n.text) lines.push(n.text, "");
      if (n.file) lines.push(`[[${String(n.file).replace(/\.md$/i, "")}]]`, "");
      if (n.label) lines.push(`**${n.label}**`, "");
    }
    if (c.edges?.length) lines.push(`_connections: ${c.edges.length}_`);
    return lines.join("\n");
  } catch {
    return raw;
  }
}

export function memoryBankFromPath(path: string): string {
  const m = path.match(/^memory\/([^/]+)\//i);
  return m ? decodeURIComponent(m[1]) : "";
}

export class VaultIndexer {
  db: EngramDB;
  cfg: VaultConfig;
  private watcher: FSWatcher | null = null;
  private embedding = false;
  private _stmts: Record<string, import("better-sqlite3").Statement> | null = null;
  /** basename-without-.md → shortest matching note path. Rebuilt per scan and
   *  after each write; resolves `[[Name]]` Obsidian-style in O(1) instead of a
   *  per-link LIKE suffix scan (which is O(files) and made scans quadratic). */
  private linkIndex = new Map<string, string>();

  private rebuildLinkIndex() {
    this.linkIndex.clear();
    for (const f of this.db.allFiles()) {
      const base = f.path.split("/").pop()!.replace(/\.md$/i, "").toLowerCase();
      const cur = this.linkIndex.get(base);
      if (!cur || f.path.length < cur.length) this.linkIndex.set(base, f.path);
    }
  }

  private resolveTarget(target: string): string | null {
    const s = this.stmts();
    const direct = (s.resolveLink.get(target, `${target}.md`) as
      | { path: string }
      | undefined)?.path;
    if (direct) return direct;
    // basename match, case-insensitive (matches prior LIKE semantics)
    return this.linkIndex.get(target.toLowerCase()) ?? null;
  }
  onProgress: ((s: { phase: string; done: number; total: number }) => void) | null = null;

  constructor(public vaultRoot: string) {
    this.db = new EngramDB(engramDirFor(vaultRoot));
    this.cfg = loadConfig(vaultRoot);
  }

  // Prepared statements shared across the whole scan — preparing per file is
  // the dominant cold-index cost at 50k notes.
  private stmts() {
    if (this._stmts) return this._stmts;
    const db = this.db.db;
    this._stmts = {
      insFile: db.prepare(
        `INSERT INTO files(path,mtime,size,hash,title,frontmatter,created,modified,embedded)
         VALUES(?,?,?,?,?,?,?,?,0)`
      ),
      delFts: db.prepare(
        "DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE path=?)"
      ),
      insChunk: db.prepare(
        `INSERT INTO chunks(path,heading_path,seq,text,start_line,end_line,tokens,dates)
         VALUES(?,?,?,?,?,?,?,?)`
      ),
      insFts: db.prepare(
        "INSERT INTO chunks_fts(rowid,text,heading_path,path) VALUES(?,?,?,?)"
      ),
      insEnt: db.prepare("INSERT OR IGNORE INTO entities(name,canonical) VALUES(?,?)"),
      insCE: db.prepare("INSERT OR IGNORE INTO chunk_entities(chunk_id,entity) VALUES(?,?)"),
      insFact: db.prepare("INSERT INTO facts(chunk_id,text,date,subject,predicate,object,valid_from,valid_to,mention_date,event_start,event_end,temporal_kind,bank,agent,source_type,source_ref,written_at,confidence,importance,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"),
      insRelation: db.prepare("INSERT OR IGNORE INTO relations(subject,predicate,object,fact_id,chunk_id,valid_from,valid_to,status,confidence) VALUES(?,?,?,?,?,?,?,?,?)"),
      insEntityEdge: db.prepare("INSERT OR IGNORE INTO entity_edges(entity_a,entity_b,chunk_id,weight,edge_type) VALUES(?,?,?,?,?)"),
      insLink: db.prepare(
        "INSERT OR REPLACE INTO links(src_path,dst_target,dst_path,kind,line) VALUES(?,?,?,?,?)"
      ),
      insTag: db.prepare("INSERT OR IGNORE INTO tags(path,tag) VALUES(?,?)"),
      resolveLink: db.prepare(
        `SELECT path FROM files WHERE path=? OR path=? LIMIT 1`
      ),
      updLink: db.prepare(
        "UPDATE links SET dst_path=? WHERE dst_target=? AND dst_path IS NULL"
      ),
      unresolved: db.prepare("SELECT DISTINCT dst_target FROM links WHERE dst_path IS NULL"),
    };
    return this._stmts;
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
      else if (e.isFile()) yield full;
    }
  }

  hash(content: string | Buffer): string {
    return createHash("sha1").update(content).digest("hex");
  }

  /** Index a single file. Returns true if it was (re)parsed. */
  indexFile(absPath: string, content?: string): boolean {
    return this.indexFileInner(absPath, content, true);
  }

  private indexFileInner(absPath: string, content: string | undefined, ownTx: boolean): boolean {
    const rel = relative(this.vaultRoot, absPath).split("\\").join("/");
    let stat;
    try {
      stat = statSync(absPath);
    } catch {
      return false;
    }
    const ext = rel.split(".").pop()?.toLowerCase() ?? "";
    const isMarkdown = ext === "md";
    const isCanvas = ext === "canvas";
    const isBase = ext === "base";
    const hash = this.hash(content ?? readFileSync(absPath));
    if (!isMarkdown && !isCanvas && !isBase) {
      this.db.db.prepare("INSERT OR REPLACE INTO assets(path,mtime,size,hash,kind,mime) VALUES(?,?,?,?,?,?)")
        .run(rel, stat.mtimeMs, stat.size, hash, assetKind(rel), mimeFor(rel));
      return true;
    }
    let raw = content ?? readFileSync(absPath, "utf8");
    if (isCanvas) raw = canvasToMarkdown(raw);
    const existing = this.db.getFile(rel);
    if (existing && existing.hash === hash && existing.mtime === stat.mtimeMs) return false;

    const note = parseNote(rel, raw);
    const db = this.db.db;
    const body = () => {
      const s = this.stmts();
      if (this.db.hasVecTable())
        db.prepare(
          "DELETE FROM chunks_vec WHERE chunk_id IN (SELECT id FROM chunks WHERE path=?)"
        ).run(rel);
      s.delFts.run(rel);
      this.db.clearFileData(rel);
      s.insFile.run(
        rel,
        stat.mtimeMs,
        stat.size,
        hash,
        note.title,
        JSON.stringify(note.frontmatter),
        note.dates[0] ?? null,
        note.dates[note.dates.length - 1] ?? null
      );
      const baseName = rel.split("/").pop()!.replace(/\.md$/i, "").toLowerCase();
      const cur = this.linkIndex.get(baseName);
      if (!cur || rel.length < cur.length) this.linkIndex.set(baseName, rel);
      const datesJoined = note.dates.join(",");
      const entitySet = new Set(note.entities.map((e) => e.toLowerCase()));
      note.chunks.forEach((ch, i) => {
        const info = s.insChunk.run(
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
        s.insFts.run(cid, ch.text, ch.headingPath, rel);
        for (const e of entitySet) {
          if (ch.text.toLowerCase().includes(e)) {
            s.insEnt.run(e, e);
            s.insCE.run(cid, e);
          }
        }
        for (const f of note.facts) {
          if (ch.text.includes(f.text.slice(0, 60))) {
            const finfo = s.insFact.run(cid, f.text, f.date, f.subject, f.predicate, f.object, f.validFrom ?? null, f.validTo ?? null, f.mentionDate ?? null, f.eventStart ?? null, f.eventEnd ?? null, f.temporalKind ?? "none", f.bank ?? memoryBankFromPath(rel), f.agent ?? "", f.sourceType ?? "", f.sourceRef ?? "", f.writtenAt ?? null, f.confidence, f.importance, f.source);
            if (f.predicate !== "mentioned" && f.predicate !== "event_mention") {
              s.insRelation.run(f.subject, f.predicate, f.object, Number(finfo.lastInsertRowid), cid, f.validFrom ?? null, f.validTo ?? null, "active", f.confidence);
            }
          }
        }
      });
      // Entity co-occurrence edges give retrieval a second graph hop beyond
      // direct mentions. Entity names are already canonical lowercase in this
      // index; cap very dense chunks so one list-heavy note cannot explode
      // quadratically.
      const chunkEntities = db.prepare("SELECT chunk_id, entity FROM chunk_entities WHERE chunk_id IN (SELECT id FROM chunks WHERE path=?)").all(rel) as { chunk_id: number; entity: string }[];
      const byChunk = new Map<number, string[]>();
      for (const row of chunkEntities) byChunk.set(row.chunk_id, [...(byChunk.get(row.chunk_id) ?? []), row.entity]);
      for (const [cid, ents] of byChunk) {
        const unique = [...new Set(ents)].slice(0, 20);
        for (let i = 0; i < unique.length; i++) {
          for (let j = i + 1; j < unique.length; j++) {
            const [a, b] = [unique[i], unique[j]].sort();
            s.insEntityEdge.run(a, b, cid, 1, "cooccurs");
          }
        }
      }
      for (const l of note.links) {
        const dst = this.resolveTarget(l.target);
        s.insLink.run(
          rel,
          l.target,
          dst ?? null,
          l.embed ? "embed" : l.block ? "block" : l.heading ? "heading" : "wiki",
          l.line
        );
      }
      for (const t of note.tags) s.insTag.run(rel, t);
    };
    if (ownTx) this.db.db.transaction(body)();
    else body();
    return true;
  }

  removeFile(relPath: string) {
    this.db.db.transaction(() => this.removeFileInner(relPath))();
  }

  private removeFileInner(relPath: string) {
    const s = this.stmts();
    if (this.db.hasVecTable())
      this.db.db
        .prepare(
          "DELETE FROM chunks_vec WHERE chunk_id IN (SELECT id FROM chunks WHERE path=?)"
        )
        .run(relPath);
    s.delFts.run(relPath);
    this.db.clearFileData(relPath);
    const base = relPath.split("/").pop()!.replace(/\.md$/i, "").toLowerCase();
    if (this.linkIndex.get(base) === relPath) this.linkIndex.delete(base);
  }

  /** Deterministic memory consolidation. Raw notes stay authoritative; this
   * derives state, supersession, and evidence-backed observations without an
   * LLM. Rebuilt as a projection, so it can never rewrite user memory. */
  consolidateMemory(): { activeFacts: number; superseded: number; observations: number } {
    interface FactRow {
      id: number; subject: string; predicate: string; object: string; date: string;
      text: string; status: string; confidence: number; importance: number;
      valid_from?: string; valid_to?: string; bank?: string; agent?: string;
    }
    const rows = this.db.db
      .prepare("SELECT rowid id,subject,predicate,object,date,text,status,confidence,importance,valid_from,valid_to,bank,agent FROM facts WHERE subject != ''")
      .all() as FactRow[];
    const singleValue = /^(?:favorite:|attribute:|work_|lives_in$)/;
    const multiValue = /^(?:like|love|enjoy|prefer|hate|dislike|uses|is_a|graduated_with)$/;
    const statePred = (predicate: string) => singleValue.test(predicate) || multiValue.test(predicate);
    const scopeKey = (r: FactRow) => JSON.stringify([r.bank ?? "", r.subject.toLowerCase(), r.predicate.toLowerCase()]);
    const groups = new Map<string, FactRow[]>();
    for (const r of rows) {
      if (!singleValue.test(r.predicate)) continue;
      const key = scopeKey(r);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const superseded = new Set<number>();
    for (const rs of groups.values()) {
      const byObject = new Map<string, FactRow[]>();
      for (const r of rs) {
        const obj = r.object.toLowerCase().trim();
        byObject.set(obj, [...(byObject.get(obj) ?? []), r]);
      }
      if (byObject.size <= 1) continue;
      const latestByObject = new Map([...byObject.entries()].map(([obj, list]) => [
        obj,
        list.map((r) => r.date).sort().reverse()[0] ?? "",
      ]));
      const newest = [...latestByObject.values()].sort().reverse()[0] ?? "";
      const currentObjects = new Set([...latestByObject.entries()].filter(([, d]) => d === newest).map(([o]) => o));
      for (const r of rs) {
        if (!currentObjects.has(r.object.toLowerCase().trim()) && r.date <= newest) superseded.add(r.id);
      }
    }
    const tx = this.db.db.transaction(() => {
      this.db.db.prepare("UPDATE facts SET status='active' WHERE status='superseded'").run();
      const mark = this.db.db.prepare("UPDATE facts SET status='superseded' WHERE rowid=?");
      for (const id of superseded) mark.run(id);
      this.db.db.prepare("DELETE FROM observations").run();
      const ins = this.db.db.prepare(
        `INSERT OR REPLACE INTO observations(bank,subject,predicate,text,status,confidence,evidence_json,valid_from,valid_to,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`
      );
      const active = rows.filter((r) => !superseded.has(r.id) && statePred(r.predicate));
      const obsGroups = new Map<string, FactRow[]>();
      for (const r of active) {
        const key = scopeKey(r);
        obsGroups.set(key, [...(obsGroups.get(key) ?? []), r]);
      }
      const now = new Date().toISOString();
      for (const list of obsGroups.values()) {
        list.sort((a, b) => b.date.localeCompare(a.date));
        const latest = list[0];
        const values = singleValue.test(latest.predicate) ? list.filter(r => r.date === latest.date) : list;
        const objects = [...new Set(values.map(r => r.object))].slice(0, 12);
        const pred = latest.predicate.replace(/^favorite:/, "favorite ").replace(/^attribute:/, "").replace(/_/g, " ");
        const text = `${latest.subject} ${pred}: ${objects.join(singleValue.test(latest.predicate) ? " or " : ", ")}`;
        const evidence = list.slice(0, 12).map((r) => ({ fact_id: r.id, date: r.date, quote: r.text.slice(0, 240) }));
        const confidence = Math.min(0.98, latest.confidence + Math.min(0.12, (list.length - 1) * 0.03));
        ins.run(latest.bank ?? "", latest.subject, latest.predicate, text, "active", confidence, JSON.stringify(evidence), latest.date, null, now);
      }

      // Durable audit/history. Facts are immutable evidence rows; status is the
      // derived interpretation. INSERT OR IGNORE makes consolidation idempotent
      // while preserving the first time a state was observed.
      const hist = this.db.db.prepare(
        `INSERT OR IGNORE INTO fact_history(fact_id,status,object,valid_from,valid_to,changed_at,reason,bank,agent)
         VALUES(?,?,?,?,?,?,?,?,?)`
      );
      for (const r of rows.filter((r) => statePred(r.predicate))) {
        hist.run(r.id, superseded.has(r.id) ? "superseded" : "active", r.object, r.valid_from ?? null, r.valid_to ?? null, now, "consolidation", r.bank ?? "", r.agent ?? "");
      }

      // Contradictions are not silently collapsed: simultaneous active values
      // for the same subject/predicate are surfaced as open conflicts while the
      // complete evidence history remains available.
      const resolve = this.db.db.prepare("UPDATE conflicts SET status='resolved' WHERE predicate=? AND status='open'");
      const openPredicates = this.db.db.prepare("SELECT DISTINCT predicate FROM conflicts WHERE status='open'").all() as { predicate: string }[];
      for (const { predicate } of openPredicates) if (multiValue.test(predicate)) resolve.run(predicate);
      const upsertConflict = this.db.db.prepare(
        `INSERT INTO conflicts(bank,subject,predicate,objects_json,status,first_seen,last_seen,details)
         VALUES(?,?,?,?,'open',?,?,?)
         ON CONFLICT(bank,subject,predicate,objects_json) DO UPDATE SET last_seen=excluded.last_seen,status='open'`
      );
      for (const list of obsGroups.values()) {
        if (!singleValue.test(list[0].predicate)) continue;
        const activeObjects = [...new Set(list.filter((r) => !superseded.has(r.id)).map((r) => r.object))];
        if (activeObjects.length > 1) {
          const objectsJson = JSON.stringify([...activeObjects].sort());
          const detail = `${activeObjects.length} active values for ${list[0].subject} / ${list[0].predicate}`;
          upsertConflict.run(list[0].bank ?? "", list[0].subject, list[0].predicate, objectsJson, list[list.length - 1]?.date ?? now.slice(0, 10), list[0]?.date ?? now.slice(0, 10), detail);
        }
      }
    });
    tx();
    const observations = (this.db.db.prepare("SELECT count(*) c FROM observations").get() as { c: number }).c;
    const activeFacts = (this.db.db.prepare("SELECT count(*) c FROM facts WHERE status='active'").get() as { c: number }).c;
    return { activeFacts, superseded: superseded.size, observations };
  }

  /** Full incremental scan. */
  async scan(opts: { embed?: boolean } = {}): Promise<IndexStats> {
    const t0 = Date.now();
    if (opts.embed !== false) {
      // Model/prompt-prefix changes are retrieval-breaking but invisible in the
      // vector dimension. Record the complete embedding signature and force a
      // one-time rebuild when it changes.
      const probe = await embedQuery("embedding configuration probe");
      if (probe) {
        const sig = embeddingSignature();
        const old = (this.db.db.prepare("SELECT value FROM meta WHERE key='embedding_signature'").get() as { value?: string } | undefined)?.value;
        if (old && old !== sig) this.db.db.exec("DELETE FROM chunks_vec; UPDATE files SET hash=''");
        this.db.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('embedding_signature',?)").run(sig);
      }
    }
    let scanned = 0, indexed = 0, skipped = 0, chunks = 0;
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const p of this.walk(this.vaultRoot)) paths.push(p);
    this.rebuildLinkIndex();
    // One transaction for the whole scan: per-file fsync dominates otherwise.
    const scanAll = this.db.db.transaction(() => {
      for (const abs of paths) {
        const rel = relative(this.vaultRoot, abs).split("\\").join("/");
        seen.add(rel);
        scanned++;
        if (this.indexFileInner(abs, undefined, false)) indexed++;
        else skipped++;
        if (this.onProgress && scanned % 500 === 0)
          this.onProgress({ phase: "scan", done: scanned, total: paths.length });
      }
      // deleted files
      for (const f of this.db.allFiles()) {
        if (!seen.has(f.path)) this.removeFileInner(f.path);
      }
      for (const a of this.db.db.prepare("SELECT path FROM assets").all() as { path: string }[]) {
        if (!seen.has(a.path)) this.db.db.prepare("DELETE FROM assets WHERE path=?").run(a.path);
      }
    });
    scanAll();
    this.rebuildLinkIndex();
    this.resolveLinks();
    this.consolidateMemory();
    chunks = (this.db.db.prepare("SELECT count(*) c FROM chunks").get() as { c: number }).c;
    let embedded = 0;
    if (opts.embed !== false) embedded = await this.embedPending();
    return { scanned, indexed, skipped, chunks, embedded, ms: Date.now() - t0 };
  }

  /** Fill dst_path for links whose target file now exists. */
  resolveLinks() {
    const s = this.stmts();
    const unresolved = s.unresolved.all() as { dst_target: string }[];
    for (const { dst_target: t } of unresolved) {
      const hit = this.resolveTarget(t);
      if (hit) s.updLink.run(hit, t);
    }
  }

  /** Embed up to `limit` chunks that lack vectors. Returns count embedded. */
  async embedPending(limit = Infinity): Promise<number> {
    let done = 0;
    let warned = false;
    while (done < limit) {
      if (!this.db.db.open) break;
      const batch = this.db.chunksNeedingEmbeddings(Math.min(64, limit - done));
      if (!batch.length) break;
      // Adaptive sub-batching by total size: one LME-scale chunk can be 10x a
      // normal note, and a fixed 64-chunk batch of those multiplies into
      // minutes of embedding work per HTTP call (then times out and silently
      // disables the vector channel — cost us a full benchmark run).
      const groups: typeof batch[] = [];
      let cur: typeof batch = [];
      let curChars = 0;
      for (const row of batch) {
        const len = Math.min(row.text.length, 6000);
        if (cur.length && (curChars + len > 48_000 || cur.length >= 16)) {
          groups.push(cur);
          cur = [];
          curChars = 0;
        }
        cur.push(row);
        curChars += len;
      }
      if (cur.length) groups.push(cur);
      const vecs: (Float32Array | null)[] = [];
      let failed = false;
      for (const g of groups) {
        const gv = await embed(g.map((b) => b.text));
        if (!gv) {
          failed = true;
          if (!warned) {
            console.warn("engram: embedding backend unavailable or timed out; vector channel disabled for this pass");
            warned = true;
          }
          break;
        }
        vecs.push(...gv);
      }
      if (failed || !vecs.length) break;
      const rows = groups.flat().slice(0, vecs.length);
      const tx = this.db.db.transaction(() => {
        for (let i = 0; i < rows.length; i++) this.db.insertEmbedding(rows[i].id, vecs[i]!);
      });
      tx();
      done += rows.length;
      if (this.onProgress)
        this.onProgress({ phase: "embed", done, total: done + rows.length });
    }
    // mark files fully embedded
    if (this.db.db.open && this.db.hasVecTable()) {
      this.db.db.exec(`UPDATE files SET embedded=1 WHERE NOT EXISTS (
        SELECT 1 FROM chunks c WHERE c.path=files.path AND
        NOT EXISTS (SELECT 1 FROM chunks_vec v WHERE v.chunk_id=c.id))`);
    }
    return done;
  }

  queueEmbed() {
    if (this.embedding || !this.db.db.open) return;
    this.embedding = true;
    void (async () => {
      try {
        await this.embedPending();
      } catch {
        // vault may close mid-embed — nothing to do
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
        // Markdown, canvas, base files and attachments all participate in the cache.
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
