// Real Chrome clipboard + real API, using only disposable tasks/data.
// Usage: node scripts/verify-rich-note-paste.mjs [compiled-build-directory]
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-rich-paste-"));
Object.assign(process.env, { NODE_ENV: "test", DATA_DIR: fixture, LOG_DIR: fixture,
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
const build = resolve(process.argv[2] ?? "dist");
const { app } = await import(pathToFileURL(join(build, "server/index.js")));
const { db } = await import(pathToFileURL(join(build, "server/db.js")));
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
let clipboardHtml = "";
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Shanghai", serviceWorkers: "block" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const response = await context.request.post(origin + "/api/v1/session/setup", {
    data: { username: "paste-fixture", password: "disposable-paste-check-123" }
  });
  assert.equal(response.status(), 200);
  const { csrfToken } = await response.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const sourceHtml = '<h2>本周汇报</h2><hr><p><strong>粗体重点</strong> <em>斜体内容</em> <u>下划线内容</u> <s>删除线内容</s></p>'
    + '<p><mark>标记片段</mark> <span style="background-color: rgb(159, 181, 50)">高亮片段</span></p>'
    + '<ul><li>本周安排<ul><li>嵌套事项</li></ul></li><li>下周安排</li></ul>'
    + '<ol start="4"><li>第四项</li><li>第五项</li></ol><p data-indent-level="2">缩进段落</p>'
    + '<div><input type="checkbox" contenteditable="false" checked="">已核验事项</div>'
    + '<div><input type="checkbox" contenteditable="false">待核验事项</div>';
  const makeTask = (title, note = "") => ({
    id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title, note, listId: "00000000-0000-4000-8000-000000000001", parentId: null,
    groupId: null, tagIds: [], status: "active", priority: 0, pinned: false, allDay: true,
    date, startAt: null, endAt: null, timezone: "Asia/Shanghai", sortOrder: Date.now(),
    completedAt: null, recurrence: null, reminder: null, seriesId: null
  });
  const source = makeTask("复制格式源任务", "richhtml:" + sourceHtml);
  const destination = makeTask("粘贴完整备注");
  const partialStyled = makeTask("粘贴部分粗体");
  const partialList = makeTask("粘贴部分编号");
  const plainText = makeTask("粘贴纯文本");
  const pushed = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken },
    data: { operations: [source, destination, partialStyled, partialList, plainText].map(entity => ({
      operationId: crypto.randomUUID(), deviceId: "paste-fixture", entityType: "task",
      entityId: entity.id, action: "upsert", baseVersion: 0, entity
    })) }
  });
  assert.equal(pushed.status(), 200);
  assert.deepEqual((await pushed.json()).conflicts, []);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin);
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  async function openTask(task) {
    if (await editor.count()) {
      await page.keyboard.press("Escape");
      await expect(editor).toHaveCount(0);
    }
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(editor).toBeVisible();
  }
  async function copySelection(mode) {
    await editor.evaluate((el, mode) => {
      el.focus();
      const range = document.createRange();
      if (mode === "styled") {
        const text = el.querySelector("strong").firstChild;
        range.setStart(text, 1); range.setEnd(text, 3);
      } else if (mode === "list") {
        const list = el.querySelector("ol");
        range.setStart(list.firstElementChild.firstChild, 0);
        range.setEnd(list.lastElementChild.firstChild, list.lastElementChild.firstChild.length);
      } else range.selectNodeContents(el);
      const selection = getSelection();
      selection.removeAllRanges(); selection.addRange(range);
    }, mode);
    await page.keyboard.press("Control+c");
    clipboardHtml = await page.evaluate(async () => {
      for (const item of await navigator.clipboard.read()) {
        if (item.types.includes("text/html")) return (await item.getType("text/html")).text();
      }
      return "";
    });
    assert.ok(clipboardHtml, "Native copy must provide text/html");
  }
  async function paste() {
    await editor.focus();
    await page.keyboard.press("Control+v");
  }
  async function checkCompleteNote() {
    await expect(editor.locator("h2")).toHaveText("本周汇报");
    await expect(editor.locator("hr")).toHaveCount(1);
    await expect(editor.locator("b, strong")).toHaveText("粗体重点");
    await expect(editor.locator("i, em")).toHaveText("斜体内容");
    await expect(editor.locator("u")).toHaveText("下划线内容");
    await expect(editor.locator("s, strike")).toHaveText("删除线内容");
    await expect(editor.locator("mark")).toHaveText("标记片段");
    await expect(editor.locator('span[style*="background-color"]')).toHaveText("高亮片段");
    await expect(editor.locator("ul")).toHaveCount(2);
    await expect(editor.locator("ul > li > ul > li")).toHaveText("嵌套事项");
    await expect(editor.locator("ol")).toHaveJSProperty("start", 4);
    await expect(editor.locator("ol > li")).toHaveText(["第四项", "第五项"]);
    await expect(editor.locator('[data-indent-level="2"]')).toHaveText("缩进段落");
    await expect(editor.locator('input[type="checkbox"]')).toHaveCount(2);
    await expect(editor.locator('input[type="checkbox"]').first()).toBeChecked();
    await expect(editor.locator('input[type="checkbox"]').last()).not.toBeChecked();
  }
  const savedNote = task => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json).note;
  async function saveReopen(task, text) {
    await page.locator(".detail-title").click();
    await expect.poll(() => savedNote(task)).toContain(text);
    await page.reload();
    await openTask(task);
  }
  await openTask(source);
  await copySelection("all");
  await openTask(destination);
  await paste();
  await checkCompleteNote();
  await page.keyboard.press("Control+z");
  await expect(editor).toHaveText("");
  await page.keyboard.press("Control+Shift+z");
  await checkCompleteNote();
  await page.keyboard.insertText("继续输入");
  assert.ok((await editor.textContent()).endsWith("待核验事项继续输入"), "Caret stays at the end of pasted content");
  await saveReopen(destination, "待核验事项");
  await checkCompleteNote();
  await page.screenshot({ path: join(build, "paste-verified.png") });

  await openTask(source);
  await copySelection("styled");
  await openTask(partialStyled);
  await paste();
  await expect(editor.locator("b, strong")).toHaveText("体重");
  await saveReopen(partialStyled, "体重");
  await expect(editor.locator("b, strong")).toHaveText("体重");

  await openTask(source);
  await copySelection("list");
  await openTask(partialList);
  await paste();
  await expect(editor.locator("ol")).toHaveJSProperty("start", 4);
  await expect(editor.locator("ol > li")).toHaveText(["第四项", "第五项"]);
  await saveReopen(partialList, "第五项");
  await expect(editor.locator("ol")).toHaveJSProperty("start", 4);
  await expect(editor.locator("ol > li")).toHaveText(["第四项", "第五项"]);

  await openTask(source);
  await copySelection("all");
  await openTask(plainText);
  await editor.focus();
  await page.keyboard.press("Control+Shift+v");
  await expect(editor).toContainText("本周汇报");
  await expect(editor).toContainText("待核验事项");
  await expect(editor.locator("h2, hr, b, strong, em, i, u, s, strike, mark, ul, ol, input")).toHaveCount(0);
  await saveReopen(plainText, "待核验事项");
  await expect(editor.locator("h2, hr, b, strong, em, i, u, s, strike, mark, ul, ol, input")).toHaveCount(0);
  assert.equal(savedNote(source), "richhtml:" + sourceHtml, "Copying must not mutate the source task");
  assert.deepEqual(errors, []);
  console.log("PASS: native Chrome copy/paste across calendar tasks, headings/rule/inline styles/highlight/lists/indent/checkboxes, undo/redo, caret typing, partial bold/list copy, Ctrl+Shift+V plain text, saved reopen; live data untouched");
} catch (error) {
  console.error("Synthetic clipboard HTML:", clipboardHtml);
  throw error;
} finally {
  await browser.close();
  await app.close();
  db.close();
  const resolvedFixture = resolve(fixture);
  assert.ok(resolvedFixture.startsWith(resolve(tmpdir()) + sep)
    && resolvedFixture.split(sep).at(-1).startsWith("zhixu-rich-paste-"));
  rmSync(resolvedFixture, { recursive: true, force: true });
}
