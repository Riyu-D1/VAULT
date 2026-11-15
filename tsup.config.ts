import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli/main.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  banner: { js: "#!/usr/bin/env node" },
  noExternal: [],
  external: [
    "better-sqlite3",
    "sqlite-vec",
    "@huggingface/transformers",
    "@modelcontextprotocol/sdk",
  ],
  sourcemap: true,
  clean: true,
});
