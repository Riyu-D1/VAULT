import type {
  GraphData,
  MemoryFact,
  MemoryStats,
  Outline,
  RecallResult,
  Related,
  SearchHit,
  Stats,
  TimelineItem,
} from "./types";

// REST client for the local VAULT/Engram engine. `baseUrl` is empty when the
// Vite dev server proxies /api, and is the sidecar's loopback URL inside Tauri.
let baseUrl = "";

export function setApiBase(url: string) {
  baseUrl = url.replace(/\/$/, "");
}

export function apiBase() {
  return baseUrl;
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${baseUrl}${url}`, init);
  if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
  return (await r.json()) as T;
}

const noteUrl = (path: string) => `/api/notes/${encodeURIComponent(path)}`;

export const api = {
  notes: () => req<{ notes: string[]; tree: Record<string, unknown> }>("/api/notes"),
  note: (path: string) => req<{ path: string; content: string }>(noteUrl(path)),
  outline: (path: string) => req<Outline>(`${noteUrl(path)}?format=outline`),
  related: (path: string) => req<Related>(`${noteUrl(path)}?format=related`),
  write: (path: string, content: string) =>
    req<{ path: string }>(noteUrl(path), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  append: (path: string, content: string, heading?: string) =>
    req(`${noteUrl(path)}/append`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, heading }),
    }),
  search: (query: string, budget = 2048, since?: string, until?: string) =>
    req<SearchHit[]>("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, budget_tokens: budget, since, until }),
    }),
  recall: (question: string, budget = 2048) =>
    req<RecallResult>("/api/recall", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, budget_tokens: budget }),
    }),
  graph: () => req<GraphData>("/api/graph"),
  tags: () => req<{ tag: string; n: number }[]>("/api/tags"),
  stats: () => req<Stats>("/api/stats"),
  daily: (date?: string) => req<{ path: string; created: boolean }>(`/api/daily${date ? `?date=${date}` : ""}`),
  timeline: (entity: string) => req<TimelineItem[]>(`/api/timeline/${encodeURIComponent(entity)}`),
  reindex: () => req("/api/reindex", { method: "POST" }),
  memoryStats: () => req<MemoryStats>("/api/memory/stats"),
  memoryFacts: (entity?: string, status?: string, limit = 150) => {
    const qs = new URLSearchParams();
    if (entity) qs.set("entity", entity);
    if (status) qs.set("status", status);
    qs.set("limit", String(limit));
    return req<MemoryFact[]>(`/api/memory/facts?${qs.toString()}`);
  },
  entityProfile: (entity: string) =>
    req<{ entity: string; facts: MemoryFact[]; observations: Record<string, unknown>[] }>(
      `/api/memory/entity/${encodeURIComponent(entity)}`
    ),
  remember: (content: string) =>
    req<{ path: string; remembered: string }>("/api/memory/remember", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    }),
};
