/** TypeScript SDK for a running VAULT server. Zero external dependencies. */
export class VaultClient {
  constructor(public baseUrl = "http://localhost:7123") {}
  private async req<T>(path: string, init?: RequestInit): Promise<T> {
    const r = await fetch(`${this.baseUrl.replace(/\/$/, "")}${path}`, init);
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return (await r.json()) as T;
  }
  private post<T>(path: string, body: unknown): Promise<T> {
    return this.req<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  }
  retain(input: { bank: string; content: string; agent?: string; sourceType?: string; sourceRef?: string; timestamp?: string }) {
    return this.post("/api/memory/retain", input);
  }
  recallMemory(bank: string, question: string, opts: { agent?: string; budgetTokens?: number } = {}) {
    return this.post("/api/memory/recall", { bank, question, ...opts });
  }
  reflect(bank: string, opts: { agent?: string; topic?: string; persist?: boolean } = {}) {
    return this.post("/api/memory/reflect", { bank, ...opts });
  }
  recall(question: string, budgetTokens = 2048) {
    return this.post("/api/recall", { question, budget_tokens: budgetTokens });
  }
  search(query: string, budgetTokens = 1024) {
    return this.post("/api/search", { query, budget_tokens: budgetTokens });
  }
  note(path: string) { return this.req(`/api/notes/${encodeURIComponent(path)}`); }
  write(path: string, content: string) {
    return this.req(`/api/notes/${encodeURIComponent(path)}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }) });
  }
  banks() { return this.req("/api/memory/banks"); }
  writeMemoryBlock(bank: string, label: string, value: string, opts: { agent?: string; description?: string; readOnly?: boolean } = {}) {
    return this.post(`/api/memory/banks/${encodeURIComponent(bank)}/blocks/${encodeURIComponent(label)}`, { value, ...opts });
  }
  memoryBlocks(bank: string) { return this.req(`/api/memory/banks/${encodeURIComponent(bank)}/blocks`); }
  facts(entity?: string, status?: string) {
    const q = new URLSearchParams();
    if (entity) q.set("entity", entity);
    if (status) q.set("status", status);
    return this.req(`/api/memory/facts?${q}`);
  }
  queryProperties(filter: Record<string, unknown>) { return this.post("/api/query", filter); }
  exportVault() { return this.post("/api/export", {}); }
}
