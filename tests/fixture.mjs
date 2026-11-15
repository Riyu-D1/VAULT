// Creates the demo vault Playwright tests run against.
// Usage: node tests/fixture.mjs [dir]   (default: /tmp/engram-pw-vault)
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "/tmp/engram-pw-vault";
const w = (p, s) => {
  mkdirSync(join(dir, p.split("/").slice(0, -1).join("/")), { recursive: true });
  writeFileSync(join(dir, p), s);
};

w("Projects/Apollo.md", `---
tags: [project, space]
date: 2026-04-10
---

# Apollo

Launch vehicle program for the [[Zephyr]] crewed capsule.

## Thermal protection

The thermal protection system uses phenolic-impregnated carbon ablator
tiles rated to 1650°C. Re-entry heating analysis is owned by [[Alice Chen]].

## Budget

See [[Retrofit Notes]] for cost overruns on the heat shield retrofit.
`);

w("Projects/Zephyr.md", `---
tags: [project, space]
date: 2026-04-11
---

# Zephyr

Crewed capsule riding on [[Apollo]]. Docking ring redesigned after the
March vibration tests; [[Bob Ortiz]] signed off on the new latch geometry.
`);

w("Projects/Retrofit Notes.md", `# Retrofit Notes

Heat shield retrofit for [[Apollo]] ran 18% over budget. Root cause:
late swap of tile adhesive vendor. Mitigation tracked with [[Zephyr]].
`);

w("People/Alice Chen.md", `---
tags: [person]
---

# Alice Chen

Thermal engineer. Owns [[Apollo]] heat shield and [[Zephyr]] radiators.
Prefers async design reviews; office hours Thursday.
`);

w("People/Bob Ortiz.md", `---
tags: [person]
---

# Bob Ortiz

Structures lead. Reviewed [[Zephyr]] docking ring redesign; mentor to
[[Alice Chen]] since the 2024 intern cohort.
`);

w("Daily/2026-04-11.md", `---
date: 2026-04-11
---

# 2026-04-11

- Sync with [[Alice Chen]]: [[Apollo]] thermal margin looks tight at MECO+20s.
- [[Bob Ortiz]] to re-run the [[Zephyr]] latch FEA tonight.
`);

w("Daily/2026-11-15.md", `---
date: 2026-11-15
---

# 2026-11-15

- [[Retrofit Notes]] closed out: adhesive vendor change documented.
`);

console.log(`fixture vault written: ${dir}`);
