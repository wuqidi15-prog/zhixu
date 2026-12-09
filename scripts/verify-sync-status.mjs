// Run after building, optionally passing the path to an isolated build directory.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, devices, expect } from "@playwright/test";

const fixture = mkdtempSync(join(tmpdir(), "zhixu-sync-status-"));
Object.assign(process.env, { NODE_ENV: "test", DATA_DIR: fixture, LOG_DIR: fixture,
  VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" });
const build = resolve(process.argv[2] ?? "dist");
const { app } = await import(pathToFileURL(join(build, "server/index.js")));
const { db } = await import(pathToFileURL(join(build, "server/db.js")));
let failPull = true;
app.addHook("onRequest", async (req, reply) => {
  if (failPull && req.url.startsWith("/api/v1/sync/pull")) return reply.code(503).send({});
});
const origin = await app.listen({ host: "127.0.0.1", port: 0 });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const phone = await browser.newContext({ ...devices["Pixel 5"], viewport: { width: 360, height: 800 }, timezoneId: "Asia/Shanghai" });
  const credentials = { username: "sync-test", password: "only-for-disposable-test" };
  assert.equal((await phone.request.post(origin + "/api/v1/session/setup", { data: credentials })).status(), 200);
  const page = await phone.newPage();
  await page.clock.setFixedTime(new Date("2026-11-04T09:12:00+08:00"));
  await page.goto(origin);
  const pill = page.locator(".sync-pill:visible");
  await expect(pill).toContainText("尚未成功同步");
  await expect(pill).toContainText("同步失败");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  failPull = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(pill).toHaveText("上次同步 09:12");

  await phone.setOffline(true);
  await page.clock.setFixedTime(new Date("2026-11-05T10:34:00+08:00"));
  await page.getByRole("button", { name: /这一天还没有任务/ }).click();
  await expect(pill).toContainText("待上传 1 条");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(pill).toContainText("上次同步 11/4 09:12");
  await expect(pill).toContainText("离线可用 · 待上传 1 条");
  const rect = await pill.boundingBox();
  assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= 360);
  assert.ok(await pill.evaluate(el => el.scrollWidth <= el.clientWidth));
  failPull = true;
  await phone.setOffline(false);
  await expect(pill).toContainText("同步失败 · 待上传 1 条");
  await expect(pill).toContainText("上次同步 11/4 09:12");
  failPull = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(pill).toHaveText("上次同步 10:34");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entities WHERE entity_type='task'").get().n, 1);
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  assert.equal((await desktop.request.post(origin + "/api/v1/session/login", { data: credentials })).status(), 200);
  const pc = await desktop.newPage();
  await pc.goto(origin);
  await expect(pc.locator(".calendar-header .sync-pill:visible")).toHaveText(/^上次同步 \d\d:\d\d$/);
  await pc.getByRole("button", { name: "回收站", exact: true }).click();
  await expect(pc.locator(".topbar .sync-pill:visible")).toHaveText(/^上次同步 \d\d:\d\d$/);
  console.log("PASS: first failure, real sync, offline edit/reopen, older date, failed retry, recovered upload, desktop calendar and task header");
} finally {
  await browser.close();
  await app.close();
  db.close();
  rmSync(fixture, { recursive: true, force: true });
}
