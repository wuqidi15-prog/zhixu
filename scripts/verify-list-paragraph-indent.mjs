// Native editor checks with a disposable API/database, never live tasks.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-list-paragraph-"));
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
    data: { username: "paragraph-fixture", password: "disposable-paragraph-only-123" }
  });
  assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const body = "待展板模板准备好后，整理页面并记录修订事项。准备草稿本和展示稿，逐项核对排版结果。重复查看清单，保留原始文档，汇总本周工作。";
  const variants = [
    "下周：展板安排<div>" + body + "</div>",
    "下周：展板安排<div><div>" + body + "</div></div>",
    "下周：展板安排<br>" + body,
    "<p>下周：展板安排</p><p>" + body + "</p>"
  ];
  const tasks = variants.map((middle, index) => ({
    id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title: "段落缩进测试" + index, note: "richhtml:<div>本周汇报</div><hr><div><div><ul><li>本周：完成准备</li><li>"
      + middle + "</li><li>下下周：检查结果</li></ul><div>后续标题</div></div></div>",
    listId: "00000000-0000-4000-8000-000000000001", tagIds: [], status: "active",
    priority: 0, pinned: false, allDay: true, date, timezone: "Asia/Shanghai", sortOrder: index
  }));
  const pushed = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken }, data: { operations: tasks.map(entity => ({
      operationId: crypto.randomUUID(), deviceId: "paragraph-fixture", entityType: "task",
      entityId: entity.id, action: "upsert", baseVersion: 0, entity
    })) }
  });
  assert.equal(pushed.status(), 200);
  assert.deepEqual((await pushed.json()).conflicts, []);
  page = await context.newPage();
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  async function open(task) {
    if (await editor.count()) { await page.keyboard.press("Escape"); await expect(editor).toHaveCount(0); }
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(editor).toBeVisible();
  }
  async function caret() {
    await editor.evaluate(el => {
      el.focus();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node; while ((node = walker.nextNode())) if (node.textContent.startsWith("待展板")) break;
      const range = document.createRange(); range.setStart(node, 0); range.collapse(true);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  }
  async function measure() {
    return editor.evaluate(el => {
      const root = el.getBoundingClientRect();
      const x = needle => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node; while ((node = walker.nextNode())) if (node.textContent.includes(needle)) break;
        const range = document.createRange();
        range.setStart(node, node.textContent.indexOf(needle));
        range.setEnd(node, node.textContent.indexOf(needle) + 1);
        return range.getBoundingClientRect().x - root.x;
      };
      return ["本周：", "下周：", "下下周：", "后续标题", "待展板"].map(x);
    });
  }
  const saved = task => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json).note;
  for (const task of tasks) {
    await open(task); await caret();
    const baseline = await measure(), textBefore = await editor.textContent();
    async function check(level, checkCaret = true) {
      const positions = await measure();
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(positions[i] - baseline[i]) < 1, "Other marker/heading moved");
      assert.ok(Math.abs(positions[4] - baseline[4] - level * 30) < 1, "Only continuation gets 2em per indent");
      await expect(editor.locator("li")).toHaveCount(3);
      await expect(editor.locator("ul")).toHaveCount(1);
      await expect(editor.locator("li[data-indent-level]")).toHaveCount(0);
      assert.equal(await editor.textContent(), textBefore);
      if (level) {
        const block = editor.locator('[data-indent-level="' + level + '"]');
        await expect(block).toHaveText(body);
        assert.ok(await block.evaluate(el => {
          const r = document.createRange(); r.selectNodeContents(el);
          const lines = [...r.getClientRects()].filter(rect => rect.width > 0);
          return lines.length >= 2 && lines.every(rect => rect.x >= el.getBoundingClientRect().x - 1);
        }), "All soft-wrapped rows indent as one paragraph");
      }
      if (checkCaret) assert.equal(await editor.evaluate(el => {
        const s = getSelection(), p = document.createRange();
        p.selectNodeContents(el); p.setEnd(s.anchorNode, s.anchorOffset);
        return p.toString().endsWith("下周：展板安排") && s.isCollapsed;
      }), true, "Caret still before the continuation");
    }
    await page.keyboard.press("Tab"); await check(1);
    await page.keyboard.press("Tab"); await check(2);
    await page.keyboard.press("Control+z"); await check(1, false);
    await page.keyboard.press("Control+Shift+z"); await check(2, false);
    await caret(); await page.keyboard.press("Shift+Tab"); await check(1);
    await page.keyboard.press("Shift+Tab"); await check(0);
    await page.keyboard.press("Shift+Tab"); await check(0);
    await page.getByRole("button", { name: "备注格式", exact: true }).click();
    await caret(); await page.getByRole("button", { name: "增加缩进", exact: true }).click(); await check(1);
    await page.locator(".detail-title").click();
    await expect.poll(() => saved(task)).toContain('data-indent-level="1"');
    assert.ok(!saved(task).includes("data-note-"));
    await page.reload(); await open(task); await check(1, false);
    if (task === tasks[0]) await page.screenshot({ path: join(build, "list-paragraph-verified.png") });
  }
  assert.deepEqual(errors, []);
  console.log("PASS: four list continuation shapes; Tab/toolbar only paragraph, wrapped text, parent/sibling markers unchanged, repeat indent, Shift+Tab floor, undo/redo, caret and save/reopen");
} finally {
  await browser.close(); await app.close(); db.close();
  assert.ok(resolve(fixture).startsWith(resolve(tmpdir()) + sep) && fixture.includes("zhixu-list-paragraph-"));
  rmSync(fixture, { recursive: true, force: true });
}
