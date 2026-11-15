import { parseNote, splitSections, chunkSections } from "../src/core/parse.js";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initVault, VaultIndexer } from "../src/core/index.js";

export { parseNote, chunkSections };

export function splitSectionsTest(body: string) {
  return splitSections(body);
}

export interface TestNote {
  path: string;
  content: string;
}

/** Create a temp vault with notes, indexed (no embeddings). */
export async function testVault(notes: TestNote[]): Promise<{ dir: string; idx: VaultIndexer }> {
  const dir = mkdtempSync(join(tmpdir(), "engram-test-"));
  initVault(dir);
  for (const n of notes) {
    const p = join(dir, n.path);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, n.content);
  }
  const idx = new VaultIndexer(dir);
  await idx.scan({ embed: false });
  return { dir, idx };
}

export const SAMPLE_NOTES: TestNote[] = [
  {
    path: "projects/apollo.md",
    content: `---
date: 2026-03-02
tags: [project]
---
# Apollo

Apollo is the rocket project led by [[Alice Chen]]. Budget approved 2026-03-02 for $4.2M.

## Timeline

Kickoff 2026-01-15. Hot-fire test 2026-06-30 at [[Mojave Site]].
`,
  },
  {
    path: "people/Alice Chen.md",
    content: `---
tags: [person]
---
# Alice Chen

Alice is a propulsion engineer leading [[Apollo]]. Joined 2024-08-19.
`,
  },
  {
    path: "projects/zephyr.md",
    content: `---
date: 2025-11-20
---
# Zephyr

Zephyr wound down after the 2025-11-20 budget cut. [[Alice Chen]] was deputy lead.
`,
  },
  {
    path: "daily/2026-04-11.md",
    content: `---
date: 2026-04-11
---
# 2026-04-11

- Vendor Delta coating failed QA, affects [[Apollo]] timeline
- Met [[Bob Ortiz]] about thermal tiles
`,
  },
];
