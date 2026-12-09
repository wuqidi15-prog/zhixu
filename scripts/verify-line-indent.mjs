// Native browser editing against a disposable API/database. No production data.
// Usage: node scripts/verify-line-indent.mjs [compiled-build-directory]
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-line-indent-"));
Object.assign(process.env, { NODE_ENV: "test", DATA_DIR: fixture, LOG_DIR: fixture,
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
const build = resolve(process.argv[2] ?? "dist");
const { app } = await import(pathToFileURL(join(build, "server/index.js")));
const { db } = await import(pathToFileURL(join(build, "server/db.js")));
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
let page;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Shanghai", serviceWorkers: "block", colorScheme: "dark" });
  const setup = await context.request.post(origin + "/api/v1/session/setup", {
    data: { username: "indent-fixture", password: "disposable-line-indent-123" }
  });
  assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const nextDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date(Date.now() + 86_400_000));
  const report = '<b>前面标题</b><br>当前行：<strong>完成A1项方案</strong><br><b>下面标题</b><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul>';
  const cases = [
    { title: "整段容器里的当前行", html: '<h2>本周汇报</h2><hr><div>' + report + '</div>' },
    { title: "裸文本换行的当前行", html: '<h2>本周汇报</h2><hr>' + report },
    { title: "多层容器里的当前行", html: '<div><h2>本周汇报</h2><hr><div><p><b>前面标题</b></p><p>当前行：<strong>完成A1项方案</strong></p><p><b>下面标题</b></p><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul></div></div>' },
    { title: "嵌套换行容器里的当前行", html: '<div>本周汇报</div><hr><div><b>前面标题</b></div><div><div><div>当前行：<strong>完成A1项方案</strong></div></div><div><b>下面标题</b></div><div><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul></div></div>' },
    { title: "跨行文字样式里的当前行", html: '<h2>本周汇报</h2><hr><span><b>前面标题</b><br>当前行：<strong>完成A1项方案</strong><br><b>下面标题</b></span><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul>' },
    { title: "段落换行里的当前行", html: '<h2>本周汇报</h2><hr><p><b>前面标题</b><br>当前行：<strong>完成A1项方案</strong><br><b>下面标题</b></p><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul>' },
    { title: "标题换行里的当前行", html: '<div>本周汇报</div><hr><h2><b>前面标题</b><br>当前行：<strong>完成A1项方案</strong><br><b>下面标题</b></h2><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul>' },
    { title: "前后空行之间的当前行", html: '<h2>本周汇报</h2><hr><div><b>前面标题</b><br><br>当前行：<strong>完成A1项方案</strong><br><br><b>下面标题</b><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul></div>' },
    { title: "开头空行之后的当前行", html: '<h2>本周汇报</h2><hr><div><b>前面标题</b></div><div><br>当前行：<strong>完成A1项方案</strong><br><b>下面标题</b><ul><li>后续列表：整理示例表</li><li>第二条事项</li></ul></div>' }
  ].map((scenario, index) => ({ ...scenario, task: {
    id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title: scenario.title, note: "richhtml:" + scenario.html,
    listId: "00000000-0000-4000-8000-000000000001", parentId: null, groupId: null,
    tagIds: [], status: "active", priority: 0, pinned: false, allDay: true, date: index < 5 ? date : nextDate,
    startAt: null, endAt: null, timezone: "Asia/Shanghai", sortOrder: index,
    completedAt: null, recurrence: null, reminder: null, seriesId: null
  } }));
  const result = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken },
    data: { operations: cases.map(({ task }) => ({
      operationId: crypto.randomUUID(), deviceId: "line-indent-fixture", entityType: "task",
      entityId: task.id, action: "upsert", baseVersion: 0, entity: task
    })) }
  });
  assert.equal(result.status(), 200);
  assert.deepEqual((await result.json()).conflicts, []);
  page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  await page.goto(origin);
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  const savedNote = task => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json).note;
  async function openTask(task) {
    if (await editor.count()) {
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
    }
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(editor).toBeVisible();
  }
  async function placeCaret() {
    await editor.evaluate(el => {
      el.focus();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) if (node.textContent.includes("当前行：")) break;
      if (!node) throw new Error("Missing synthetic current line");
      const range = document.createRange();
      range.setStart(node, 2); range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  }
  async function positions() {
    return editor.evaluate(el => {
      const root = el.getBoundingClientRect();
      const measure = (needle, axis = "x") => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) if (node.textContent.includes(needle)) break;
        if (!node) throw new Error("Lost text: " + needle);
        const range = document.createRange();
        const start = node.textContent.indexOf(needle);
        range.setStart(node, start); range.setEnd(node, start + 1);
        return range.getBoundingClientRect()[axis] - root[axis] + (axis === "y" ? el.scrollTop : 0);
      };
      return { current: measure("当前行："), previous: measure("前面标题"),
        following: measure("下面标题"), bullet: measure("后续列表："),
        second: measure("第二条事项"), currentY: measure("当前行：", "y"),
        followingY: measure("下面标题", "y"), bulletY: measure("后续列表：", "y") };
    });
  }
  async function caretPrefix() {
    return editor.evaluate(el => {
      const selection = getSelection();
      if (!selection?.rangeCount || !el.contains(selection.anchorNode) || !selection.isCollapsed) return null;
      const prefix = document.createRange(); prefix.selectNodeContents(el);
      prefix.setEnd(selection.anchorNode, selection.anchorOffset);
      return prefix.toString();
    });
  }
  for (const { task } of cases) {
    if (process.env.LINE_INDENT_CASE && !task.title.includes(process.env.LINE_INDENT_CASE)) continue;
    await openTask(task);
    await placeCaret();
    const before = await positions();
    const originalText = await editor.textContent();
    const prefix = await caretPrefix();
    const originalList = await editor.locator("ul").innerHTML();
    async function verifyIndent(expectedIndented, checkCaret = true) {
      const after = await positions();
      if (expectedIndented) assert.ok(after.current > before.current + 20, task.title + ": current line must move right");
      else assert.ok(Math.abs(after.current - before.current) < 1, task.title + ": current line must return");
      for (const key of ["previous", "following", "bullet", "second"]) {
        assert.ok(Math.abs(after[key] - before[key]) < 1, task.title + ": unrelated " + key + " shifted");
      }
      for (const key of ["currentY", "followingY", "bulletY"]) {
        assert.ok(Math.abs(after[key] - before[key]) < 1, task.title + ": an extra/missing line shifted " + key + " by " + (after[key] - before[key]) + "px");
      }
      assert.equal(await editor.textContent(), originalText, task.title + ": text unchanged");
      assert.equal(await editor.locator("ul").innerHTML(), originalList, task.title + ": following list structure unchanged");
      await expect(editor.locator("strong")).toHaveText("完成A1项方案");
      if (checkCaret) assert.equal(await caretPrefix(), prefix, task.title + ": caret remains in current line");
    }
    await page.keyboard.press("Tab");
    await verifyIndent(true);
    await page.keyboard.press("Control+z");
    await verifyIndent(false, false);
    await page.keyboard.press("Control+Shift+z");
    await verifyIndent(true, false);
    await placeCaret();
    await page.keyboard.press("Shift+Tab");
    await verifyIndent(false);
    await page.getByRole("button", { name: "备注格式", exact: true }).click();
    await placeCaret();
    await page.getByRole("button", { name: "增加缩进", exact: true }).click();
    await verifyIndent(true);
    await page.locator(".detail-title").click();
    await expect.poll(() => savedNote(task)).toContain('data-indent-level="1"');
    assert.ok(!savedNote(task).includes("data-note-"), "Transient bookmarks must not persist");
    await page.reload();
    await openTask(task);
    await verifyIndent(true, false);
    if (task === cases[0].task) await page.screenshot({ path: join(build, "line-indent-verified.png") });
    console.log("PASS:", task.title, "Tab/toolbar only current line; Shift+Tab, undo/redo, caret, save/reload");
  }
  assert.deepEqual(pageErrors, []);
  console.log("PASS: all isolated line-indent scenarios; live data untouched");
} catch (error) {
  if (page) console.error("Synthetic editor:", await page.locator(".rich-note-editor").innerHTML().catch(() => "closed"));
  throw error;
} finally {
  await browser.close(); await app.close(); db.close();
  const resolvedFixture = resolve(fixture);
  assert.ok(resolvedFixture.startsWith(resolve(tmpdir()) + sep)
    && resolvedFixture.split(sep).at(-1).startsWith("zhixu-line-indent-"));
  rmSync(resolvedFixture, { recursive: true, force: true });
}
