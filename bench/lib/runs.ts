import { existsSync, readFileSync, writeFileSync } from "node:fs";

export function sampleStrata<T>(items: T[], key: (item: T) => string, limit: number): T[] {
  if (limit >= items.length) return items;
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(item);
  }
  const result: T[] = [];
  for (let row = 0; result.length < limit; row++) {
    for (const group of groups.values()) {
      if (row < group.length) result.push(group[row]);
      if (result.length === limit) break;
    }
  }
  return result;
}

export function prepareRun(out: string, config: object, resume: boolean) {
  const meta = out.replace(/\.jsonl$/, ".meta.json");
  if (existsSync(out)) {
    if (resume) {
      const prior = existsSync(meta) ? JSON.parse(readFileSync(meta, "utf8")) : {};
      const { started_at, finished_at, elapsed_s, ...previousConfig } = prior;
      if (JSON.stringify(previousConfig) !== JSON.stringify(config)) {
        throw new Error("Run configuration changed. Use a new --tag or --no-resume.");
      }
      // Retain successful rows only, including when a run was interrupted mid-write.
      const valid = readFileSync(out, "utf8").split("\n").filter(line => {
        try { const row = JSON.parse(line); return row.qid && !row.error && !row.hypothesis?.startsWith("ERROR"); }
        catch { return false; }
      });
      writeFileSync(out, valid.length ? valid.join("\n") + "\n" : "");
    } else writeFileSync(out, "");
  }
  const started = Date.now();
  const snapshot = { ...config, started_at: new Date(started).toISOString() };
  writeFileSync(meta, JSON.stringify(snapshot, null, 2));
  return () => {
    const elapsed = Math.round((Date.now() - started) / 1000);
    writeFileSync(meta, JSON.stringify({
      ...snapshot, finished_at: new Date().toISOString(), elapsed_s: elapsed,
    }, null, 2));
    return elapsed;
  };
}
