import { chromium } from '@playwright/test';
import fs from 'node:fs';
const out = 'docs/shots/vault-desktop';
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2 });
const shots = [
  ['welcome', '/?welcome=1&demo=1'],
  ['notes-dark', '/?demo=1&view=notes'],
  ['notes-light', '/?demo=1&view=notes&theme=light'],
  ['graph-dark', '/?demo=1&view=graph'],
  ['graph-light', '/?demo=1&view=graph&theme=light'],
  ['timeline-dark', '/?demo=1&view=timeline'],
  ['inspector-dark', '/?demo=1&view=inspector'],
  ['import-dark', '/?demo=1&view=import'],
  ['settings-dark', '/?demo=1&view=settings'],
  ['command-palette', '/?demo=1&view=notes&palette=1'],
];
for (const [name, path] of shots) {
  await page.goto('http://127.0.0.1:5173' + path, { waitUntil: 'networkidle' });
  if (path.includes('theme=light')) await page.evaluate(() => localStorage.setItem('vault-theme', 'light'));
  else await page.evaluate(() => localStorage.setItem('vault-theme', 'dark'));
  await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
  await page.waitForTimeout(path.includes('graph') ? 2200 : 900);
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: false });
  console.log('shot', name);
}
await browser.close();
