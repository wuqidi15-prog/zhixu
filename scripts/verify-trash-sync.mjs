import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

// Real compiled API + two browser databases, but a brand-new disposable account
// and directory. No request is allowed to reach the user's service on 8787.
const fixtureDir = mkdtempSync(join(tmpdir(), 'zhixu-trash-sync-'));
const origin = 'http://127.0.0.1:18896';
const server = spawn(process.execPath, [resolve('outputs/trash-repair-build/server/index.js')], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, HOST: '127.0.0.1', PORT: '18896', DATA_DIR: fixtureDir, LOG_DIR: join(fixtureDir, 'logs'), NODE_ENV: 'development', APP_ORIGIN: origin, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' }
});
let logs = ''; server.stdout.on('data', data => logs += data); server.stderr.on('data', data => logs += data);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  for (const context of [desktop, mobile]) await context.route('**/*', route => {
    assert.equal(new URL(route.request().url()).origin, origin); return route.continue();
  });
  await expect.poll(async () => { try { return (await desktop.request.get(origin + '/api/v1/health')).ok(); } catch { return false; } }, { timeout: 15000 }).toBe(true);
  const credentials = { username: 'trash-fixture', password: 'isolated-trash-only-123' };
  const setup = await desktop.request.post(origin + '/api/v1/session/setup', { data: credentials }); assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const login = await mobile.request.post(origin + '/api/v1/session/login', { data: credentials }); assert.equal(login.status(), 200);
  const stamp = new Date().toISOString();
  const base = () => ({ id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null });
  const list = { ...base(), name: '隔离验收', color: '#8c5efa', sortOrder: 0, archived: false };
  const task = title => ({ ...base(), title, note: '两端都必须保留这段备注', listId: list.id, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, timezone: 'Asia/Shanghai', sortOrder: 0 });
  const parent = task('正常父任务'), child = { ...task('待恢复子任务'), parentId: parent.id };
  async function push(operations) {
    const result = await desktop.request.post(origin + '/api/v1/sync/push', { headers: { 'X-CSRF-Token': csrfToken }, data: { operations } });
    assert.equal(result.status(), 200); const body = await result.json(); assert.deepEqual(body.conflicts, []); return body;
  }
  const op = (entityType, entity, action = 'upsert', baseVersion = 0) => ({ operationId: crypto.randomUUID(), deviceId: 'desktop-fixture', entityType, entityId: entity.id, action, baseVersion, entity });
  await push([op('list', list), op('task', parent), op('task', child)]);
  await push([op('task', child, 'delete', 1)]);
  const result = await (await mobile.request.get(origin + '/api/v1/sync/pull?trashSnapshot=1')).json();
  assert.equal(result.trash.retained[0].entity.note, child.note);
  assert.equal(result.trash.retained[0].entity.parentId, parent.id);
  const errors = [], pc = await desktop.newPage(), phone = await mobile.newPage();
  for (const page of [pc, phone]) page.on('pageerror', error => errors.push(error.message));
  await pc.goto(origin); await pc.getByRole('button', { name: '回收站', exact: true }).click();
  await expect(pc.locator('.trash-task-title')).toHaveText(child.title);
  await phone.goto(origin); await phone.getByRole('button', { name: '更多', exact: true }).click();
  await phone.getByRole('button', { name: '回收站', exact: true }).click();
  await expect(phone.locator('.trash-task-title')).toHaveText(child.title);
  await phone.getByRole('button', { name: `恢复任务：${child.title}`, exact: true }).click();
  await expect(phone.locator('.trash-task-row')).toHaveCount(0);
  // SSE must update the other device without a manual refresh.
  await expect(pc.locator('.trash-task-row')).toHaveCount(0, { timeout: 15000 });
  const changes = (await (await desktop.request.get(origin + '/api/v1/sync/pull')).json()).changes;
  const restored = changes.filter(c => c.entityId === child.id).at(-1);
  assert.equal(restored.deletedAt, null); assert.equal(restored.entity.note, child.note); assert.equal(restored.entity.parentId, parent.id);
  assert.equal(changes.filter(c => c.entityId === parent.id).length, 1, 'parent was never edited/deleted');
  await pc.reload(); await pc.getByRole('button', { name: '回收站', exact: true }).click(); await expect(pc.locator('.trash-task-row')).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, tests: ['real API delete payload', 'new mobile client receives child trash', 'mobile restores child', 'desktop receives realtime restore', 'note and parent unchanged', 'reload retains restored state'], liveDataTouched: false }));
} catch (error) {
  console.error(logs.slice(-2500)); throw error;
} finally {
  await browser.close(); server.kill();
}
