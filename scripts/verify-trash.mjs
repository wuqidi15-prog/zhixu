import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, expect } from '@playwright/test';

// Browser regression with synthetic data and ALL network requests intercepted.
const origin = 'http://127.0.0.1:18894';
const build = resolve('outputs/trash-repair-build/client');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
 for (const mobile of [false, true]) for (const scenario of ['normal', 'incomplete-delete', 'search', 'deleted-child', 'restore']) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  const now = new Date().toISOString();
  const base = { version: 1, createdAt: now, updatedAt: now, deletedAt: null };
  const list = { ...base, id: crypto.randomUUID(), name: '隔离测试', color: '#8c5efa', sortOrder: 0, archived: false };
  const task = (title, deletedAt) => ({ ...base, id: crypto.randomUUID(), title, deletedAt, note: '', listId: list.id, parentId: null, groupId: null, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, date: null, startAt: null, endAt: null, timezone: 'Asia/Shanghai', sortOrder: 0 });
  const active = task('仍在清单的测试任务', null);
  const removed = task('已删除的测试任务', now);
  const tasks = scenario === 'incomplete-delete'
   ? [active, { id: crypto.randomUUID(), version: 2, deletedAt: now }, { id: crypto.randomUUID(), version: 2, deletedAt: now }]
   : [active, scenario === 'deleted-child' || scenario === 'restore' ? { ...removed, parentId: active.id } : removed];
  const changes = [['list', list], ...tasks.map(t => ['task', t])].map(([entityType, entity], i) => ({ entityType, entityId: entity.id, entity, version: entity.version, deletedAt: entity.deletedAt, cursor: i + 1, changedAt: now }));
  let mutations = 0;
  await context.route('**/*', async route => {
   const req = route.request(), url = new URL(req.url());
   assert.equal(url.origin, origin);
   if (req.method() !== 'GET') mutations++;
   if (url.pathname.endsWith('/session/me')) return route.fulfill({ json: { authenticated: true, setupRequired: false, username: 'fixture', csrfToken: 'mock', serverTime: now } });
   if (url.pathname.endsWith('/sync/pull')) return route.fulfill({ json: { changes: changes.filter(c => c.cursor > Number(url.searchParams.get('cursor') ?? 0)), cursor: changes.length, hasMore: false } });
   if (url.pathname.endsWith('/sync/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
   if (url.pathname.endsWith('/sync/push')) {
    const { operations } = req.postDataJSON();
    assert.equal(scenario, 'restore');
    assert.equal(operations.length, 1); assert.equal(operations[0].action, 'restore');
    assert.equal(operations[0].entityId, removed.id);
    assert.equal(operations[0].entity.parentId, active.id);
    const entity = { ...operations[0].entity, version: 2, deletedAt: null };
    changes.push({ entityType: 'task', entityId: removed.id, entity, version: 2, deletedAt: null, cursor: changes.length + 1, changedAt: now });
    return route.fulfill({ json: { applied: [{ operationId: operations[0].operationId, entityType: 'task', entityId: removed.id, version: 2, entity }], conflicts: [] } });
   }
   if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
   const file = resolve(build, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
   assert.ok(file.startsWith(build + sep));
   const contentType = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html';
   try { return route.fulfill({ contentType, body: await readFile(file) }); } catch { return route.fulfill({ status: 404, body: '' }); }
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin);
  if (mobile) await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('button', { name: '回收站', exact: true }).click();
  if (mobile) await expect.poll(() => page.locator('.sidebar').evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
  await expect(page.locator('.trash-surface')).toBeVisible();
  await expect(page.locator('.trash-task-row')).toHaveCount(scenario === 'incomplete-delete' ? 2 : 1);
  if (scenario === 'search') {
   await page.getByPlaceholder('搜索任务').fill('测试任务');
   await expect(page.locator('.trash-task-title')).toHaveText('已删除的测试任务');
   await page.getByPlaceholder('搜索任务').fill('不会匹配');
   await expect(page.getByText('没有匹配的已删除任务', { exact: true })).toBeVisible();
  }
  if (scenario === 'incomplete-delete') {
   await page.locator('.trash-task-title').first().click();
   await expect(page.locator('.trash-preview')).toBeVisible();
   await expect(page.locator('.trash-preview').getByRole('button', { name: '恢复', exact: true })).toBeDisabled();
   await expect(page.locator('.trash-preview')).toContainText('内容不完整');
  }
  if (scenario === 'restore') {
   await page.getByRole('button', { name: '恢复任务：已删除的测试任务', exact: true }).click();
   await expect(page.locator('.trash-task-row')).toHaveCount(0);
   await expect.poll(() => mutations).toBe(1);
   await page.reload();
   if (mobile) await page.getByRole('button', { name: '更多', exact: true }).click();
   await page.getByRole('button', { name: '回收站', exact: true }).click();
   await expect(page.locator('.trash-task-row')).toHaveCount(0);
  }
  assert.deepEqual(errors, []); assert.equal(mutations, scenario === 'restore' ? 1 : 0);
  console.log(JSON.stringify({ mobile, scenario, errors, rows: await page.locator('.trash-task-title').allTextContents(), mutations }));
  await page.screenshot({ path: `outputs/trash-verified-${mobile ? 'mobile' : 'desktop'}-${scenario}.png`, animations: 'disabled' });
  await context.close();
 }
} finally { await browser.close(); }
