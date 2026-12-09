// Run against the unzipped release on Windows, outside the development checkout.
// The only writable app state belongs to a disposable profile.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

if (!process.argv[2]) throw Error("Usage: node scripts/verify-windows-distribution.mjs <unpacked release directory>");
const root = await realpath(process.argv[2]);
const application = path.join(root, "application");
const executable = path.join(application, "runtime", "node.exe");
const entry = path.join(application, "dist", "server", "index.js");
assert.ok((await stat(executable)).isFile() && (await stat(entry)).isFile(), "Missing release runtime or server");

// An external node_modules would mask a dependency missing from the ZIP.
for (let ancestor = root; ; ancestor = path.dirname(ancestor)) {
  const entries = await readdir(ancestor);
  assert.ok(!entries.some(name => name.toLowerCase() === "node_modules"), "Extract away from development node_modules: " + ancestor);
  if (path.dirname(ancestor) === ancestor) break;
}
async function checkPackage(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    const relative = path.relative(root, file);
    assert.ok(!entry.isSymbolicLink(), "Release contains a link: " + relative);
    assert.ok(!/^\.env(?:$|\.)|\.sqlite(?:$|-)|\.log$|^my-checklist-.+\.zip$/i.test(entry.name), "Unexpected private file: " + relative);
    if (entry.isDirectory()) {
      if (directory === root || directory === application) {
        assert.ok(!/^(data|logs|backups|attachments|outputs|\.git)$/i.test(entry.name), "Unexpected profile directory: " + relative);
      }
      await checkPackage(file);
    }
  }
}
await checkPackage(root);

const probe = net.createServer();
await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
const origin = "http://127.0.0.1:" + port;
const temp = await realpath(tmpdir());
const profile = await mkdtemp(path.join(temp, "zhixu-dist-"));
const vapid = createECDH("prime256v1");
vapid.generateKeys();
const publicKey = vapid.getPublicKey().toString("base64url");
const appEnvironment = {
  SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp,
  PATH: [path.dirname(executable), path.join(process.env.SystemRoot, "System32")].join(path.delimiter),
  NODE_ENV: "production", HOST: "127.0.0.1", PORT: String(port), APP_ORIGIN: origin,
  DATA_DIR: path.join(profile, "data"), LOG_DIR: path.join(profile, "logs"),
  SESSION_SECRET: randomBytes(48).toString("base64url"),
  VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: vapid.getPrivateKey().toString("base64url")
};

let child, stopped, stderr;
async function stop() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
  await stopped;
  child = undefined;
}
async function start(setupRequired) {
  stderr = "";
  child = spawn(executable, ["--no-global-search-paths", entry], {
    cwd: profile, env: appEnvironment, windowsHide: true, stdio: ["ignore", "ignore", "pipe"]
  });
  let error;
  child.on("error", value => { error = value; });
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
  stopped = new Promise(resolve => child.once("close", resolve));
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    if (error) throw error;
    if (child.exitCode !== null || child.signalCode !== null) throw Error("Bundled server exited: " + stderr);
    let me;
    try {
      const response = await fetch(origin + "/api/v1/session/me", { signal: AbortSignal.timeout(700) });
      me = await response.json();
    } catch { await wait(120); continue; }
    // Never issue writes to a different service that acquired the test port.
    assert.equal(me.vapidPublicKey, publicKey, "Unexpected service at verification port");
    assert.equal(me.setupRequired, setupRequired);
    assert.equal(me.authenticated, false);
    return;
  }
  throw Error("Bundled server startup timed out: " + stderr);
}
async function request(route, options = {}, status = 200) {
  const response = await fetch(origin + route, { ...options, signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, status, route);
  return response;
}
function post(body, session) {
  return { method: "POST", headers: {
    "Content-Type": "application/json",
    ...(session && { Cookie: session.cookie, "X-CSRF-Token": session.csrf })
  }, body: JSON.stringify(body) };
}
async function signIn(endpoint, credentials) {
  const response = await request("/api/v1/session/" + endpoint, post(credentials));
  const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
  const body = await response.json();
  assert.ok(cookie && body.authenticated && body.csrfToken && body.username === credentials.username, endpoint);
  return { cookie, csrf: body.csrfToken };
}
async function pull(session) {
  return (await request("/api/v1/sync/pull", { headers: { Cookie: session.cookie } })).json();
}

const browserCheck = process.argv.includes("--browser");
let browser;
async function freshPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: "Asia/Shanghai", serviceWorkers: "block" });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin);
  return page;
}

try {
  await start(true);
  const html = await (await request("/")).text();
  assert.match(html, /<title>知序<\/title>/);
  const paths = new Set([...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map(match => match[1]));
  assert.ok([...paths].some(p => /\/assets\/index-.+\.js$/.test(p)));
  assert.ok([...paths].some(p => /\/assets\/index-.+\.css$/.test(p)));
  paths.add("/sw.js");
  for (const link of paths) {
    const expected = await readFile(path.join(application, "dist", "client", new URL(link, origin).pathname));
    assert.deepEqual(Buffer.from(await (await request(link)).arrayBuffer()), expected, link);
  }
  const manifest = await (await request("/manifest.webmanifest")).json();
  assert.equal(manifest.name, "知序");
  await request("/api/v1/sync/pull", {}, 401);
  const credentials = { username: "distribution-test", password: randomBytes(24).toString("base64url") };
  let session;
  if (browserCheck) {
    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await freshPage();
    await page.getByRole("heading", { name: "知序", exact: true }).waitFor();
    await page.getByLabel("用户名").fill(credentials.username);
    await page.getByLabel("密码").fill(credentials.password);
    await page.getByRole("button", { name: "创建并进入" }).click();
    await page.locator(".fc").waitFor();
    await page.context().close();
    session = await signIn("login", credentials);
  } else {
    session = await signIn("setup", credentials);
  }
  const pristine = await pull(session);
  assert.equal(pristine.changes.filter(c => c.entityType === "task").length, 0);
  const inbox = pristine.changes.find(c => c.entityType === "list" && c.entity?.isInbox);
  assert.ok(inbox, "Fresh account must have its own inbox");
  const stamp = new Date().toISOString();
  const task = { id: randomUUID(), version: 0, createdAt: stamp, updatedAt: stamp, deletedAt: null,
    title: "安装包保存验收", note: "richhtml:<b>独立电脑数据</b>", listId: inbox.entityId,
    tagIds: [], status: "active", priority: 0, pinned: false, allDay: true,
    date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date()),
    timezone: "Asia/Shanghai", sortOrder: 0 };
  const operation = { operations: [{ operationId: randomUUID(), deviceId: "package-test", entityType: "task",
    entityId: task.id, action: "upsert", baseVersion: 0, entity: task }] };
  const pushed = await (await request("/api/v1/sync/push", post(operation, session))).json();
  assert.deepEqual(pushed.conflicts, []);
  assert.ok(pushed.applied.some(item => item.entityId === task.id));
  const backup = await (await request("/api/v1/backups", post({}, session))).json();
  assert.ok(backup.size > 100 && backup.name.endsWith(".zip"), "Independent backup creation");

  await stop();
  await start(false);
  await request("/api/v1/sync/pull", {}, 401);
  const newSession = await signIn("login", credentials);
  const changes = await pull(newSession);
  const restored = changes.changes.find(c => c.entityType === "task" && c.entityId === task.id)?.entity;
  assert.equal(restored?.title, task.title);
  assert.equal(restored.note, task.note);
  if (browserCheck) {
    const page = await freshPage();
    await page.getByLabel("用户名").fill(credentials.username);
    await page.getByLabel("密码").fill(credentials.password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.locator(".calendar-event").getByText(task.title, { exact: true }).click();
    await page.getByRole("textbox", { name: "任务备注", exact: true }).getByText("独立电脑数据").waitFor();
    console.log("PASS: new Chrome profiles rendered registration, calendar, login and saved rich task after restart.");
  }
  console.log("PASS: bundled node, isolated dependency resolution, release file boundaries, brand/assets, first signup, access controls, backup, task persistence and login after restart.");
} finally {
  try { await browser?.close(); } finally { await stop(); }
  assert.equal(path.dirname(profile), temp);
  assert.ok(path.basename(profile).startsWith("zhixu-dist-"));
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
}
