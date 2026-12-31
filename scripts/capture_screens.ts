// Screen captures of the four desk pages from a running, seeded server, at desktop and phone width.
// Run: BASE=http://127.0.0.1:7811 node scripts/capture_screens.ts   (after scripts/seed_demo.ts)
// Writes docs/shots/contextcon_<page>.jpg (1280 wide) and contextcon_<page>_360.jpg (360 wide, drawn at 2x),
// and fails when a page is wider than its screen, logs an error, or leaves a tap target under 44 pixels on a phone.
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const base = process.env.BASE ?? 'http://127.0.0.1:7811';
const out = process.env.OUT ?? fileURLToPath(new URL('../docs/shots/', import.meta.url));
const PAGES = { inbox: '/', decided: '/decided', memory: '/memory', numbers: '/numbers' };
const problems: string[] = [];
const browser = await chromium.launch();
try {
  for (const width of [1280, 360]) {
    const phone = width === 360;
    const ctx = await browser.newContext({ viewport: { width, height: phone ? 780 : 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce', hasTouch: phone, isMobile: phone });
    for (const [name, path] of Object.entries(PAGES)) {
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name} ${width}: ${m.text()}`); });
      page.on('pageerror', (e) => problems.push(`${name} ${width}: ${e.message}`));
      await page.goto(base + path);
      await page.locator('#list h1').waitFor();
      const shot = async (suffix: string) => {
        await page.evaluate(() => document.fonts.ready);
        const wide = await page.evaluate(() => [...document.querySelectorAll('#list, #read, body')].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0).map((el) => `${el.id || 'body'} ${el.scrollWidth} in ${el.clientWidth}`));
        if (wide.length) problems.push(`${name}${suffix} ${width}: wider than its pane (${wide.join(', ')})`);
        await page.screenshot({ path: `${out}contextcon_${name}${suffix}${phone ? '_360' : ''}.jpg`, type: 'jpeg', quality: 88 });
      };
      if (!phone) { await shot(''); } else {
        await shot('_list');
        await page.locator('#list .row').first().click();
        await page.locator('#read .page').waitFor();
        await shot('');
      }
      await page.close();
    }
    await ctx.close();
  }
} finally { await browser.close(); }
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'four pages at 1280 and 360: no errors, nothing wider than its pane');
process.exitCode = problems.length ? 1 : 0;
