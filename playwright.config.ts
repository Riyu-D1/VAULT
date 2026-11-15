import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "tests",
  testMatch: "ui.spec.ts",
  timeout: 30_000,
  retries: 0,
  use: {
    baseURL: process.env.ENGRAM_UI_URL ?? "http://localhost:7123",
    screenshot: "only-on-failure",
  },
  webServer: {
    // fixture vault + built CLI server; BM25-only keeps CI model-free
    command:
      "node tests/fixture.mjs /tmp/engram-pw-vault && node dist/cli.js -v /tmp/engram-pw-vault init && ENGRAM_EMBED_BACKEND=none node dist/cli.js -v /tmp/engram-pw-vault serve --port 7123",
    url: "http://localhost:7123/api/stats",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
