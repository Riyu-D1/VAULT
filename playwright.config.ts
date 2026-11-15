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
});
