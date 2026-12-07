export type View = "notes" | "graph" | "timeline" | "import" | "inspector" | "settings";
export type Theme = "dark" | "light";

export interface SearchHit {
  path: string;
  heading: string;
  lines: number[];
  dates: string[];
  score: number;
  channels: string[];
  snippet: string;
  confidence?: "strong" | "moderate" | "weak";
}

export interface RecallResult {
  context: string;
  tokens?: number;
  tokensUsed?: number;
  n?: number;
  hits?: SearchHit[];
}

export interface Outline {
  title: string;
  headings: { path: string; lines: string }[];
  links: string[];
  tags: string[];
  dates: string[];
}

export interface Related {
  backlinks: string[];
  outlinks: string[];
  similar: { path: string; score: number }[];
}

export interface Stats {
  files: number;
  chunks: number;
  embedded: number;
  links: number;
  tags: number;
  entities: number;
  facts?: number;
  lastIndex?: string | null;
}

export interface GraphNode {
  id: string;
  title: string;
  tags?: string[];
  dates?: string[];
  created?: string | null;
  modified?: string | null;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface MemoryFact {
  id: number;
  path: string;
  text: string;
  date: string;
  subject: string;
  predicate: string;
  object: string;
  status: string;
  confidence: number;
  importance: number;
  source: string;
}

export interface MemoryStats {
  facts: number;
  activeFacts: number;
  supersededFacts: number;
  observations: number;
  entities: number;
}

export interface TimelineItem {
  date: string;
  path: string;
  text: string;
  status?: string;
}

export interface EngineInfo {
  running: boolean;
  ready: boolean;
  port?: number | null;
  baseUrl?: string | null;
  vaultPath?: string | null;
  launcher?: string | null;
  lastError?: string | null;
  logs: string[];
}

export interface BackupConfig {
  enabled: boolean;
  folder?: string | null;
  intervalHours: number;
  lastBackup?: string | null;
}

export interface DesktopConfig {
  vaultPath?: string | null;
  onboarded: boolean;
  backup: BackupConfig;
}

export interface DesktopState {
  config: DesktopConfig;
  engine: EngineInfo;
  externalVolumes: string[];
  tauri: boolean;
}

export interface ImportOperation {
  source: string;
  target: string;
  kind: string;
  action: string;
  bytes: number;
  sha256: string;
}

export interface ImportPlan {
  source: string;
  targetVault: string;
  targetRoot: string;
  importRootName: string;
  notes: number;
  attachments: number;
  totalBytes: number;
  wikilinks: number;
  tags: number;
  frontmatterNotes: number;
  creates: number;
  updates: number;
  skips: number;
  dryRun: boolean;
  operations: ImportOperation[];
}

export interface BackupResult {
  snapshotPath: string;
  files: number;
  bytes: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
}
