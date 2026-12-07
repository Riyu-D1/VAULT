import { chromium } from '@playwright/test';
import fs from 'node:fs';
const pass = process.argv[2] || 'pass1';
const out = `docs/shots/redesign/${pass}`;
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2 });
const shots = [
 ['welcome','/?welcome=1&demo=1&theme=dark','dark'], ['notes','/?demo=1&view=notes&theme=dark','dark'], ['notes-light','/?demo=1&view=notes&theme=light','light'],
 ['graph','/?demo=1&view=graph&theme=dark','dark'],
 ['graph-local','/?demo=1&view=graph&theme=dark','dark'], ['timeline','/?demo=1&view=timeline&theme=dark','dark'], ['inspector','/?demo=1&view=inspector&theme=dark','dark'],
 ['import','/?demo=1&view=import&theme=dark','dark'], ['settings','/?demo=1&view=settings&theme=dark','dark'], ['command-palette','/?demo=1&view=notes&palette=1&theme=dark','dark']
];
for (const [name,path,theme] of shots) {
 await page.addInitScript((t)=>localStorage.setItem('vault-theme',t),theme);
 await page.goto('http://127.0.0.1:5173'+path,{waitUntil:'networkidle'});
 await page.waitForTimeout(path.includes('graph')?3600:650);
 if (name === 'graph-local') { const b=page.locator('.segmented-control button').nth(1); if(await b.count()) await b.click(); await page.waitForTimeout(900); }
 await page.screenshot({path:`${out}/${name}.png`});
 console.log(pass,name);
}
await browser.close();
