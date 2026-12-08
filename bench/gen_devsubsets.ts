// Regenerate the committed dev-subset manifests from the public datasets.
// Usage: BENCH_DATA_DIR=bench/data npx tsx bench/gen_devsubsets.ts

import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLongMemEval, loadLocomo } from "./lib/datasets.js";
import {
  LME_ABS_TARGET,
  LME_DEV100_ALLOCATION,
  LOCOMO_DEV50_ALLOCATION,
  selectLmeDev100,
  selectLmeDev60,
  selectLocomoDev50,
} from "./lib/devsubsets.js";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "devsets");
mkdirSync(outDir, { recursive: true });

const lme = selectLmeDev100(loadLongMemEval("s"));
const lmeManifest = {
  name: "longmemeval-dev100",
  version: 1,
  seed: "vault-dev100-v1",
  allocation: LME_DEV100_ALLOCATION,
  abstention_target: LME_ABS_TARGET,
  qids: lme.map((q) => q.question_id),
};
writeFileSync(join(outDir, "longmemeval-dev100.json"), JSON.stringify(lmeManifest, null, 2) + "\n");

const lme60 = selectLmeDev60(loadLongMemEval("s"));
writeFileSync(join(outDir, "longmemeval-dev60.json"), JSON.stringify({
  name: "longmemeval-dev60",
  version: 1,
  seed: "vault-lme-dev60-v1",
  allocation: { non_holdout_sample: 60 },
  abstention_target: 0,
  qids: lme60.map((q) => q.question_id),
}, null, 2) + "\n");

const locomo = selectLocomoDev50(loadLocomo());
const locomoManifest = {
  name: "locomo-dev50",
  version: 1,
  seed: "vault-locomo-dev50-v1",
  allocation: LOCOMO_DEV50_ALLOCATION,
  questions: locomo,
};
writeFileSync(join(outDir, "locomo-dev50.json"), JSON.stringify(locomoManifest, null, 2) + "\n");

const abs = lme.filter((q) => q.question_id.endsWith("_abs")).length;
const types = new Map<string, number>();
for (const q of lme) types.set(q.question_type, (types.get(q.question_type) ?? 0) + 1);
console.log(`wrote longmemeval-dev100: ${lme.length} questions, ${abs} abstention`);
for (const [t, n] of types) console.log(`  ${t}: ${n}`);
console.log(`wrote locomo-dev50: ${locomo.length} questions`);
