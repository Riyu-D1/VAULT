import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { mkdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SCHEMA_VERSION = 5;

export interface FileRow {
  path: string;
  mtime: number;
  size: number;
  hash: string;
  title: string;
  frontmatter: string;
  created: string | null;
  modified: string | null;
  embedded: number;
}

export interface ChunkRow {
  id: number;
  path: string;
  heading_path: string;
  seq: number;
  text: string;
  start_line: number;
  end_line: number;
  tokens: number;
  dates: string; // comma-joined ISO dates best-effort for this chunk's note
}

export class EngramDB {
  db: Database.Database;

  constructor(public engramDir: string) {
    mkdirSync(engramDir, { recursive: true });
    this.db = new Database(join(engramDir, "index.db"));
    this.db.pragma("foreign_keys = ON");
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    sqliteVec.load(this.db);
    this.migrate();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS files(
        path TEXT PRIMARY KEY,
        mtime INTEGER NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        title TEXT NOT NULL,
        frontmatter TEXT NOT NULL DEFAULT '{}',
        created TEXT,
        modified TEXT,
        embedded INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS chunks(
        id INTEGER PRIMARY KEY,
        path TEXT NOT NULL REFERENCES files(path) ON DELETE CASCADE,
        heading_path TEXT NOT NULL DEFAULT '',
        seq INTEGER NOT NULL,
        text TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        tokens INTEGER NOT NULL,
        dates TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(path);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        text, heading_path, path,
        content='chunks', content_rowid='id',
        tokenize='unicode61'
      );
      CREATE TABLE IF NOT EXISTS links(
        src_path TEXT NOT NULL,
        dst_target TEXT NOT NULL,
        dst_path TEXT,
        kind TEXT NOT NULL,
        line INTEGER NOT NULL,
        PRIMARY KEY(src_path, dst_target, kind)
      );
      CREATE INDEX IF NOT EXISTS idx_links_dst ON links(dst_path);
      CREATE INDEX IF NOT EXISTS idx_links_target ON links(dst_target);
      CREATE TABLE IF NOT EXISTS tags(
        path TEXT NOT NULL,
        tag TEXT NOT NULL,
        PRIMARY KEY(path, tag)
      );
      CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
      CREATE TABLE IF NOT EXISTS entities(
        name TEXT PRIMARY KEY,
        canonical TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunk_entities(
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        entity TEXT NOT NULL,
        PRIMARY KEY(chunk_id, entity)
      );
      CREATE INDEX IF NOT EXISTS idx_ce_entity ON chunk_entities(entity);
      CREATE TABLE IF NOT EXISTS facts(
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        date TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        predicate TEXT NOT NULL DEFAULT '',
        object TEXT NOT NULL DEFAULT '',
        valid_from TEXT,
        valid_to TEXT,
        mention_date TEXT,
        event_start TEXT,
        event_end TEXT,
        temporal_kind TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'active',
        confidence REAL NOT NULL DEFAULT 0.6,
        importance REAL NOT NULL DEFAULT 0.5,
        source TEXT NOT NULL DEFAULT 'note',
        bank TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT '',
        source_type TEXT NOT NULL DEFAULT '',
        source_ref TEXT NOT NULL DEFAULT '',
        written_at TEXT,
        supersedes INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_facts_date ON facts(date);
      CREATE INDEX IF NOT EXISTS idx_facts_key ON facts(subject,predicate,status);
      CREATE TABLE IF NOT EXISTS observations(
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        confidence REAL NOT NULL DEFAULT 0.6,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        valid_from TEXT,
        valid_to TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(subject,predicate)
      );
      CREATE INDEX IF NOT EXISTS idx_observations_key ON observations(subject,predicate,status);
      CREATE TABLE IF NOT EXISTS relations(
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        object TEXT NOT NULL,
        fact_id INTEGER,
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        valid_from TEXT,
        valid_to TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        confidence REAL NOT NULL DEFAULT 0.6,
        UNIQUE(subject,predicate,object,chunk_id)
      );
      CREATE INDEX IF NOT EXISTS idx_relations_subj ON relations(subject,predicate,status);
      CREATE INDEX IF NOT EXISTS idx_relations_obj ON relations(object);
      CREATE TABLE IF NOT EXISTS entity_edges(
        entity_a TEXT NOT NULL,
        entity_b TEXT NOT NULL,
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        weight REAL NOT NULL DEFAULT 1,
        edge_type TEXT NOT NULL DEFAULT 'cooccurs',
        PRIMARY KEY(entity_a,entity_b,chunk_id,edge_type)
      );
      CREATE INDEX IF NOT EXISTS idx_entity_edges_a ON entity_edges(entity_a);
      CREATE INDEX IF NOT EXISTS idx_entity_edges_b ON entity_edges(entity_b);
      CREATE TABLE IF NOT EXISTS conflicts(
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        objects_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        UNIQUE(subject,predicate,objects_json)
      );
      CREATE INDEX IF NOT EXISTS idx_conflicts_key ON conflicts(subject,predicate,status);
      CREATE TABLE IF NOT EXISTS fact_history(
        id INTEGER PRIMARY KEY,
        fact_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        object TEXT NOT NULL,
        valid_from TEXT,
        valid_to TEXT,
        changed_at TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        bank TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT '',
        UNIQUE(fact_id,status,object,reason)
      );
      CREATE INDEX IF NOT EXISTS idx_fact_history_fact ON fact_history(fact_id,changed_at);
      CREATE TABLE IF NOT EXISTS assets(
        path TEXT PRIMARY KEY,
        mtime INTEGER NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS summaries(
        scope TEXT NOT NULL,
        path TEXT NOT NULL,
        text TEXT NOT NULL,
        PRIMARY KEY(scope, path)
      );
    `);
    this.migrateV2();
    this.migrateV3();
    this.migrateV4();
    this.migrateV5();
    this.db
      .prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)")
      .run(String(SCHEMA_VERSION));
  }

  private migrateV5() {
    const columns = this.db.prepare("PRAGMA table_info(observations)").all() as { name: string }[];
    if (columns.some(col => col.name === "bank")) return;
    this.db.transaction(() => {
      // These projections can be regenerated from facts. Old rows have no
      // reliable bank because consolidation used to combine multiple banks.
      for (const table of ["observations", "conflicts"]) {
        const { sql } = this.db.prepare("SELECT sql FROM sqlite_master WHERE name=?").get(table) as { sql: string };
        this.db.exec(`DROP TABLE ${table}`);
        this.db.exec(sql.replace("subject TEXT", "bank TEXT NOT NULL DEFAULT '', subject TEXT")
          .replace("UNIQUE(subject", "UNIQUE(bank,subject"));
        this.db.exec(`CREATE INDEX idx_${table}_key ON ${table}(subject,predicate,status)`);
      }
      // Refresh facts from the source notes to populate named subjects.
      this.db.exec("UPDATE files SET hash=''");
    })();
  }

  private migrateV2() {
    const cols = (this.db.prepare("PRAGMA table_info(facts)").all() as { name: string }[]).map((c) => c.name);
    const add = (name: string, ddl: string) => {
      if (!cols.includes(name)) this.db.exec(`ALTER TABLE facts ADD COLUMN ${ddl}`);
    };
    add("subject", "subject TEXT NOT NULL DEFAULT ''");
    add("predicate", "predicate TEXT NOT NULL DEFAULT ''");
    add("object", "object TEXT NOT NULL DEFAULT ''");
    add("valid_from", "valid_from TEXT");
    add("valid_to", "valid_to TEXT");
    add("status", "status TEXT NOT NULL DEFAULT 'active'");
    add("confidence", "confidence REAL NOT NULL DEFAULT 0.6");
    add("importance", "importance REAL NOT NULL DEFAULT 0.5");
    add("source", "source TEXT NOT NULL DEFAULT 'note'");
    add("supersedes", "supersedes INTEGER");
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_facts_key ON facts(subject,predicate,status)`);
  }

  private migrateV3() {
    const cols = (this.db.prepare("PRAGMA table_info(facts)").all() as { name: string }[]).map((c) => c.name);
    const add = (name: string, ddl: string) => {
      if (!cols.includes(name)) this.db.exec(`ALTER TABLE facts ADD COLUMN ${ddl}`);
    };
    add("mention_date", "mention_date TEXT");
    add("event_start", "event_start TEXT");
    add("event_end", "event_end TEXT");
    add("temporal_kind", "temporal_kind TEXT NOT NULL DEFAULT 'none'");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS relations(
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        object TEXT NOT NULL,
        fact_id INTEGER,
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        valid_from TEXT,
        valid_to TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        confidence REAL NOT NULL DEFAULT 0.6,
        UNIQUE(subject,predicate,object,chunk_id)
      );
      CREATE INDEX IF NOT EXISTS idx_relations_subj ON relations(subject,predicate,status);
      CREATE INDEX IF NOT EXISTS idx_relations_obj ON relations(object);
      CREATE TABLE IF NOT EXISTS entity_edges(
        entity_a TEXT NOT NULL,
        entity_b TEXT NOT NULL,
        chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
        weight REAL NOT NULL DEFAULT 1,
        edge_type TEXT NOT NULL DEFAULT 'cooccurs',
        PRIMARY KEY(entity_a,entity_b,chunk_id,edge_type)
      );
      CREATE INDEX IF NOT EXISTS idx_entity_edges_a ON entity_edges(entity_a);
      CREATE INDEX IF NOT EXISTS idx_entity_edges_b ON entity_edges(entity_b);
      CREATE INDEX IF NOT EXISTS idx_facts_event ON facts(event_start,event_end);
    `);
  }

  private migrateV4() {
    const cols = (this.db.prepare("PRAGMA table_info(facts)").all() as { name: string }[]).map((c) => c.name);
    const add = (name: string, ddl: string) => {
      if (!cols.includes(name)) this.db.exec(`ALTER TABLE facts ADD COLUMN ${ddl}`);
    };
    add("bank", "bank TEXT NOT NULL DEFAULT ''");
    add("agent", "agent TEXT NOT NULL DEFAULT ''");
    add("source_type", "source_type TEXT NOT NULL DEFAULT ''");
    add("source_ref", "source_ref TEXT NOT NULL DEFAULT ''");
    add("written_at", "written_at TEXT");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conflicts(
        id INTEGER PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        objects_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        UNIQUE(subject,predicate,objects_json)
      );
      CREATE INDEX IF NOT EXISTS idx_conflicts_key ON conflicts(subject,predicate,status);
      CREATE TABLE IF NOT EXISTS fact_history(
        id INTEGER PRIMARY KEY,
        fact_id INTEGER NOT NULL,
        status TEXT NOT NULL,
        object TEXT NOT NULL,
        valid_from TEXT,
        valid_to TEXT,
        changed_at TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        bank TEXT NOT NULL DEFAULT '',
        agent TEXT NOT NULL DEFAULT '',
        UNIQUE(fact_id,status,object,reason)
      );
      CREATE INDEX IF NOT EXISTS idx_fact_history_fact ON fact_history(fact_id,changed_at);
      CREATE TABLE IF NOT EXISTS assets(
        path TEXT PRIMARY KEY,
        mtime INTEGER NOT NULL,
        size INTEGER NOT NULL,
        hash TEXT NOT NULL,
        kind TEXT NOT NULL,
        mime TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_facts_bank ON facts(bank,agent,status);
    `);
  }

  clearFileData(path: string) {
    this.db.prepare("DELETE FROM files WHERE path=?").run(path); // cascades chunks
    this.db.prepare("DELETE FROM links WHERE src_path=?").run(path);
    this.db.prepare("DELETE FROM tags WHERE path=?").run(path);
  }

  getFile(path: string): FileRow | undefined {
    return this.db.prepare("SELECT * FROM files WHERE path=?").get(path) as
      | FileRow
      | undefined;
  }

  allFiles(): FileRow[] {
    return this.db.prepare("SELECT * FROM files ORDER BY path").all() as FileRow[];
  }

  stats() {
    const q = (sql: string) => (this.db.prepare(sql).get() as Record<string, number>);
    return {
      files: q("SELECT count(*) c FROM files").c,
      chunks: q("SELECT count(*) c FROM chunks").c,
      embedded: this.hasVecTable()
        ? q("SELECT count(*) c FROM chunks c JOIN chunks_vec v ON v.chunk_id=c.id").c
        : 0,
      links: q("SELECT count(*) c FROM links").c,
      tags: q("SELECT count(DISTINCT tag) c FROM tags").c,
      entities: q("SELECT count(*) c FROM entities").c,
      assets: q("SELECT count(*) c FROM assets").c,
      conflicts: q("SELECT count(*) c FROM conflicts WHERE status='open'").c,
    };
  }

  hasVecTable(): boolean {
    return !!this.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chunks_vec'")
      .get();
  }

  vecDim(): number | null {
    if (!this.hasVecTable()) return null;
    const row = this.db
      .prepare("SELECT value FROM meta WHERE key='vec_dim'")
      .get() as { value: string } | undefined;
    return row ? +row.value : null;
  }

  /** Create the vec0 table lazily, sized to whatever the backend emits. */
  ensureVecTable(dim: number) {
    const cur = this.vecDim();
    if (cur === dim) return;
    if (cur !== null) {
      // embedding model changed dimensions: rebuild the vector table
      this.db.exec("DROP TABLE chunks_vec");
      this.db.prepare("UPDATE files SET embedded=0").run();
    }
    this.db.exec(
      `CREATE VIRTUAL TABLE chunks_vec USING vec0(
         embedding float[${dim}] distance_metric=cosine, +chunk_id INTEGER)`
    );
    this.db.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('vec_dim',?)").run(String(dim));
  }

  chunksNeedingEmbeddings(limit: number): { id: number; text: string }[] {
    if (!this.hasVecTable()) {
      return this.db.prepare("SELECT id, text FROM chunks LIMIT ?").all(limit) as {
        id: number;
        text: string;
      }[];
    }
    return this.db
      .prepare(
        `SELECT c.id, c.text FROM chunks c
         WHERE NOT EXISTS (SELECT 1 FROM chunks_vec v WHERE v.chunk_id = c.id)
         LIMIT ?`
      )
      .all(limit) as { id: number; text: string }[];
  }

  insertEmbedding(chunkId: number, vec: Float32Array) {
    this.ensureVecTable(vec.length);
    this.db
      .prepare("INSERT OR REPLACE INTO chunks_vec(chunk_id, embedding) VALUES(?, ?)")
      .run(BigInt(chunkId), Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength));
  }

  close() {
    this.db.close();
  }
}

export function engramDirFor(vaultRoot: string): string {
  return join(vaultRoot, ".engram");
}

export function vaultConfigPath(vaultRoot: string): string {
  return join(engramDirFor(vaultRoot), "config.json");
}

export interface BankPolicy {
  readers?: string[];
  writers?: string[];
  public?: boolean;
}

export interface VaultConfig {
  dailyFolder: string;
  templatesFolder: string;
  ignoreDirs: string[];
  embedModel: string;
  memoryFolder: string;
  banks: Record<string, BankPolicy>;
  gitAutoCommit: boolean;
}

export const DEFAULT_CONFIG: VaultConfig = {
  dailyFolder: "Daily",
  templatesFolder: "Templates",
  ignoreDirs: [".obsidian", ".git", ".engram", "node_modules", ".trash"],
  embedModel: "Snowflake/snowflake-arctic-embed-s",
  memoryFolder: "memory",
  banks: {},
  gitAutoCommit: false,
};

export function loadConfig(vaultRoot: string): VaultConfig {
  const p = vaultConfigPath(vaultRoot);
  if (existsSync(p)) {
    try {
      return { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(p, "utf8")) };
    } catch {
      return DEFAULT_CONFIG;
    }
  }
  return DEFAULT_CONFIG;
}
