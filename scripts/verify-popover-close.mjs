import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:18891';
const build = resolve('outputs/popover-close-build');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
 for (const theme of ['dark', 'light']) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', timezoneId: 'Asia/Shanghai' });
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const base = { createdAt: stamp, updatedAt: stamp, version: 1, deletedAt: null };
  const list = { ...base, id: crypto.randomUUID(), name: '隔离测试', color: '#8c5efa', sortOrder: 0, archived: false };
  const tasks = Array.from({ length: 14 }, (_, i) => ({ ...base, id: crypto.randomUUID(), title: `日历任务 ${i + 1}`, note: '', listId: list.id, parentId: null, groupId: null, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, date, startAt: null, endAt: null, timezone: 'Asia/Shanghai', sortOrder: i, reminder: null }));
  const changes = [['list', list], ...tasks.map(task => ['task', task])].map(([entityType, entity], i) => ({ entityType, entityId: entity.id, entity, version: 1, cursor: i + 1, changedAt: stamp }));
  let mutations = 0;
  await context.route('**/*', async route => {
   const req = route.request(), url = new URL(req.url());
   assert.equal(url.origin, origin);
   if (req.method() !== 'GET') mutations++;
   if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { authenticated: true, setupRequired: false, username: 'fixture', csrfToken: 'mock', serverTime: stamp } });
   if (url.pathname.endsWith('/sync/pull')) return route.fulfill({ json: { changes: changes.filter(c => c.cursor > Number(url.searchParams.get('cursor') ?? 0)), cursor: changes.length, hasMore: false } });
   if (url.pathname.endsWith('/sync/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': isolated\n\n' });
   if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
   const path = resolve(build, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
   assert.ok(path.startsWith(build + sep));
   const contentType = path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : path.endsWith('.png') ? 'image/png' : path.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html';
   try { return await route.fulfill({ contentType, body: await readFile(path) }); }
   catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
  const more = page.locator(`[data-date="${date}"] .fc-daygrid-more-link`);
  await more.click();
  const popover = page.locator('.fc-more-popover');
  await expect(popover).toBeVisible();
  const close = popover.locator('.fc-popover-close');
  await expect(close).toHaveCSS('width', '28px');
  const bars = await close.evaluate(el => ['::before', '::after'].map(pseudo => {
   const style = getComputedStyle(el, pseudo); return { content: style.content, width: style.width, height: style.height, transform: style.transform };
  }));
  for (const bar of bars) { assert.equal(bar.content, '""'); assert.equal(bar.width, '14px'); assert.equal(bar.height, '1.5px'); }
  assert.notEqual(bars[0].transform, bars[1].transform);
  await popover.screenshot({ path: `outputs/popover-close-${theme}.png` });
  await close.hover();
  await popover.screenshot({ path: `outputs/popover-close-${theme}-hover.png` });
  await close.click(); await expect(popover).toHaveCount(0);
  await more.click(); await expect(popover).toBeVisible();
  assert.equal(mutations, 0); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ theme, crossWithoutFontGlyph: true, closesAndReopens: true, realDataChanged: false }));
  await context.close();
 }
} finally { await browser.close(); }
