// REST client for `engram serve`.

export interface SearchHit {
  path: string;
  heading: string;
  lines: number[];
  dates: string[];
  score: number;
  channels: string[];
  why?: string;
  snippet: string;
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
}

export interface Graph {
  nodes: { id: string; title: string }[];
  edges: { from: string; to: string; kind: string }[];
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
  bank?: string;
  agent?: string;
  sourceType?: string;
  sourceRef?: string;
  writtenAt?: string;
}

export interface MemoryStats {
  facts: number;
  activeFacts: number;
  supersededFacts: number;
  observations: number;
  entities: number;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

export const api = {
  notes: () => req<{ notes: string[]; tree: Record<string, unknown> }>("/api/notes"),
  note: (path: string) =>
    req<{ path: string; content: string }>(`/api/notes/${encodeURIComponent(path)}`),
  outline: (path: string) =>
    req<Outline>(`/api/notes/${encodeURIComponent(path)}?format=outline`),
  related: (path: string) =>
    req<Related>(`/api/notes/${encodeURIComponent(path)}?format=related`),
  write: (path: string, content: string) =>
    req<{ path: string }>(`/api/notes/${encodeURIComponent(path)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  append: (path: string, content: string, heading?: string) =>
    req(`/api/notes/${encodeURIComponent(path)}/append`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, heading }),
    }),
  search: (query: string, budget = 2048) =>
    req<SearchHit[]>("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, budget_tokens: budget }),
    }),
  recall: (question: string, budget = 2048) =>
    req<{ context: string; tokensUsed: number; hits: SearchHit[] }>("/api/recall", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, budget_tokens: budget }),
    }),
  graph: () => req<Graph>("/api/graph"),
  tags: () => req<{ tag: string; n: number }[]>("/api/tags"),
  stats: () => req<Stats>("/api/stats"),
  daily: (date?: string) =>
    req<{ path: string; created: boolean }>(`/api/daily${date ? `?date=${date}` : ""}`),
  timeline: (entity: string) =>
    req<{ date: string; path: string; text: string }[]>(`/api/timeline/${encodeURIComponent(entity)}`),
  reindex: () => req("/api/reindex", { method: "POST" }),
  memoryStats: () => req<MemoryStats>("/api/memory/stats"),
  exportVault: () => req<{ path: string; bytes: number }>("/api/export", { method: "POST" }),
  memoryFacts: (entity?: string, status?: string) => {
    const qs = new URLSearchParams();
    if (entity) qs.set("entity", entity);
    if (status) qs.set("status", status);
    return req<MemoryFact[]>(`/api/memory/facts?${qs.toString()}`);
  },
  remember: (content: string) =>
    req<{ path: string; remembered: string }>("/api/memory/remember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
};
