// Real Chrome, native formatting/clipboard and a disposable API/database.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-highlight-"));
Object.assign(process.env, { NODE_ENV: "test", DATA_DIR: fixture, LOG_DIR: fixture,
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
const build = resolve(process.argv[2] ?? "dist");
const { app } = await import(pathToFileURL(join(build, "server/index.js")));
const { db } = await import(pathToFileURL(join(build, "server/db.js")));
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Shanghai", serviceWorkers: "block", colorScheme: "dark" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const setup = await context.request.post(origin + "/api/v1/session/setup", {
    data: { username: "highlight-fixture", password: "disposable-highlight-only-123" }
  });
  assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const tasks = ["荧光笔测试", "复制颜色测试"].map((title, i) => ({
    id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title, note: i ? "" : 'richhtml:<h2>本周汇报</h2><p><b>黄色重点</b> 和 <i>绿色重点</i> 正常文字</p><ul><li>后续安排</li></ul><div><span style="background-color: rgb(159, 181, 50)">原有标记</span></div>',
    listId: "00000000-0000-4000-8000-000000000001", tagIds: [], status: "active",
    priority: 0, pinned: false, allDay: true, date, timezone: "Asia/Shanghai", sortOrder: i
  }));
  const pushed = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken }, data: { operations: tasks.map(entity => ({
      operationId: crypto.randomUUID(), deviceId: "highlight-fixture", entityType: "task",
      entityId: entity.id, action: "upsert", baseVersion: 0, entity
    })) }
  });
  assert.equal(pushed.status(), 200);
  assert.deepEqual((await pushed.json()).conflicts, []);
  const page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin);
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  const menu = page.getByRole("dialog", { name: "荧光笔颜色", exact: true });
  const highlighter = page.getByRole("button", { name: "高亮", exact: true });
  async function open(task) {
    if (await editor.count()) { await page.keyboard.press("Escape"); await expect(editor).toHaveCount(0); }
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(editor).toBeVisible();
    await page.getByRole("button", { name: "备注格式", exact: true }).click();
  }
  async function select(text, collapsed = false) {
    await editor.evaluate((el, { text, collapsed }) => {
      el.focus();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node; while ((node = walker.nextNode())) if (node.textContent.includes(text)) break;
      if (!node) throw Error("Missing fixture text: " + text);
      const range = document.createRange(); const start = node.textContent.indexOf(text);
      range.setStart(node, start); range.setEnd(node, start + text.length);
      if (collapsed) range.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    }, { text, collapsed });
  }
  async function color(text) {
    return editor.evaluate((el, text) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node; while ((node = walker.nextNode())) if (node.textContent.includes(text)) break;
      let parent = node?.parentElement;
      while (parent && parent !== el) {
        const background = getComputedStyle(parent).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") return background;
        parent = parent.parentElement;
      }
      return "transparent";
    }, text);
  }
  async function apply(label) {
    await highlighter.click(); await expect(menu).toBeVisible();
    await menu.getByRole("button", { name: label, exact: true }).click();
    await expect(menu).toHaveCount(0);
  }
  const yellow = "rgb(159, 181, 50)", green = "rgb(94, 178, 125)", red = "rgb(218, 105, 105)";
  const saved = task => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json).note;
  await open(tasks[0]);
  assert.equal(await color("原有标记"), yellow);
  await select("绿色重点"); await apply("绿色荧光笔");
  assert.equal(await color("绿色重点"), green); assert.equal(await color("黄色重点"), "transparent");
  await page.keyboard.press("Control+z"); assert.equal(await color("绿色重点"), "transparent");
  await page.keyboard.press("Control+Shift+z"); assert.equal(await color("绿色重点"), green);
  await select("黄色重点"); await apply("黄色荧光笔");
  assert.equal(await color("黄色重点"), yellow);
  await select("绿色重点"); await apply("黄色荧光笔"); assert.equal(await color("绿色重点"), yellow);
  await apply("绿色荧光笔"); assert.equal(await color("绿色重点"), green);
  await select("原有标记"); await apply("清除高亮"); assert.equal(await color("原有标记"), "transparent");
  await expect(editor.locator("b")).toHaveText("黄色重点");
  await expect(editor.locator("i")).toHaveText("绿色重点");
  await expect(editor.locator("li")).toHaveText("后续安排");
  await select("原有标记", true); await apply("绿色荧光笔"); await page.keyboard.insertText("新绿字");
  assert.equal(await color("新绿字"), green);
  await apply("清除高亮"); await page.keyboard.insertText("普通续写");
  assert.equal(await color("普通续写"), "transparent");
  await select("正常文字"); await apply("红色荧光笔");
  assert.equal(await color("正常文字"), red);
  await apply("清除高亮"); assert.equal(await color("正常文字"), "transparent");
  await apply("红色荧光笔");
  await page.locator(".detail-title").click();
  await expect.poll(() => saved(tasks[0])).toContain("218, 105, 105");
  await page.reload(); await open(tasks[0]);
  assert.equal(await color("绿色重点"), green); assert.equal(await color("黄色重点"), yellow);
  assert.equal(await color("正常文字"), red);
  assert.equal(await color("普通续写"), "transparent");
  await editor.evaluate(el => { el.focus(); const r = document.createRange(); r.selectNodeContents(el); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.keyboard.press("Control+c");
  await open(tasks[1]); await editor.focus(); await page.keyboard.press("Control+v");
  assert.equal(await color("绿色重点"), green); assert.equal(await color("黄色重点"), yellow);
  assert.equal(await color("正常文字"), red);
  await page.locator(".detail-title").click();
  await expect.poll(() => saved(tasks[1])).toContain("94, 178, 125");
  await page.reload(); await open(tasks[1]);
  assert.equal(await color("绿色重点"), green); assert.equal(await color("黄色重点"), yellow);
  assert.equal(await color("正常文字"), red);
  await select("绿色重点"); await highlighter.click();
  await expect(menu).toBeVisible();
  assert.equal((await menu.innerText()).trim(), "", "Palette shows color swatches and an eraser without text labels");
  await expect(menu.getByRole("button")).toHaveCount(4);
  await page.screenshot({ path: join(build, "highlight-menu-dark.png") });
  await page.keyboard.press("Escape"); await expect(menu).toHaveCount(0); await expect(editor).toBeVisible();
  await page.keyboard.press("Enter"); await expect(menu).toBeVisible();
  await page.keyboard.press("Tab"); await page.keyboard.press("Enter");
  assert.equal(await color("绿色重点"), green);
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await highlighter.click(); await expect(menu).toBeVisible();
  await page.screenshot({ path: join(build, "highlight-menu-light.png") });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await select("绿色重点"); await highlighter.click(); await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844);
  await menu.getByRole("button", { name: "红色荧光笔" }).click();
  assert.equal(await color("绿色重点"), red);
  assert.deepEqual(errors, []);
  console.log("PASS: yellow/green/red, recolor/clear, native undo/redo, caret typing, save/reopen, native copy/paste, keyboard/Escape, light/dark and phone viewport; disposable data only");
} finally {
  await browser.close(); await app.close(); db.close();
  assert.ok(resolve(fixture).startsWith(resolve(tmpdir()) + sep) && fixture.includes("zhixu-highlight-"));
  rmSync(fixture, { recursive: true, force: true });
}
