import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, expect } from '@playwright/test';

const origin = 'http://127.0.0.1:18893';
const build = resolve(process.argv[2] ?? 'outputs/popover-resize-build');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
 for (const [width, height, theme] of [[1440, 1000, 'dark'], [1440, 1800, 'light'], [900, 700, 'dark'], [390, 844, 'dark']]) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block', timezoneId: 'Asia/Shanghai' });
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const base = { createdAt: stamp, updatedAt: stamp, version: 1, deletedAt: null };
  const list = { ...base, id: crypto.randomUUID(), name: '隔离测试', color: '#8c5efa', sortOrder: 0, archived: false };
  const task = { ...base, id: crypto.randomUUID(), title: '调整窗口测试', note: '备注保持不变', listId: list.id, parentId: null, groupId: null, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, date, startAt: null, endAt: null, timezone: 'Asia/Shanghai', sortOrder: 0, reminder: null };
  const changes = [['list', list], ['task', task]].map(([entityType, entity], i) => ({ entityType, entityId: entity.id, entity, version: 1, cursor: i + 1, changedAt: stamp }));
  let mutations = 0;
  await context.route('**/*', async route => {
   const req = route.request(), url = new URL(req.url());
   assert.equal(url.origin, origin);
   if (req.method() !== 'GET') mutations++;
   if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { authenticated: true, setupRequired: false, username: 'fixture', csrfToken: 'mock', serverTime: stamp } });
   if (url.pathname.endsWith('/sync/pull')) return route.fulfill({ json: { changes: changes.filter(c => c.cursor > Number(url.searchParams.get('cursor') ?? 0)), cursor: changes.length, hasMore: false } });
   if (url.pathname.endsWith('/sync/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': isolated\n\n' });
   if (url.pathname.endsWith('/attachments')) return route.fulfill({ json: [] });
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
  await page.locator(width > 760 ? '.calendar-event' : '.mobile-day-task').filter({ hasText: task.title }).click();
  const popup = page.locator('.calendar-popover');
  await expect(popup).toBeVisible();
  const grip = popup.locator('.calendar-resize-handle');
  if (width > 760) {
   await expect(grip).toBeVisible();
   await expect(grip).toHaveCSS('cursor', 'nwse-resize');
   await expect(grip.locator('svg')).toBeVisible();
   const popupBox = await popup.boundingBox(), gripBox = await grip.boundingBox();
   assert.ok(gripBox.x >= popupBox.x && gripBox.x + gripBox.width <= popupBox.x + popupBox.width);
   assert.ok(gripBox.y >= popupBox.y && gripBox.y + gripBox.height <= popupBox.y + popupBox.height);
   const more = popup.getByRole('button', { name: '更多操作', exact: true });
   await more.click();
   await expect(page.getByRole('menu', { name: '更多操作', exact: true })).toBeVisible();
   await more.click();
   async function drag(dx, dy) {
    const box = await grip.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 15 });
    await page.mouse.up();
   }
   const initial = await popup.boundingBox();
   await drag(100, 90);
   const grown = await popup.boundingBox();
   assert.ok(Math.abs(grown.width - Math.min(initial.width + 100, width - initial.x - 24)) < 2, JSON.stringify({ initial, grown }));
   assert.ok(Math.abs(grown.height - Math.min(initial.height + 90, height - initial.y - 24)) < 2);
   assert.equal(grown.x, initial.x); assert.equal(grown.y, initial.y);
   await drag(-60, -50);
   const smaller = await popup.boundingBox();
   assert.ok(Math.abs(smaller.width - (grown.width - 60)) < 2);
   assert.ok(Math.abs(smaller.height - (grown.height - 50)) < 2);
   await popup.screenshot({ path: `outputs/popover-resize-${width}-${height}-${theme}.png` });
   await drag(2000, 2000);
   const max = await popup.boundingBox();
   assert.ok(max.x + max.width <= width - 23); assert.ok(max.y + max.height <= height - 23);
   if (height === 1800) assert.ok(max.height > 720, 'No obsolete 720px ceiling');
   await drag(-2000, -2000);
   const min = await popup.boundingBox();
   assert.equal(min.width, 360); assert.equal(min.height, 320);
   await page.mouse.move(100, 100);
   assert.deepEqual(await popup.boundingBox(), min, 'Pointer release ends resize');
  } else {
   await expect(grip).toBeHidden();
   const box = await popup.boundingBox();
   assert.ok(box.x >= 0 && box.x + box.width <= width);
  }
  await expect(popup.getByText(task.note, { exact: true })).toBeVisible();
  assert.equal(mutations, 0); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ width, height, theme, resizeVerified: width > 760, mobileLayoutPreserved: width <= 760, mutations }));
  await context.close();
 }
} finally { await browser.close(); }
