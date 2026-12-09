import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium, expect } from '@playwright/test';

// Every request is intercepted. No live account, database or sync endpoint.
const origin = 'http://127.0.0.1:18890';
const build = resolve(process.env.LIST_TEST_BUILD ?? 'outputs/list-edit-build');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
 for (const mobile of [false, true]) {
  for (const scenario of ['prepend-number-typed', 'prepend-number-toolbar', 'prepend-number-roundtrip', 'unlist-first-backspace', 'unlist-first-delete', 'unlist-first-wrapped', 'bullet-continuation', 'bullet-continuation-br', 'bullet-continuation-text', 'bullet-continuation-keyboard', 'backspace', 'backspace-after-br', 'backspace-with-text', 'backspace-list-only', 'backspace-middle', 'formatted-prefix', 'br-prefix', 'prefix-before-text', 'indent-list', 'indent-first', 'indent-paragraph', 'indent-single', 'indent-nested'].filter(name => !process.env.LIST_SCENARIO || name.startsWith(process.env.LIST_SCENARIO))) {
   const backspace = scenario.startsWith('backspace');
   const context = await browser.newContext({ viewport: { width: mobile ? 390 : 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, timezoneId: 'Asia/Shanghai', serviceWorkers: 'block' });
   const page = await context.newPage();
   const errors = []; page.on('pageerror', error => errors.push(error.message));
   const stamp = new Date().toISOString();
   const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
   const common = { createdAt: stamp, updatedAt: stamp, version: 1, deletedAt: null };
   const list = { ...common, id: crypto.randomUUID(), name: '隔离测试', color: '#8c5efa', sortOrder: 0, archived: false };
   const html = scenario.startsWith('prepend-number') ? `${scenario.endsWith('roundtrip') ? '<ol><li><br></li>' : '<div><br></div><ol start="1">'}<li><b>A1项：</b>整理演示材料，检查完成状态</li><li>后续工作</li></ol>`
    : scenario.startsWith('unlist-first') ? `<ol><li>${scenario.endsWith('wrapped') ? '<div><br></div>' : '<br>'}</li><li><b>A1项：</b>整理演示材料，检查完成状态</li></ol>`
    : scenario.startsWith('bullet-continuation') ? `<div>本周汇报</div><div><ol><li>第一项${scenario === 'bullet-continuation-br' ? '<br><br>' : scenario === 'bullet-continuation-text' ? '<div><b>已有说明</b></div>' : scenario === 'bullet-continuation-keyboard' ? '' : '<div><br></div>'}</li><li>第二项</li><li>第三项</li></ol></div>`
    : scenario === 'indent-paragraph' || scenario === 'indent-single' ? '<div>甲第一段</div><div>乙第二段</div><div>丙第三段</div>'
    : scenario === 'indent-nested' ? '<ul><li>父项<ol><li>第一项</li><li>第二项</li></ol></li><li>不动项</li></ul>'
    : scenario.startsWith('indent') ? '<ol><li>第一项</li><li>第二项</li><li>第三项</li></ol><div>不动项</div>'
    : scenario === 'backspace-list-only' ? '<ol><li>第一项</li><li>第二项</li><li>第三项</li><li><br></li></ol>'
    : scenario === 'backspace-middle' ? '<div>主要</div><ol><li>第一项</li><li>第二项</li><li><br></li><li>第三项</li></ol><div>次要</div>'
    : backspace ? `<div>主要</div><ol><li>第一项</li><li>第二项</li><li>第三项</li><li>${scenario === 'backspace-after-br' ? '<div><br></div>' : scenario === 'backspace-with-text' ? '<b>当前正文</b>' : '<br>'}</li></ol><div>次要</div>`
    : scenario === 'formatted-prefix' ? '<div>次要</div><div><b>1.</b><br></div><div>后文</div>'
    : scenario === 'prefix-before-text' ? '<div>次要<br><span>1.</span><em>正文</em><br>后文</div>' : '次要<br>1.<br>后文';
   const task = { ...common, id: crypto.randomUUID(), title: '编辑器隔离验收', note: `richhtml:${html}`, listId: list.id, parentId: null, groupId: null, tagIds: [], status: 'active', priority: 0, pinned: false, allDay: true, date, startAt: null, endAt: null, timezone: 'Asia/Shanghai', sortOrder: 0, reminder: null };
   const changes = [['list', list], ['task', task]].map(([entityType, entity], i) => ({ entityType, entityId: entity.id, entity, version: 1, cursor: i + 1, changedAt: stamp }));
   let savedNote = task.note;
   await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin, 'Unexpected external request');
    const path = url.pathname;
    if (path.endsWith('/session/me')) return route.fulfill({ json: { authenticated: true, setupRequired: false, username: 'fixture', csrfToken: 'mock', serverTime: stamp } });
    if (path.endsWith('/sync/pull')) return route.fulfill({ json: { changes: changes.filter(c => c.cursor > Number(url.searchParams.get('cursor') ?? 0)), cursor: changes.length, hasMore: false } });
    if (path.endsWith('/sync/push')) {
     const applied = route.request().postDataJSON().operations.map(op => {
      const version = changes.findLast(c => c.entityId === op.entityId).version + 1;
      const entity = { ...op.entity, version, updatedAt: new Date().toISOString() };
      if (op.entityId === task.id) savedNote = entity.note;
      changes.push({ entityType: op.entityType, entityId: op.entityId, entity, version, cursor: changes.length + 1, changedAt: entity.updatedAt });
      return { operationId: op.operationId, entityType: op.entityType, entityId: op.entityId, entity, version, changed: true };
     });
     return route.fulfill({ json: { applied, conflicts: [] } });
    }
    if (path.endsWith('/sync/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (path === '/api/v1/attachments') return route.fulfill({ json: [] });
    if (path.startsWith('/api/')) return route.fulfill({ status: 404, json: {} });
    const file = resolve(build, path === '/' ? 'index.html' : path.slice(1));
    assert.ok(file.startsWith(build + sep));
    const contentType = path.endsWith('.js') ? 'application/javascript' : path.endsWith('.css') ? 'text/css' : path.endsWith('.png') ? 'image/png' : path.endsWith('.webmanifest') ? 'application/manifest+json' : 'text/html';
    try { return await route.fulfill({ contentType, body: await readFile(file) }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
   });
   await page.goto(origin);
   const title = page.locator(mobile ? '.mobile-day-task' : '.calendar-event').getByText(task.title, { exact: true });
   await title.click();
   const editor = page.locator('.rich-note-editor');
   await expect(editor).toBeVisible();
   if (scenario.startsWith('prepend-number')) {
    const toolbar = scenario.endsWith('toolbar');
    if (toolbar) await page.getByRole('button', { name: '备注格式', exact: true }).click();
    await editor.evaluate((el, scenario) => {
     el.focus(); const range = document.createRange();
     range.setStart(el.querySelector(scenario.endsWith('roundtrip') ? 'li' : 'div'), 0); range.collapse(true);
     getSelection().removeAllRanges(); getSelection().addRange(range);
     el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, scenario);
    if (scenario.endsWith('roundtrip')) {
     await page.keyboard.press('Backspace');
     await expect(editor.locator('ol')).toHaveJSProperty('start', 1);
     await expect(editor.locator(':scope > div')).toHaveCount(1);
    }
    const blankBefore = await editor.innerHTML();
    if (!toolbar) await page.keyboard.insertText('1.');
    if (toolbar) {
     const button = page.getByRole('button', { name: '编号列表', exact: true });
     if (mobile) await button.tap(); else await button.click();
    } else await page.keyboard.press('Space');
    async function assertJoined() {
     await expect(editor.locator('ol')).toHaveCount(1);
     await expect(editor.locator('ol')).toHaveJSProperty('start', 1);
     await expect(editor.locator('ol > li')).toHaveCount(3);
     await expect(editor.locator('ol > li').nth(1)).toHaveText('A1项：整理演示材料，检查完成状态');
     await expect(editor.locator('ol > li').nth(2)).toHaveText('后续工作');
     await expect(editor.locator('li b')).toHaveText('A1项：');
    }
    await assertJoined();
    await page.keyboard.insertText('新增工作');
    await expect(editor.locator('ol > li').first()).toHaveText('新增工作');
    await page.keyboard.press('Control+z');
    await expect(editor.locator('ol > li').first()).toHaveText('');
    await page.keyboard.press('Control+z');
    await expect(editor.locator('ol > li')).toHaveCount(2);
    if (toolbar) assert.equal(await editor.innerHTML(), blankBefore);
    else await expect(editor.locator(':scope > div')).toContainText('1.');
    await page.keyboard.press('Control+Shift+z');
    await assertJoined();
    await page.keyboard.press('Control+Shift+z');
    await expect(editor.locator('ol > li').first()).toHaveText('新增工作');
    await page.locator('.detail-title').click();
    await expect.poll(() => savedNote).toContain('新增工作');
    assert.ok(!savedNote.includes('data-note-'));
    await page.reload(); await title.click();
    await assertJoined();
    await expect(editor.locator('ol > li').first()).toHaveText('新增工作');
    await page.screenshot({ path: `outputs/${scenario}-${mobile ? 'mobile' : 'desktop'}.png` });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ mobile, scenario, oneNumberedList: true, subsequentItemsShifted: true, nativeUndoRedo: true, savedAndReopened: true, realDataChanged: false }));
    await context.close();
    continue;
   }
   if (scenario.startsWith('unlist-first')) {
    const before = await editor.innerHTML();
    const textBefore = await editor.textContent();
    await editor.evaluate((el, scenario) => {
     el.focus(); const range = document.createRange();
     const placeholder = el.querySelector(scenario.endsWith('wrapped') ? 'li > div' : 'li');
     range.setStart(placeholder, placeholder.childNodes.length); range.collapse(true);
     getSelection().removeAllRanges(); getSelection().addRange(range);
    }, scenario);
    const forward = scenario.endsWith('delete');
    if (mobile) assert.equal(await editor.evaluate((el, forward) => el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: forward ? 'deleteContentForward' : 'deleteContentBackward' })), forward), false);
    else await page.keyboard.press(forward ? 'Delete' : 'Backspace');
    async function assertUnlisted() {
     await expect(editor.locator(':scope > div').first()).toHaveJSProperty('innerHTML', '<br>');
     await expect(editor.locator('li')).toHaveCount(1);
     await expect(editor.locator('ol')).toHaveJSProperty('start', 1);
     await expect(editor.locator('li b')).toHaveText('A1项：');
     assert.equal(await editor.textContent(), textBefore);
    }
    await assertUnlisted();
    assert.equal(await editor.evaluate(el => {
     const selection = getSelection(); return selection.anchorNode === el.firstElementChild && selection.anchorOffset === 0;
    }), true, 'Caret stays in the blank paragraph above the remaining list');
    await page.keyboard.insertText('独立说明');
    await expect(editor.locator(':scope > div').first()).toHaveText('独立说明');
    await expect(editor.locator('li')).not.toContainText('独立说明');
    await page.keyboard.press('Control+z');
    await assertUnlisted();
    await page.keyboard.press('Control+z');
    assert.equal(await editor.innerHTML(), before, 'Undo restores the empty first numbered item');
    await page.keyboard.press('Control+Shift+z');
    await assertUnlisted();
    await page.locator('.detail-title').click();
    await expect.poll(() => savedNote).not.toBe(task.note);
    assert.ok(!savedNote.includes('data-note-'));
    await page.reload(); await title.click();
    await assertUnlisted();
    await page.screenshot({ path: `outputs/${scenario}-${mobile ? 'mobile' : 'desktop'}.png` });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ mobile, scenario, blankLinePreserved: true, nextNumber: 1, nativeUndoRedo: true, savedAndReopened: true, realDataChanged: false }));
    await context.close();
    continue;
   }
   if (scenario.startsWith('bullet-continuation')) {
    await page.getByRole('button', { name: '备注格式', exact: true }).click();
    await editor.evaluate((el, scenario) => {
     el.focus(); const range = document.createRange(), item = el.querySelector('ol > li');
     if (scenario === 'bullet-continuation-keyboard') range.setStart(item.firstChild, item.firstChild.length);
     else if (scenario === 'bullet-continuation-br') range.setStart(item, 2);
     else if (scenario === 'bullet-continuation-text') range.setStart(item.querySelector('b').firstChild, 4);
     else range.setStart(item.querySelector('div'), 0);
     range.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(range);
     el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, scenario);
    if (scenario === 'bullet-continuation-keyboard') await page.keyboard.press('Shift+Enter');
    const before = await editor.innerHTML();
    const button = page.getByRole('button', { name: '项目符号', exact: true });
    if (mobile) await button.tap(); else await button.click();
    const parentItems = editor.locator('ol > li');
    const bullets = editor.locator('ol > li > ul > li');
    await expect(parentItems).toHaveCount(3);
    await expect(parentItems.nth(1)).toHaveText('第二项');
    await expect(parentItems.nth(2)).toHaveText('第三项');
    await expect(bullets).toHaveCount(1);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: '编号列表', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const afterBullet = await editor.innerHTML();
    const originalText = scenario === 'bullet-continuation-text' ? '已有说明' : '';
    await page.keyboard.insertText('圆点补充');
    await expect(bullets.first()).toHaveText(originalText + '圆点补充');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('继续补充');
    await expect(bullets).toHaveCount(2);
    await expect(bullets.last()).toHaveText('继续补充');
    // Chrome can group Enter with subsequent typing. Stop at the formatting
    // transaction so an extra undo cannot also remove the earlier Shift+Enter.
    let typingUndoCount = 0;
    while (await editor.innerHTML() !== afterBullet && typingUndoCount < 3) {
     await page.keyboard.press('Control+z');
     typingUndoCount++;
    }
    assert.equal(await editor.innerHTML(), afterBullet, 'Undo typing preserves the separate bullet');
    await page.keyboard.press('Control+z');
    assert.equal(await editor.innerHTML(), before, 'Undo restores the original numbered item and continuation');
    for (let i = 0; i < typingUndoCount + 1; i++) await page.keyboard.press('Control+Shift+z');
    await expect(bullets).toHaveCount(2);
    await expect(bullets.first()).toHaveText(originalText + '圆点补充');
    await expect(bullets.last()).toHaveText('继续补充');
    await expect(parentItems).toHaveCount(3);
    await page.locator('.detail-title').click();
    await expect.poll(() => savedNote).toContain('继续补充');
    assert.ok(!savedNote.includes('data-note-indent'));
    await page.screenshot({ path: `outputs/${scenario}-${mobile ? 'mobile' : 'desktop'}.png` });
    await page.reload(); await title.click();
    await expect(bullets).toHaveCount(2);
    await expect(parentItems).toHaveCount(3);
    await expect(bullets.first()).toHaveText(originalText + '圆点补充');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ mobile, scenario, parentNumbersPreserved: true, enterContinuesBullets: true, nativeUndoRedo: true, savedAndReopened: true, realDataChanged: false }));
    await context.close();
    continue;
   }
   if (scenario.startsWith('indent')) {
    await page.getByRole('button', { name: '备注格式', exact: true }).click();
    const before = await editor.innerHTML();
    const textBefore = await editor.textContent();
    await editor.evaluate((el, scenario) => {
     el.focus(); const range = document.createRange();
     const items = el.querySelectorAll(scenario === 'indent-paragraph' || scenario === 'indent-single' ? ':scope > div' : 'ol > li');
     const start = items[scenario === 'indent-list' ? 1 : 0].firstChild;
     const end = items[scenario === 'indent-list' ? 2 : 1].firstChild;
     range.setStart(start, 0);
     if (scenario === 'indent-single') range.collapse(true); else range.setEnd(end, end.length);
     getSelection().removeAllRanges(); getSelection().addRange(range);
     el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    }, scenario);
    const selected = await page.evaluate(() => getSelection().toString());
    const increase = page.getByRole('button', { name: '增加缩进', exact: true });
    const decrease = page.getByRole('button', { name: '减少缩进', exact: true });
    async function pressButton(button) { if (mobile) await button.tap(); else await button.click(); }
    await pressButton(increase);
    assert.notEqual(await editor.innerHTML(), before);
    assert.equal(await editor.textContent(), textBefore);
    assert.equal(await page.evaluate(() => getSelection().toString()), selected, 'Keep multi-line selection');
    if (scenario === 'indent-list') await expect(editor.locator('ol ol > li')).toHaveCount(2);
    else await expect(editor.locator('[data-indent-level="1"]')).toHaveCount(scenario === 'indent-single' ? 1 : 2);
    await pressButton(decrease);
    assert.equal(await editor.innerHTML(), before, 'Decrease reverses increase');
    await page.keyboard.press('Tab');
    assert.notEqual(await editor.innerHTML(), before, 'Tab uses the same indentation');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await editor.innerHTML(), before, 'Shift+Tab reverses Tab');
    await pressButton(increase);
    // Typing after an indentation must preserve both undo steps.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.insertText('追加');
    await page.keyboard.press('Control+z');
    assert.equal(await editor.textContent(), textBefore, 'Undo typing first');
    await page.keyboard.press('Control+z');
    assert.equal(await editor.innerHTML(), before, 'Ctrl+Z reverses one indent');
    await page.keyboard.press('Control+Shift+z');
    assert.equal(await editor.textContent(), textBefore);
    await page.locator('.detail-title').click();
    await expect.poll(() => savedNote).not.toBe(task.note);
    assert.ok(!savedNote.includes('data-note-indent'), 'Transient selection markers are not saved');
    await page.screenshot({ path: `outputs/indent-toolbar-${mobile ? 'mobile' : 'desktop'}-${scenario}.png` });
    await page.reload(); await title.click();
    await expect(editor).toHaveText(textBefore);
    if (scenario === 'indent-list') await expect(editor.locator('ol ol > li')).toHaveCount(2);
    else await expect(editor.locator('[data-indent-level="1"]')).toHaveCount(scenario === 'indent-single' ? 1 : 2);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ mobile, scenario, undoRedo: true, savedAndReopened: true }));
    await context.close();
    continue;
   }
   await editor.evaluate((el, scenario) => {
    el.focus(); const sel = getSelection(), range = document.createRange();
    if (scenario.startsWith('backspace')) {
     const item = el.querySelectorAll('li')[scenario === 'backspace-middle' ? 2 : 3];
     if (scenario === 'backspace-after-br') range.setStart(item.firstChild, 1);
     else if (scenario === 'backspace-with-text') range.setStart(item.querySelector('b').firstChild, 0);
     else range.setStart(item, 0);
    }
    else {
     const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
     while (walker.nextNode()) if (walker.currentNode.textContent === '1.') { range.setStart(walker.currentNode, 2); break; }
    }
    range.collapse(true); sel.removeAllRanges(); sel.addRange(range);
   }, scenario);
   if (backspace) {
    if (mobile) assert.equal(await editor.evaluate(el => el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }))), false);
    else await page.keyboard.press('Backspace');
    if (await editor.locator('li').count() !== 3) console.log('unexpected unlist DOM', await editor.innerHTML());
    await expect(editor.locator('li')).toHaveCount(3);
    if (scenario === 'backspace-middle') await expect(editor.locator('ol').last()).toHaveAttribute('start', '3');
    assert.equal(await editor.evaluate(el => {
     const s = getSelection(); return s.anchorNode instanceof HTMLDivElement && s.anchorNode !== el && !s.anchorNode.closest('li') && s.anchorOffset === 0;
    }), true, 'Caret must be inside its own ordinary paragraph, not the editor/list boundary');
    if (scenario !== 'backspace-list-only') await expect(editor.locator('li')).not.toContainText(['次要']);
    if (scenario !== 'backspace-with-text') {
     await page.keyboard.press('Enter');
     await expect(editor.locator('li')).toHaveCount(3);
     await page.keyboard.press('Control+z');
     await expect(editor.locator('li')).toHaveCount(3);
    }
    await page.keyboard.insertText('独立段落');
    await expect(editor).toContainText('独立段落');
    assert.equal(await editor.locator('li').allTextContents().then(texts => texts.some(text => text.includes('独立段落'))), false);
    if (scenario === 'backspace-with-text') await expect(editor.locator('b')).toContainText('当前正文');
    await page.keyboard.press('Control+z');
    await expect(editor).not.toContainText('独立段落');
    await page.keyboard.press('Control+z');
    await expect(editor.locator('li')).toHaveCount(4);
    await page.keyboard.press('Control+Shift+z');
    await expect(editor.locator('li')).toHaveCount(3);
    await page.keyboard.press('Control+Shift+z');
    await expect(editor).toContainText('独立段落');
    await expect(editor.locator('li').nth(2)).toHaveText('第三项');
   } else {
    await page.keyboard.press('Space');
    await expect(editor.locator('ol > li')).toHaveCount(1);
    assert.equal(await editor.locator('li').evaluate(el => getComputedStyle(el, '::marker').color), 'rgb(71, 124, 255)');
    assert.equal(await editor.locator('li').evaluate(el => {
     const r = document.createRange(); r.selectNodeContents(el);
     const s = getSelection(); r.setEnd(s.anchorNode, s.anchorOffset); return r.toString();
    }), '', 'Autoformat keeps the caret before existing text');
    await expect(editor).toContainText('后文');
    await page.keyboard.press('Control+z');
    await expect(editor.locator('ol')).toHaveCount(0);
    await expect(editor).toContainText('1.');
    await page.keyboard.press('Control+Shift+z');
    await expect(editor.locator('ol > li')).toHaveCount(1);
    // Browser redo restores its native insertion endpoint; explicitly move
    // back to the beginning when editing a line with existing content.
    if (scenario === 'prefix-before-text') await page.keyboard.press('Home');
    await page.keyboard.insertText('新条目');
    await expect(editor.locator('li')).toHaveText(scenario === 'prefix-before-text' ? '新条目正文' : '新条目');
    if (scenario === 'prefix-before-text') await expect(editor.locator('li em')).toContainText('正文');
   }
   await page.locator('.detail-title').click();
   await expect.poll(() => savedNote).toContain(backspace ? '独立段落' : '新条目');
   await page.screenshot({ path: `outputs/list-input-${mobile ? 'mobile' : 'desktop'}-${scenario}.png` });
   await page.reload(); await title.click();
   await expect(editor).toContainText(backspace ? '独立段落' : '新条目');
   assert.deepEqual(errors, []);
   results.push({ mobile, scenario, nativeUndoRedo: true, savedAndReopened: true, realDataChanged: false });
   console.log(JSON.stringify(results.at(-1)));
   await context.close();
  }
 }
} finally { await browser.close(); }
