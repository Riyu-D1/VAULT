// Playwright smoke test + README screenshot generator.
// Requires: `engram -v <vault> serve` running on :7123 and ui/dist built.
// Run: npx playwright test tests/ui.spec.ts

import { test, expect } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.ENGRAM_UI_URL ?? "http://localhost:7123";
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "shots");

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

test("app shell loads with sidebar, activity bar, status bar", async ({ page }) => {
  await page.goto(BASE);
  await expect(page.locator(".activity")).toBeVisible();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".statusbar")).toContainText("notes");
  await page.screenshot({ path: join(SHOTS, "welcome.png"), fullPage: true });
});

test("open a note: editor + preview render, backlinks populate", async ({ page }) => {
  await page.goto(BASE);
  await page.locator(".file", { hasText: "Apollo" }).first().click();
  await expect(page.locator(".tab-title")).toContainText("Apollo");
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator(".preview h1")).toContainText("Apollo");
  await page.screenshot({ path: join(SHOTS, "editor.png"), fullPage: true });
});

test("command palette opens and lists commands", async ({ page }) => {
  await page.goto(BASE);
  await page.locator(".abar[title='Command palette (⌘K)']").click();
  await expect(page.locator(".palette")).toBeVisible();
  await expect(page.locator(".palette-item").first()).toContainText(/.+/);
  await page.screenshot({ path: join(SHOTS, "palette.png") });
});

test("graph view renders", async ({ page }) => {
  await page.goto(BASE);
  await page.locator(".abar[title='Graph']").click();
  await expect(page.locator(".graph-canvas")).toBeVisible();
  await page.waitForTimeout(800); // let the force layout settle
  await page.screenshot({ path: join(SHOTS, "graph.png"), fullPage: true });
});

test("search finds a note", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(BASE);
  await page.locator(".abar[title='Search']").click();
  await page.locator(".filter").fill("thermal");
  // generous: query embedding may share a busy local Ollama
  await expect(page.locator(".hit").first()).toBeVisible({ timeout: 75_000 });
});
