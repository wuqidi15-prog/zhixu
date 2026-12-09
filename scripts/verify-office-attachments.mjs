import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, expect } from '@playwright/test';

// Real API, but a new temporary database/account, never port 8787 or live data.
const temp = mkdtempSync(join(tmpdir(), 'zhixu-office-test-'));
const origin = 'http://127.0.0.1:18892';
const build = resolve(process.env.ATTACHMENT_TEST_BUILD ?? 'dist/client');
const pdfMode = process.argv.includes('--pdf');
// Serve staged PDF builds through Fastify itself so its CSP and service worker
// both apply. The PDF viewer cannot be validated with intercepted HTML responses.
const runtimePrefix = resolve('outputs', 'attachment-runtime-');
const runtime = pdfMode ? mkdtempSync(runtimePrefix) : null;
if (runtime) {
 cpSync('src/server', join(runtime, 'server'), { recursive: true });
 cpSync('src/shared', join(runtime, 'shared'), { recursive: true });
 cpSync(build, join(runtime, 'client'), { recursive: true });
}
const server = spawn(process.execPath, ['--import', 'tsx', runtime ? join(runtime, 'server/index.ts') : 'src/server/index.ts'], {
 cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
 env: { ...process.env, HOST: '127.0.0.1', PORT: '18892', DATA_DIR: temp, LOG_DIR: join(temp, 'logs'), NODE_ENV: 'development', APP_ORIGIN: origin, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' }
});
let logs = ''; server.stdout.on('data', data => logs += data); server.stderr.on('data', data => logs += data);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function routes(context) {
 if (pdfMode) return;
 await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if ((url.protocol === 'blob:' && url.origin === origin) || ['data:', 'about:', 'chrome-extension:', 'chrome:'].includes(url.protocol)) return route.continue();
  assert.equal(url.origin, origin);
  if (url.pathname.startsWith('/api/')) return route.continue();
  const file = resolve(build, url.pathname === '/' ? 'index.html' : url.pathname.slice(1)); assert.ok(file.startsWith(build + sep));
  const contentType = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : file.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html';
  try { return route.fulfill({ body: readFileSync(file), contentType }); } catch { return route.fulfill({ status: 404, body: '' }); }
 });
}
try {
 const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: pdfMode ? 'allow' : 'block', timezoneId: 'Asia/Shanghai', acceptDownloads: true });
 await expect.poll(async () => { try { return (await context.request.get(origin + '/api/v1/health')).ok(); } catch { return false; } }, { timeout: 15000 }).toBe(true);
 const setup = await context.request.post(origin + '/api/v1/session/setup', { data: { username: 'office-test', password: 'isolated-office-only-123' } }); assert.equal(setup.status(), 200);
 const { csrfToken } = await setup.json();
 const stamp = new Date().toISOString(), date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
 const base = () => ({ id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null });
 const list = { ...base(), name: '测试清单', color: '#8c5efa', sortOrder: 0, archived: false };
 const task = { ...base(), title: '附件测试日程', note: 'richhtml:<div>原有备注不能丢失</div><div>这一行：后文</div><div>下面一行</div>', listId: list.id, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, date, timezone: 'Asia/Shanghai', sortOrder: 1000 };
 const push = await context.request.post(origin + '/api/v1/sync/push', { headers: { 'X-CSRF-Token': csrfToken }, data: { operations: [['list', list], ['task', task]].map(([entityType, entity]) => ({ operationId: crypto.randomUUID(), deviceId: 'office-fixture', entityType, entityId: entity.id, action: 'upsert', baseVersion: 0, entity })) } }); assert.equal(push.status(), 200);
 await routes(context); const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message));
 await page.goto(origin); await page.locator('.calendar-event').getByText(task.title, { exact: true }).click();
 const panel = page.locator('.detail-panel'), input = panel.locator('.task-file-input');
 await panel.locator('.rich-note-editor').evaluate(el => {
  el.focus(); const range = document.createRange(); range.setStart(el.children[1].firstChild, 4); range.collapse(true);
  getSelection().removeAllRanges(); getSelection().addRange(range); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
 });
 await expect(panel.locator('.calendar-image-upload')).toHaveCount(1);
 await expect(panel.locator('input[type=file]')).toHaveCount(1);
 if (process.argv.includes('--pdf')) {
  const { verifyPdfAttachments } = await import('./verify-pdf-attachments.mjs');
  await verifyPdfAttachments({ browser, context, page, panel, input, routes, origin, task, errors });
 } else {
 const chooserPromise = page.waitForEvent('filechooser'); await page.getByRole('button', { name: '添加图片或附件', exact: true }).click();
 await (await chooserPromise).setFiles({ name: '报告.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('isolated document bytes') });
 await expect(panel.locator('[data-inline-file-id]')).toContainText('报告.docx');
 assert.equal(await panel.locator('.rich-note-editor').evaluate(el => {
  const line = el.children[1]; return line.firstChild.textContent === '这一行：' && line.lastChild.textContent === '后文' && !!line.querySelector('[data-inline-file-id]');
 }), true, 'Word card inserted on the chosen line between surrounding text');
 await expect(panel.locator('.attachment-list a')).toHaveCount(0);
 await expect(page.getByRole('button', { name: '添加图片或附件', exact: true })).toBeEnabled();
 const transfer = await page.evaluateHandle(() => { const d = new DataTransfer(); for (const name of ['预算.xlsx', '旧文档.doc', '旧表.xls']) d.items.add(new File(['office fixture: ' + name], name, { type: '' })); return d; });
 await panel.locator('.rich-note-editor').dispatchEvent('dragover', { dataTransfer: transfer });
 await expect(panel.locator('.attachment-drop-hint')).toBeVisible();
 await panel.locator('.rich-note-editor').dispatchEvent('drop', { dataTransfer: transfer });
 await expect(panel.locator('[data-inline-file-id] a')).toHaveCount(4);
 await expect(panel.locator('.rich-note-editor')).toContainText('原有备注不能丢失');
 const stored = await (await context.request.get(origin + '/api/v1/attachments?taskId=' + task.id)).json(); assert.equal(stored.length, 4);
 for (const attachment of stored) {
  const download = await context.request.get(origin + '/api/v1/attachments/' + attachment.id);
  assert.match(download.headers()['content-disposition'], /^attachment;/);
  assert.equal((await download.body()).toString(), attachment.originalName === '报告.docx' ? 'isolated document bytes' : 'office fixture: ' + attachment.originalName);
 }
 const anonymous = await browser.newContext();
 const officeTickets = [];
 for (const attachment of stored) {
  const endpoint = origin + '/api/v1/attachments/' + attachment.id + '/open-office';
  assert.equal((await anonymous.request.post(endpoint, { data: {} })).status(), 401);
  assert.equal((await context.request.post(endpoint, { data: {} })).status(), 403);
  const issued = await context.request.post(endpoint, { headers: { 'X-CSRF-Token': csrfToken }, data: {} });
  assert.equal(issued.status(), 200);
  const ticket = await issued.json(); officeTickets.push(ticket);
  assert.equal(ticket.application, /\.xlsx?$/i.test(attachment.originalName) ? 'excel' : 'word');
  const opened = await anonymous.request.get(origin + ticket.path);
  assert.equal(opened.status(), 200); assert.match(opened.headers()['content-disposition'], /^inline;/);
  assert.equal(opened.headers()['cache-control'], 'private, no-store');
  assert.equal((await anonymous.request.head(origin + ticket.path)).status(), 200);
  assert.deepEqual(await opened.body(), await (await context.request.get(origin + '/api/v1/attachments/' + attachment.id)).body());
  assert.equal((await anonymous.request.get(origin + ticket.path.split('?')[0])).status(), 401);
  assert.equal((await anonymous.request.get(origin + ticket.path.replace(attachment.id, crypto.randomUUID()))).status(), 401);
 }
 let downloads = 0;
 for (const [name, scheme] of [['报告.docx', 'ms-word'], ['预算.xlsx', 'ms-excel']]) {
  // Fixture names are discovered from the uploaded files for the Excel case.
  const filename = scheme === 'ms-excel' ? stored.find(item => /\.xlsx$/i.test(item.originalName)).originalName : name;
  // The browser's external-app prompt can swallow the next click in that tab.
  const launchPage = await context.newPage(); launchPage.on('download', () => downloads++);
  await launchPage.goto(origin); await launchPage.locator('.calendar-event').getByText(task.title, { exact: true }).click();
  const cdp = await context.newCDPSession(launchPage); await cdp.send('Page.enable');
  const launches = []; cdp.on('Page.frameRequestedNavigation', event => { if (event.url.startsWith('ms-')) launches.push(event.url); });
  await launchPage.locator('[data-inline-file-id] a').filter({ hasText: filename }).click();
  await expect(launchPage.locator('.office-open-status a')).toHaveAttribute('href', new RegExp('^' + scheme + ':ofv\\|u\\|'));
  await expect.poll(() => launches.some(url => url.startsWith(scheme + ':ofv|u|'))).toBe(true);
  await launchPage.close();
 }
 assert.equal(downloads, 0);
 await input.setInputFiles({ name: '超大.xlsx', mimeType: '', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
 await expect(panel.getByRole('alert')).toContainText('20 MB');
 await input.setInputFiles({ name: '程序.exe', mimeType: '', buffer: Buffer.from('invalid') });
 await expect(panel.getByRole('alert')).toContainText('仅支持');
 assert.equal((await (await context.request.get(origin + '/api/v1/attachments?taskId=' + task.id)).json()).length, 4);
 // A network failure must not pretend the file was saved. Retrying the same file works.
 await page.route('**/api/v1/attachments', route => route.request().method() === 'POST' ? route.abort('failed') : route.fallback());
 await input.setInputFiles({ name: '重试.doc', mimeType: '', buffer: Buffer.from('retry') });
 await expect(panel.getByRole('alert')).toBeVisible(); await expect(page.getByRole('button', { name: '添加图片或附件', exact: true })).toBeEnabled();
 await page.unroute('**/api/v1/attachments');
 await input.setInputFiles([
  { name: '重试.doc', mimeType: '', buffer: Buffer.from('retry') },
  { name: 'pixel.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=', 'base64') }
 ]);
 await expect(panel.locator('[data-inline-file-id] a')).toHaveCount(5);
 // A mixed selection through the single icon still inserts images inline.
 await expect(panel.locator('.rich-note-editor img')).toHaveCount(1);
 await page.locator('.detail-title').click();
 await page.screenshot({ path: 'outputs/office-attachments-desktop.png' });
 for (const width of [390, 320]) {
  const phone = await browser.newContext({ viewport: { width, height: 900 }, isMobile: true, hasTouch: true, timezoneId: 'Asia/Shanghai', serviceWorkers: 'block', storageState: await context.storageState() });
  await routes(phone); const mobile = await phone.newPage(); mobile.on('pageerror', error => errors.push(error.message));
  if (process.env.ATTACHMENT_TEST_TRACE) mobile.on('response', async response => {
   if (!response.url().endsWith('/sync/push')) return;
   const op = response.request().postDataJSON().operations[0], reply = await response.json();
   console.log('isolated mobile sync', { base: op.baseVersion, cards: op.entity?.note?.match(/data-inline-file-id/g)?.length, applied: reply.applied.map(x => x.version), conflicts:reply.conflicts.map(x => x.serverVersion) });
  });
  await mobile.goto(origin); await mobile.locator('.mobile-day-task').getByText(task.title, { exact: true }).tap();
  await expect(mobile.locator('[data-inline-file-id] a')).toHaveCount(5);
  await expect(mobile.locator('.rich-note-editor > div').nth(1).locator('[data-inline-file-id]').first()).toContainText('报告.docx');
  const button = mobile.getByRole('button', { name: '添加图片或附件', exact: true }); await expect(button).toBeInViewport();
  await expect(mobile.locator('.rich-note-editor img')).toHaveCount(1);
  assert.equal(await button.evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.calendar-popover-tools').getBoundingClientRect(); return a.left >= 0 && b.right <= innerWidth; }), true);
  await mobile.locator('.task-file-input').setInputFiles({ name: `手机-${width}.xlsx`, mimeType: '', buffer: Buffer.from('mobile fixture') });
  await expect(mobile.locator('[data-inline-file-id]').last()).toContainText(`手机-${width}.xlsx`);
  await expect(button).toBeEnabled();
  await mobile.getByRole('button', { name: `删除附件 手机-${width}.xlsx`, exact: true }).tap();
  await expect(mobile.locator('[data-inline-file-id] a')).toHaveCount(5);
  await mobile.screenshot({ path: `outputs/office-attachments-${width}.png` });
  await mobile.getByRole('button', { name: '保存并关闭任务详情', exact: true }).click({ position: { x: 2, y: 2 } });
  await expect(mobile.locator('.calendar-popover')).toHaveCount(0);
  await expect.poll(async () => {
   const response = await context.request.get(origin + '/api/v1/sync/pull?cursor=0');
   const data = await response.json();
   const latest = data.changes.filter(item => item.entityId === task.id).at(-1)?.entity;
   return latest?.note.includes(`手机-${width}.xlsx`);
  }).toBe(false);
  await phone.close();
 }
 const reopenContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', storageState: await context.storageState() });
 await routes(reopenContext);
 const reopenedPage = await reopenContext.newPage();
 reopenedPage.on('pageerror', error => errors.push(error.message));
 await reopenedPage.goto(origin);
 await reopenedPage.locator('.calendar-event').getByText(task.title, { exact: true }).click();
 await expect(reopenedPage.locator('[data-inline-file-id] a')).toHaveCount(5);
 await reopenContext.close();
 assert.deepEqual(errors, []);
 await context.request.post(origin + '/api/v1/session/logout', { headers: { 'X-CSRF-Token': csrfToken }, data: {} });
 assert.equal((await anonymous.request.get(origin + officeTickets[0].path)).status(), 401, 'Logout revokes Office access');
 await anonymous.close();
 console.log(JSON.stringify({ buttonUpload: true, dropFourOfficeTypes: true, rejectedOversizeAndUnsupported: true, failureAndRetry: true, imagesPreserved: true, mobile390And320: true, secondDeviceAndReopen: true, isolatedData: temp }));
 }
} catch (error) { console.error(logs.slice(-1200)); throw error; }
finally {
 await browser.close();
 if (server.exitCode === null && server.signalCode === null) {
  const stopped = new Promise(resolve => server.once('exit', resolve)); server.kill(); await stopped;
 }
 if (runtime && resolve(runtime).startsWith(runtimePrefix)) rmSync(runtime, { recursive: true, force: true });
}

