// Real Chrome + disposable API/database: never modify the user's tasks.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-popover-move-"));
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
  const setup = await context.request.post(origin + "/api/v1/session/setup", {
    data: { username: "move-fixture", password: "disposable-move-only-123" }
  });
  assert.equal(setup.status(), 200);
  const { csrfToken } = await setup.json();
  const stamp = new Date().toISOString();
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
  const task = { id: crypto.randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title: "拖动窗口测试", note: "richhtml:<div><b>本周汇报</b></div><ul><li>拖动后继续编辑</li><li>其他内容保持不变</li></ul>",
    listId: "00000000-0000-4000-8000-000000000001", tagIds: [], status: "active",
    priority: 0, pinned: false, allDay: true, date, timezone: "Asia/Shanghai", sortOrder: 0 };
  const push = await context.request.post(origin + "/api/v1/sync/push", {
    headers: { "X-CSRF-Token": csrfToken }, data: { operations: [{
      operationId: crypto.randomUUID(), deviceId: "move-fixture", entityType: "task",
      entityId: task.id, action: "upsert", baseVersion: 0, entity: task
    }] }
  });
  assert.equal(push.status(), 200);
  assert.deepEqual((await push.json()).conflicts, []);
  const saved = () => JSON.parse(db.prepare("SELECT data_json FROM entities WHERE entity_id=?").get(task.id).data_json);
  const original = saved();
  const page = await context.newPage();
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(origin);
  const panel = page.locator(".calendar-popover");
  const header = panel.locator(".calendar-popover-header");
  const editor = page.getByRole("textbox", { name: "任务备注", exact: true });
  async function open() {
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await expect(panel).toBeVisible();
  }
  async function headerPoint() {
    const dateBox = await panel.getByRole("button", { name: "调整日期和时间", exact: true }).boundingBox();
    const deleteBox = await panel.getByRole("button", { name: "移入回收站", exact: true }).boundingBox();
    return { x: (dateBox.x + dateBox.width + deleteBox.x) / 2, y: dateBox.y + dateBox.height / 2 };
  }
  async function drag(dx, dy, locator) {
    const box = locator && await locator.boundingBox();
    const start = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : await headerPoint();
    await page.mouse.move(start.x, start.y); await page.mouse.down();
    await page.mouse.move(start.x + dx, start.y + dy, { steps: 12 }); await page.mouse.up();
    await expect(panel).toBeVisible();
    return panel.boundingBox();
  }
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 2, `${actual} != ${expected}`);
  function inside(box) {
    const view = page.viewportSize();
    assert.ok(box.x >= 23 && box.y >= 23 && box.x + box.width <= view.width - 23
      && box.y + box.height <= view.height - 23, JSON.stringify({ box, view }));
  }
  await open();
  const initial = await panel.boundingBox();
  await expect(header).toHaveCSS("cursor", "grab");
  const moved = await drag(120, 70);
  near(moved.x, initial.x + 120); near(moved.y, initial.y + 70);
  near(moved.width, initial.width); near(moved.height, initial.height);
  await page.mouse.move(20, 20); assert.deepEqual(await panel.boundingBox(), moved);
  assert.deepEqual(saved(), original, "Moving does not save or mutate task data");

  await panel.getByRole("button", { name: "调整日期和时间", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "调整日期和时间" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "调整日期和时间" })).toHaveCount(0);
  assert.deepEqual(await panel.boundingBox(), moved, "Date control does not drag");

  await panel.getByRole("button", { name: "更多操作", exact: true }).click();
  await expect(page.getByRole("menu", { name: "更多操作", exact: true })).toBeVisible();
  await drag(-40, -30);
  await expect(page.getByRole("menu", { name: "更多操作", exact: true })).toHaveCount(0);
  const beforeResize = await panel.boundingBox();
  const resized = await drag(80, 50, panel.locator(".calendar-resize-handle"));
  near(resized.width, beforeResize.width + 80); near(resized.height, beforeResize.height + 50);
  near(resized.x, beforeResize.x); near(resized.y, beforeResize.y);
  const afterResizeMove = await drag(-110, -80);
  near(afterResizeMove.width, resized.width); near(afterResizeMove.height, resized.height);
  near(afterResizeMove.x, resized.x - 110); near(afterResizeMove.y, resized.y - 80);
  await page.screenshot({ path: join(build, "popover-moved-verified.png") });

  const bottomRight = await drag(3000, 3000); inside(bottomRight);
  near(bottomRight.x + bottomRight.width, 1416); near(bottomRight.y + bottomRight.height, 976);
  const topLeft = await drag(-3000, -3000); inside(topLeft); near(topLeft.x, 24); near(topLeft.y, 24);
  await drag(250, 160);
  const point = await headerPoint();
  await page.mouse.move(point.x, point.y); await page.mouse.down();
  await page.mouse.move(point.x + 40, point.y + 40);
  await expect(header).toHaveCSS("cursor", "grabbing");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(header).toHaveCSS("cursor", "grab");
  const afterBlur = await panel.boundingBox();
  await page.mouse.move(point.x + 70, point.y + 70); await page.mouse.up();
  assert.deepEqual(await panel.boundingBox(), afterBlur, "Losing focus ends drag");

  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(async () => { const b = await panel.boundingBox(); return b.x + b.width <= 877 && b.y + b.height <= 577; }).toBe(true);
  inside(await panel.boundingBox());
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel.locator(".calendar-resize-handle")).toBeHidden();
  await expect.poll(() => panel.evaluate(el => el.style.position)).toBe("");
  const mobile = await panel.boundingBox();
  assert.ok(mobile.x >= 0 && mobile.x + mobile.width <= 390);
  assert.deepEqual(await drag(30, 60), mobile, "Phone layout stays centered and does not drag");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await drag(90, 40);
  const beforeEdit = await panel.boundingBox();
  await editor.click(); await page.keyboard.press("Control+End"); await page.keyboard.insertText("，可以继续编辑");
  assert.deepEqual(await panel.boundingBox(), beforeEdit, "Editing does not move panel");
  await page.locator(".detail-title").click();
  await expect.poll(() => saved().note).toContain("可以继续编辑");
  await panel.getByRole("button", { name: "完成任务", exact: true }).click();
  await expect(panel.getByRole("button", { name: "恢复任务", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "恢复任务", exact: true }).click();
  await expect(panel.getByRole("button", { name: "完成任务", exact: true })).toBeVisible();
  assert.deepEqual(await panel.boundingBox(), beforeEdit, "Checkbox remains a control");
  await page.mouse.click(5, 5); await expect(panel).toHaveCount(0);
  await open(); await expect(editor).toContainText("可以继续编辑");
  const reopened = await panel.boundingBox(); near(reopened.x, initial.x); near(reopened.y, initial.y);
  await panel.getByRole("button", { name: "移入回收站", exact: true }).click();
  await expect(panel).toHaveCount(0); await expect.poll(() => saved().deletedAt).toBeTruthy();
  assert.deepEqual(errors, []);
  console.log("PASS: drag/release, all viewport edges, resize + move, date/complete/delete controls, menu, blur cleanup, responsive/phone layout, editor save/reopen and backdrop close; isolated Chrome/API data only");
} finally {
  await browser.close(); await app.close(); db.close();
  assert.ok(resolve(fixture).startsWith(resolve(tmpdir()) + sep) && fixture.includes("zhixu-popover-move-"));
  rmSync(fixture, { recursive: true, force: true });
}
