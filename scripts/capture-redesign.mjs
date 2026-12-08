import { chromium } from '@playwright/test';
import fs from 'node:fs';

const pass = process.argv[2] || 'pass1';
const out = `docs/shots/redesign/${pass}`;
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const base = process.env.VAULT_UI_URL || 'http://127.0.0.1:5173';
const themes = ['dark', 'light'];
const screens = [
  ['welcome', '/?welcome=1&demo=1'],
  ['notes', '/?demo=1&view=notes'],
  ['graph-neural', '/?demo=1&view=graph'],
  ['graph-local', '/?demo=1&view=graph'],
  ['timeline', '/?demo=1&view=timeline'],
  ['inspector', '/?demo=1&view=inspector'],
  ['import', '/?demo=1&view=import'],
  ['settings', '/?demo=1&view=settings'],
  ['command-palette', '/?demo=1&view=notes&palette=1'],
];

for (const theme of themes) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  for (const [name, path] of screens) {
    await page.goto(`${base}${path}&theme=${theme}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(name.startsWith('graph') ? 4200 : 750);
    if (name === 'graph-local') {
      const local = page.locator('.segmented-control button', { hasText: 'Local' });
      if (await local.count()) await local.click();
      await page.waitForTimeout(1100);
    }
    if (name === 'inspector') {
      await page.locator('.question-box textarea').fill('Who owns Apollo thermal work?');
      await page.getByRole('button', { name: /^Recall$/ }).click();
      await page.waitForTimeout(500);
    }
    if (name === 'import') {
      await page.locator('.path-picker input').nth(0).fill('/Volumes/Archive/Obsidian Vault');
      await page.locator('.path-picker input').nth(1).fill('/Users/demo/VAULT Memory');
      await page.getByRole('button', { name: /Dry-run preview/ }).click();
      await page.waitForTimeout(450);
    }
    await page.screenshot({ path: `${out}/${name}-${theme}.png` });
    console.log(pass, `${name}-${theme}`);
  }
  await page.close();
}
await browser.close();
