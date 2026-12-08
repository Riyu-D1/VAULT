import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { demoContents, demoNotes } from "../ui/src/demo";

const target = process.argv[2];
if (!target) {
  console.error("Usage: npm run seed:sample -- /path/to/vault");
  process.exit(1);
}
const root = resolve(target);
for (const path of demoNotes) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, demoContents[path] ?? `# ${path}\n`, "utf8");
}
console.log(`Seeded ${demoNotes.length} sample notes in ${root}`);
