import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli/main.ts", sdk: "src/sdk/client.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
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
