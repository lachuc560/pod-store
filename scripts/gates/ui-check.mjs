#!/usr/bin/env node
// Rendered-page checks. Agents must not edit this file.
// Usage: node scripts/gates/ui-check.mjs <stage>
// Resolves playwright from apps/storefront so the root needs no dependency.
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(resolve(root, 'apps/storefront/package.json'));
let chromium;
try {
  ({ chromium } = require('@playwright/test'));
} catch {
  console.log('FAIL  @playwright/test is not installed in apps/storefront');
  process.exit(1);
}

const stage = Number(process.argv[2] || 3);
const base = process.env.STOREFRONT_URL || 'http://localhost:58000';
const widths = [320, 390, 1280];

// page: path, minimum product cards expected, selectors that must exist
const pages = [
  { path: '/', cards: 5, must: ['[data-testid="site-search"]', '[data-testid="site-header"]', '[data-testid="site-footer"]', 'h1'] },
  { path: '/shop/mug', cards: 3, must: ['[data-testid="filter-open"], [data-testid="filter-panel"]', '[data-testid="sort"]', 'h1'] },
  { path: '/search?q=mom', cards: 3, must: ['h1'] },
  { path: '/search?q=zzzzqqqq', cards: 0, must: ['[data-testid="zero-results"]', '[data-testid="zero-popular-searches"]'] },
  { path: '/dev/ui', cards: 0, must: ['button'] },
];
if (stage >= 4) {
  pages.push({ path: '@product', cards: 0, must: ['[data-testid="add-to-cart"]', '[data-testid="delivery-estimate"]', 'pod-personalizer', 'h1'] });
  pages.push({ path: '/cart', cards: 0, must: ['h1'] });
}
if (stage >= 5) pages.push({ path: '/track-order', cards: 0, must: ['form', 'h1'] });
if (stage >= 5) pages.push({ path: '/checkout', cards: 0, must: ['h1'] });

const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
let failed = 0;
const bad = (m) => { console.log('FAIL  ' + m); failed++; };
const ok = (m) => console.log('PASS  ' + m);

const browser = await chromium.launch();
try {
  let productPath = null;
  for (const width of widths) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    for (const spec of pages) {
      let path = spec.path;
      if (path === '@product') {
        if (!productPath) {
          await page.goto(base + '/shop/ornament', { waitUntil: 'networkidle' });
          productPath = await page.locator('[data-testid="product-card"] a').first().getAttribute('href');
        }
        if (!productPath) { bad(`${width}px no product link found on /shop/ornament`); continue; }
        path = productPath;
        if (!/-p[a-z0-9_]+$/i.test(path.split('?')[0])) bad(`product URL shape is ${path}, expected /<slug>-p<id>`);
      }
      errors.length = 0;
      const label = `${width}px ${path}`;
      let res;
      try {
        res = await page.goto(base + path, { waitUntil: 'networkidle', timeout: 45000 });
      } catch (e) { bad(`${label} did not load: ${String(e).slice(0, 120)}`); continue; }
      if (!res || res.status() !== 200) { bad(`${label} HTTP ${res && res.status()}`); continue; }
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const imgs = [...document.querySelectorAll('img')];
        const small = [...document.querySelectorAll('a, button, [role="button"], input:not([type=hidden])')]
          .filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && (r.height < 24 || r.width < 24) && s.display !== 'inline'; })
          .slice(0, 5).map((el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40));
        return {
          overflow: de.scrollWidth - de.clientWidth,
          selects: document.querySelectorAll('select').length,
          cards: document.querySelectorAll('[data-testid="product-card"]').length,
          text: document.body.innerText,
          h1: document.querySelectorAll('h1').length,
          imgNoSize: imgs.filter((i) => !i.getAttribute('width') || !i.getAttribute('height')).length,
          imgNoAlt: imgs.filter((i) => i.getAttribute('alt') === null).length,
          imgBroken: imgs.filter((i) => i.complete && i.naturalWidth === 0).length,
          unlabelled: [...document.querySelectorAll('button, a')].filter((el) => !(el.textContent || '').trim() && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby') && !el.querySelector('img[alt]:not([alt=""])')).length,
          small,
          fields: [...document.querySelectorAll('input:not([type=hidden]), textarea')].filter((el) => !el.labels?.length && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby')).length,
        };
      });
      const problems = [];
      if (m.overflow > 1) problems.push(`horizontal overflow ${m.overflow}px`);
      if (m.selects) problems.push(`${m.selects} native select`);
      if (m.cards < spec.cards) problems.push(`${m.cards} product cards, need ${spec.cards}`);
      if (emoji.test(m.text)) problems.push('emoji in page text');
      if (/—/.test(m.text)) problems.push('em-dash in page text');
      if (/lorem ipsum/i.test(m.text)) problems.push('lorem ipsum');
      if (m.h1 !== 1 && spec.path !== '/dev/ui') problems.push(`${m.h1} h1 elements`);
      if (m.imgNoSize) problems.push(`${m.imgNoSize} images without width/height`);
      if (m.imgNoAlt) problems.push(`${m.imgNoAlt} images without alt`);
      if (m.imgBroken) problems.push(`${m.imgBroken} broken images`);
      if (m.unlabelled) problems.push(`${m.unlabelled} links or buttons with no accessible name`);
      if (m.fields) problems.push(`${m.fields} inputs without a label`);
      if (m.small.length && spec.path !== '/dev/ui') problems.push(`tap targets under 24px: ${m.small.join(' | ')}`);
      for (const sel of spec.must) if (!(await page.locator(sel).count())) problems.push(`missing ${sel}`);
      const realErrors = errors.filter((e) => !/favicon/i.test(e));
      if (realErrors.length) problems.push(`console errors: ${realErrors[0].slice(0, 140)}`);
      if (problems.length) bad(`${label}: ${problems.join('; ')}`); else ok(label);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}
console.log(failed ? `UI CHECK: FAIL (${failed})` : 'UI CHECK: PASS');
process.exit(failed ? 1 : 0);
