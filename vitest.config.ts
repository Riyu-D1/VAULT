import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // ui.spec.ts is a Playwright spec — run with `npx playwright test`
    exclude: ["tests/ui.spec.ts", "**/node_modules/**"],
  },
});
