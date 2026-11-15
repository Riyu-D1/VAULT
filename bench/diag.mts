import { loadLongMemEval, lmeDate } from "./lib/datasets.js";
import { vaultFromLme, indexVault } from "./lib/ingest.js";
import { recall } from "../src/core/retrieve.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const item = loadLongMemEval("s").find(i => i.question_id.startsWith("e47becba"))!;
const work = mkdtempSync(join(tmpdir(), "diag-"));
const dir = vaultFromLme(work, item);
const idx = await indexVault(dir, false);
const now = lmeDate(item.question_date);
const r = await recall(idx.db, item.question, { now, budgetTokens: 3000 });
console.log(`hits=${r.hits.length} tokensUsed=${r.tokensUsed}`);
for (const h of r.hits.slice(0, 20))
  console.log(`  ${h.path.split("/").pop()} ${h.startLine}-${h.endLine} tok=${h.tokens} chans=${h.channels.join("+")} score=${h.score.toFixed(4)}`);
idx.db.close();
