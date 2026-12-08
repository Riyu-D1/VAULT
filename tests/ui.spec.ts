import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.ENGRAM_UI_URL ?? "http://localhost:7123";
const SHOTS = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "shots", "vault-desktop");

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));

async function openView(page: Page, view: string, theme: "dark" | "light" = "dark") {
  await page.goto(`${BASE}/?view=${view}&theme=${theme}`);
  await expect(page.getByTestId("app-shell")).toBeVisible();
}

test("notes screen: file tree, live-preview editor, backlinks", async ({ page }) => {
  await openView(page, "notes");
  await page.locator(".file-row", { hasText: "Apollo" }).first().click();
  await expect(page.locator(".editor-topbar h1")).toContainText("Apollo");
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator(".cm-live-h1").first()).toContainText("Apollo");
  await expect(page.locator(".cm-frontmatter-widget")).toBeVisible();
  await expect(page.locator(".inspector-scroll")).toContainText(/Backlinks/i);
  await page.screenshot({ path: join(SHOTS, "test-notes.png") });
});

test("notes light theme remains legible", async ({ page }) => {
  await openView(page, "notes", "light");
  await page.locator(".file-row", { hasText: "Apollo" }).first().click();
  await expect(page.locator(".app-shell.light")).toBeVisible();
  await expect(page.locator(".live-editor-host")).toBeVisible();
  await page.screenshot({ path: join(SHOTS, "test-notes-light.png") });
});

test("command palette opens and hybrid search returns evidence", async ({ page }) => {
  await openView(page, "notes");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+K" : "Control+K");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await page.locator("[cmdk-input]").fill("thermal");
  await expect(page.locator(".command-hit").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".hit-snippet").first()).toContainText(/thermal|Alice|Apollo/i);
  await page.screenshot({ path: join(SHOTS, "test-command-palette.png") });
});

test("graph screen renders WebGL canvas, filters, focus controls, and time slider", async ({ page }) => {
  await openView(page, "graph");
  await expect(page.getByTestId("graph-screen")).toBeVisible();
  await expect(page.locator(".graph-stage canvas").first()).toBeVisible();
  await expect(page.locator(".time-slider")).toBeVisible();
  await expect(page.locator(".cluster-chips")).toContainText(/People|Projects|All/);
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(SHOTS, "test-graph.png") });
});

test("graph light theme renders", async ({ page }) => {
  await openView(page, "graph", "light");
  await expect(page.locator(".app-shell.light")).toBeVisible();
  await page.locator(".segmented-control button", { hasText: "Local" }).click();
  await expect(page.locator(".graph-stage canvas").first()).toBeVisible();
  await page.screenshot({ path: join(SHOTS, "test-graph-light.png") });
});

test("timeline screen groups dated facts and opens evidence", async ({ page }) => {
  await openView(page, "timeline");
  await expect(page.getByTestId("timeline-screen")).toBeVisible();
  await expect(page.locator(".timeline-card").first()).toBeVisible();
  await expect(page.locator(".timeline-cards").first()).toContainText(/Alice|Apollo|thermal|budget/i);
  await page.screenshot({ path: join(SHOTS, "test-timeline.png") });
});

test("memory inspector recalls with channel explanations and fact ledger", async ({ page }) => {
  await openView(page, "inspector");
  await expect(page.getByTestId("inspector-screen")).toBeVisible();
  await page.locator(".question-box textarea").fill("Who owns Apollo thermal work?");
  await page.getByRole("button", { name: /^Recall$/ }).click();
  await expect(page.locator(".recall-output pre")).toContainText(/Apollo|Alice|thermal/i, { timeout: 15_000 });
  await expect(page.locator(".why-card").first()).toBeVisible();
  await expect(page.locator(".channel-votes").first()).toContainText(/lexical|semantic|title|graph|temporal|facts|words|meaning|links|time/i);
  await expect(page.locator(".fact-list")).toContainText(/Alice|Apollo/i);
  await page.screenshot({ path: join(SHOTS, "test-inspector.png") });
});

test("import and settings screens expose dry-run and local-first controls", async ({ page }) => {
  await openView(page, "import");
  await expect(page.getByTestId("import-screen")).toBeVisible();
  await expect(page.locator(".import-form-panel")).toContainText(/Dry-run|Idempotency/i);
  await page.screenshot({ path: join(SHOTS, "test-import.png") });
  await openView(page, "settings");
  await expect(page.getByTestId("settings-screen")).toBeVisible();
  await expect(page.locator(".settings-grid")).toContainText(/Memory folder|External-drive snapshots/i);
  await page.screenshot({ path: join(SHOTS, "test-settings.png") });
});
