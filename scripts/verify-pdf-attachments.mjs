import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { PNG } from 'playwright-core/lib/utilsBundle';

async function expectRenderedPdf(page) {
 // Count pixels from a colored block printed into the test PDF, excluding the
 // thumbnail sidebar. A viewer frame, title or successful download is insufficient.
 await page.bringToFront();
 await expect.poll(() => page.frames().some(frame => frame.url().startsWith('chrome-extension://'))).toBe(true);
 await expect.poll(async () => {
  const shot = PNG.sync.read(await page.screenshot());
  let pixels = 0;
  for (let y = 70; y < shot.height; y++) {
   for (let x = Math.ceil(shot.width / 3); x < shot.width; x++) {
    const i = (y * shot.width + x) * 4;
    if (Math.abs(shot.data[i] - 18) < 4 && Math.abs(shot.data[i + 1] - 167) < 4 && Math.abs(shot.data[i + 2] - 105) < 4) pixels++;
   }
  }
  return pixels;
 }, { timeout: 12000 }).toBeGreaterThan(12000);
}

// Run via verify-office-attachments.mjs --pdf; it owns the temporary DB and sessions.
export async function verifyPdfAttachments({ browser, context, page, panel, input, routes, origin, task, errors }) {
 const doc = await browser.newPage();
 await doc.setContent('<meta charset="utf-8"><title>项目说明</title><h1>项目说明</h1><p>这是任务附件的第一页。</p><div style="background:#12a769;width:360px;height:140px"></div>');
 const bytes = await doc.pdf({ format: 'A4', printBackground: true }); await doc.close();
 const name = '示例活动展板文字与插画排版修订意见汇总样稿(1)(2).PDF';
 const pdfFile = (fileName, mimeType = '') => ({ name: fileName, mimeType, buffer: bytes });
 await expect(input).toHaveAttribute('accept', /\.pdf/);
 const chooser = page.waitForEvent('filechooser');
 await page.getByRole('button', { name: '添加图片或附件', exact: true }).click();
 await (await chooser).setFiles(pdfFile(name, 'application/pdf'));
 const cardFor = (scope, filename) => scope.locator('[data-inline-file-id][data-file-kind="pdf"]')
  .filter({ has: scope.page().locator('[data-file-card-name]', { hasText: filename }) });
 async function expectPdfCard(card, filename) {
  await expect(card).toBeVisible();
  const filenameLabel = card.locator('[data-file-card-name]');
  await expect(filenameLabel).toBeVisible();
  await expect(filenameLabel).toHaveText(filename);
  await expect(card.locator('[data-file-card-meta]')).toHaveText(/^PDF · \d+(?:\.\d+)? (?:B|KB|MB)$/);
  await expect(card.locator('[data-file-card-icon]')).toBeVisible();
  await expect(card.locator('button[data-delete-attachment-id]')).toBeVisible();
  await expect(card.locator('a')).toHaveAttribute('target', '_blank');
  assert.equal(await card.locator('a').getAttribute('download'), null);
  const nameLayout = await filenameLabel.evaluate(el => {
   const style = getComputedStyle(el), rect = el.getBoundingClientRect();
   return { width: rect.width, height: rect.height, clipPath: style.clipPath, whiteSpace: style.whiteSpace,
    overflow: style.overflow, textOverflow: style.textOverflow, scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  assert.ok(nameLayout.width > 30 && nameLayout.height >= 12 && nameLayout.clipPath === 'none'
    && nameLayout.whiteSpace !== 'nowrap'
    && nameLayout.scrollWidth <= nameLayout.clientWidth + 1 && nameLayout.scrollHeight <= nameLayout.clientHeight + 1,
   'Full PDF filename must be visible and wrap rather than clip: ' + JSON.stringify(nameLayout));
  assert.ok(await card.evaluate(el => {
   const rect = el.getBoundingClientRect(), editor = el.closest('.rich-note-editor').getBoundingClientRect();
   return rect.width > 150 && rect.left >= editor.left - 1 && rect.right <= editor.right + 1;
  }), 'PDF card fits inside the note');
 }
 const card = cardFor(panel, name), link = card.locator('a');
 await expect(link).toHaveCount(1);
 await expectPdfCard(card, name);
 assert.ok(await panel.locator('.rich-note-editor > div').nth(1).evaluate(el =>
  el.firstChild.textContent === '这一行：' && el.lastChild.textContent === '后文'));
 await expect(panel.locator('.attachment-list a')).toHaveCount(0);
 await expect(link).toHaveAttribute('title', '打开 PDF：' + name);
 // Show the PDF beside the existing Excel design, without launching Office.
 await input.setInputFiles({ name: '示例表.xlsx', mimeType: '', buffer: Buffer.from('isolated excel display fixture') });
 await expect(panel.locator('[data-file-kind="excel"] [data-file-card-name]')).toHaveText('示例表.xlsx');
 assert.equal(Math.round((await card.boundingBox()).width),
  Math.round((await panel.locator('[data-file-kind="excel"]').boundingBox()).width), 'PDF and Excel use the same card width');
 await page.emulateMedia({ colorScheme: 'dark' });
 await panel.screenshot({ path: 'outputs/task-pdf-card-desktop.png' });
 assert.match((await context.request.get(origin + '/')).headers()['content-security-policy'], /object-src 'none'/);
 await page.waitForFunction(() => !!navigator.serviceWorker.controller);
 const previewUrl = new URL(await link.getAttribute('href'), origin).href;
 const [preview] = await Promise.all([context.waitForEvent('page'), link.click()]);
 await expectRenderedPdf(preview); assert.equal(preview.url(), previewUrl);
 await preview.reload(); await expectRenderedPdf(preview);
 await preview.screenshot({ path: 'outputs/task-pdf-first-page.png' });
 await preview.close(); await expect(panel).toBeVisible();
 const transfer = async fileName => page.evaluateHandle(({ fileName, data }) => {
  const transfer = new DataTransfer(); transfer.items.add(new File([new Uint8Array(data)], fileName, { type: 'application/octet-stream' }));
  return transfer;
 }, { fileName, data: Array.from(bytes) });
 const lastLine = panel.locator('.rich-note-editor > div').last();
 const point = await lastLine.evaluate(el => {
  const r = el.getBoundingClientRect(); return { clientX: r.x + 1, clientY: r.y + r.height / 2 };
 });
 await lastLine.dispatchEvent('drop', { dataTransfer: await transfer('拖放.pdf'), ...point });
 await expectPdfCard(cardFor(panel, '拖放.pdf'), '拖放.pdf');
 await expect(page.getByRole('button', { name: '添加图片或附件', exact: true })).toBeEnabled();
 const pastedFile = await transfer('粘贴.pdf');
 await lastLine.evaluate((el, clipboardData) => {
  el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
 }, pastedFile);
 await expectPdfCard(cardFor(panel, '粘贴.pdf'), '粘贴.pdf');
 await expect(page.getByRole('button', { name: '添加图片或附件', exact: true })).toBeEnabled();
 const stored = await (await context.request.get(origin + '/api/v1/attachments?taskId=' + task.id)).json();
 assert.equal(stored.length, 4);
 const actual = stored.find(item => item.originalName === name);
 const url = origin + '/api/v1/attachments/' + actual.id;
 const anonymous = await browser.newContext();
 assert.equal((await anonymous.request.get(url)).status(), 401); await anonymous.close();
 assert.deepEqual(await (await context.request.get(url)).body(), bytes);
 const fresh = await browser.newContext({ storageState: await context.storageState(), serviceWorkers: 'block' });
 const opening = await fresh.newPage(); await opening.goto(previewUrl);
 try { await expectRenderedPdf(opening); } catch (error) {
  console.error('cold preview', opening.url(), opening.frames().map(frame => frame.url()), await opening.locator('body').innerText().catch(() => ''));
  await opening.screenshot({ path: 'outputs/pdf-cold-preview-check.png' });
  throw error;
 }
 await fresh.close();
 const missing = await context.newPage();
 await missing.goto(origin + '/?pdf=' + crypto.randomUUID());
 await expect(missing.getByRole('status')).toContainText('不存在或已删除'); await missing.close();
 // Recreate the old icon-only saved markup in this disposable task. Opening
 // it on a new device must reconstruct a named card without a data migration.
 await page.locator('.detail-title').click();
 const latest = (await (await context.request.get(origin + '/api/v1/sync/pull?cursor=0')).json()).changes
  .filter(change => change.entityId === task.id).at(-1);
 const legacyHtml = await page.evaluate(({ note, id, filename, size }) => {
  const doc = new DOMParser().parseFromString(note.slice(9), 'text/html');
  const card = doc.querySelector('[data-inline-file-id="' + id + '"]');
  if (!card) throw new Error('Missing synthetic PDF card to downgrade');
  const link = doc.createElement('a'); link.href = '/?pdf=' + id; link.target = '_blank';
  const text = doc.createElement('span'); text.setAttribute('data-pdf-filename', ''); text.textContent = filename;
  link.append(text); card.replaceChildren(link);
  card.setAttribute('data-file-name', filename); card.setAttribute('data-file-size', String(size));
  return 'richhtml:' + doc.body.innerHTML;
 }, { note: latest.entity.note, id: actual.id, filename: name, size: actual.size });
 await page.close();
 const session = await (await context.request.get(origin + '/api/v1/session/me')).json();
 const legacyPush = await context.request.post(origin + '/api/v1/sync/push', {
  headers: { 'X-CSRF-Token': session.csrfToken },
  data: { operations: [{ operationId: crypto.randomUUID(), deviceId: 'legacy-pdf-fixture', entityType: 'task',
   entityId: task.id, action: 'upsert', baseVersion: latest.version,
   entity: { ...latest.entity, note: legacyHtml, updatedAt: new Date().toISOString() } }] }
 });
 assert.equal(legacyPush.status(), 200); assert.deepEqual((await legacyPush.json()).conflicts, []);
 // Reopen on a second device with no local IndexedDB and test the download fallback.
 const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', storageState: await context.storageState() });
 await phone.addInitScript(() => Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false }));
 await routes(phone); const mobile = await phone.newPage(); await mobile.goto(origin);
 await mobile.locator('.mobile-day-task').getByText(task.title, { exact: true }).tap();
 await expect(mobile.locator('.rich-note-editor [data-file-kind="pdf"] a')).toHaveCount(3);
 const mobileCard = cardFor(mobile.locator('.detail-panel'), name);
 await expectPdfCard(mobileCard, name);
 await mobileCard.scrollIntoViewIfNeeded();
 await mobile.locator('.detail-panel').screenshot({ path: 'outputs/task-pdf-card-mobile.png' });
 await mobile.locator('.task-file-input').setInputFiles(pdfFile('手机上传.pdf'));
 await expectPdfCard(cardFor(mobile.locator('.detail-panel'), '手机上传.pdf'), '手机上传.pdf');
 const [fallback] = await Promise.all([phone.waitForEvent('page'), mobileCard.locator('a').tap()]);
 assert.equal(fallback.url(), previewUrl);
 await expect(fallback.getByRole('status')).toContainText('不支持 PDF 预览');
 const [download] = await Promise.all([fallback.waitForEvent('download'), fallback.getByRole('link', { name: '下载原件' }).click()]);
 assert.equal(download.suggestedFilename(), name); assert.deepEqual(readFileSync(await download.path()), bytes);
 await phone.close();
 assert.deepEqual(errors, []);
 console.log(JSON.stringify({ pdfPicker: true, namedPdfCardMatchesExcel: true, longFilenameFullyVisible: true, legacyIconUpgraded: true, dropAtPointer: true, pasteAtCaret: true, pdfRenderedUnderSitePolicy: true, stableLinkReload: true, noWorkerRender: true, missingFileMessage: true, mobileUpload: true, savedOnSecondDevice: true, fallbackDownloadVerified: true, realDataChanged: false }));
}
