// Native Chrome editing and persistence against a disposable API/database.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-renumber-"));
Object.assign(process.env, { NODE_ENV: "test", DATA_DIR: fixture, LOG_DIR: fixture,
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
const build = resolve(process.argv[2] ?? "dist");
const { app } = await import(pathToFileURL(join(build, "server/index.js")));
const { db } = await import(pathToFileURL(join(build, "server/db.js")));
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 },
    timezoneId: "Asia/Shanghai", serviceWorkers: "block", colorScheme: "dark" });
  const setup = await context.request.post(origin + "/api/v1/session/setup", {
    data: { username: "renumber-fixture", password: "disposable-renumber-only-123" }
  });
  assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const task = {
    id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title: "编号续接验收", note: 'richhtml:<div>本周汇报</div><ol><li data-indent-level="1">准备 <span style="background-color: rgb(94, 178, 125)">OK</span></li><li data-indent-level="1">示例目录校对</li><li data-indent-level="1"><b>样稿</b>：检查初版封面图</li></ol><!-- split -->\n<ol start="5"><li data-indent-level="1">封面图：样稿说明</li><li data-indent-level="1"><span style="background-color: rgb(218, 105, 105)">进度</span>：页数</li><li data-indent-level="1"><span style="background-color: rgb(94, 178, 125)">成果</span>：版式</li></ol><hr><ol start="10"><li>独立列表</li></ol>',
    listId: "00000000-0000-4000-8000-000000000001", tagIds: [], status: "active",
    priority: 0, pinned: false, allDay: true, date, timezone: "Asia/Shanghai", sortOrder: 0
  };
  const pushed = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken }, data: { operations: [{
      operationId: crypto.randomUUID(), deviceId: "renumber-fixture", entityType: "task",
      entityId: task.id, action: "upsert", baseVersion: 0, entity: task
    }] }
  });
  assert.equal(pushed.status(), 200);
  assert.deepEqual((await pushed.json()).conflicts, []);
  const page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  async function open() {
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(editor).toBeVisible();
  }
  const numbering = () => editor.evaluate(el => Array.from(el.querySelectorAll("ol")).map(list =>
    Array.from(list.children).filter(item => item.tagName === "LI").map((item, i) =>
      `${list.start + i}. ${item.textContent}`)));
  const saved = () => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json).note;
  await page.goto(origin); await open();
  const initial = await numbering();
  assert.deepEqual(initial.map(list => list[0].split(". ")[0]), ["1", "5", "10"]);
  const originalText = await editor.textContent();
  await editor.evaluate(el => {
    el.focus(); const range = document.createRange(); range.setStart(el.querySelector("b").firstChild, 0);
    range.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  await page.keyboard.press("Backspace");
  const expected = [initial[0].slice(0, 2), ["3. 封面图：样稿说明", "4. 进度：页数", "5. 成果：版式"], initial[2]];
  assert.deepEqual(await numbering(), expected);
  assert.equal(await editor.textContent(), originalText);
  const plain = editor.locator('div[data-indent-level="1"]').filter({ hasText: "样稿：检查初版封面图" });
  await expect(plain).toHaveCount(1);
  await expect(plain.locator("b")).toHaveText("样稿");
  assert.equal(await editor.evaluate(el => {
    const selection = getSelection(), block = el.querySelector('div[data-indent-level="1"]');
    const before = document.createRange(); before.selectNodeContents(block);
    before.setEnd(selection.anchorNode, selection.anchorOffset);
    return selection.isCollapsed && before.toString() === "" && block.contains(selection.anchorNode);
  }), true, "Caret remains at the start of the ordinary paragraph");
  await page.keyboard.press("Control+z"); assert.deepEqual(await numbering(), initial);
  await page.keyboard.press("Control+Shift+z"); assert.deepEqual(await numbering(), expected);
  await page.locator(".detail-title").click();
  await expect.poll(saved).toContain('<ol start="3">');
  await page.reload(); await open();
  assert.deepEqual(await numbering(), expected);
  assert.equal(await editor.textContent(), originalText);
  await expect(editor.locator("b")).toHaveText("样稿");
  await expect(editor.locator("span").filter({ hasText: /^进度$/ })).toHaveCSS("background-color", "rgb(218, 105, 105)");
  await expect(editor.locator("span").filter({ hasText: /^成果$/ })).toHaveCSS("background-color", "rgb(94, 178, 125)");
  await page.screenshot({ path: join(build, "list-renumber-verified.png") });
  assert.deepEqual(errors, []);
  console.log("PASS: native Backspace changes split sequence 1,2,3/5,6,7 to 1,2/3,4,5; text, indent, highlights, caret, unrelated restart, undo/redo and saved reload preserved; disposable database only");
} finally {
  await browser.close(); await app.close(); db.close();
  assert.ok(resolve(fixture).startsWith(resolve(tmpdir()) + sep) && fixture.includes("zhixu-renumber-"));
  rmSync(fixture, { recursive: true, force: true });
}
