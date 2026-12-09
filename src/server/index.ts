import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import { config } from "./config.js";
import {
  checkRateLimit,
  clearSession,
  createAccount,
  isLoopbackHost,
  issueSession,
  readSession,
  requireCsrf,
  requireSession,
  resetRateLimit,
  setupRequired,
  verifyCredentials
} from "./auth.js";
import { createBackup, listBackups, runNightlyBackup, verifyBackup } from "./backup.js";
import { addAudit, cleanupExpiredData, db, ensureInbox, pullChanges } from "./db.js";
import { exportSnapshot, sendCsvArchive } from "./exports.js";
import { savePushSubscription, scanAndSendReminders, sendTestNotification } from "./notifications.js";
import { PushNotificationError } from "./push-errors.js";
import { applySyncOperations } from "./sync.js";
import { writeLog } from "./logger.js";
import { addSyncSubscriber, broadcastSyncChange } from "./realtime.js";
import { syncOperationSchema } from "../shared/validation.js";
import { OfficeTickets } from "./office-tickets.js";

const officeTickets = new OfficeTickets();
const officeMime: Record<string, string> = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword'
};

const app = Fastify({
  logger: false,
  bodyLimit: 2 * 1024 * 1024
});
const requestStartedAt = new Map<string, number>();

await app.register(cookie);
await app.register(multipart, {
  limits: { fileSize: config.attachmentLimit, files: 1, fields: 5 }
});

app.addHook("onRequest", async (request) => {
  requestStartedAt.set(request.id, Date.now());
});

app.addHook("onResponse", async (request, reply) => {
  const startedAt = requestStartedAt.get(request.id) ?? Date.now();
  requestStartedAt.delete(request.id);
  writeLog("info", "request", {
    method: request.method,
    path: request.url.split("?")[0],
    statusCode: reply.statusCode,
    durationMs: Date.now() - startedAt
  });
});

app.addHook("onSend", async (_request, reply) => {
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Referrer-Policy", "no-referrer");
  reply.header("X-Frame-Options", "DENY");
  reply.header(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://*.push.apple.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  );
});

app.setErrorHandler((error, _request, reply) => {
  writeLog("error", "request failed", {
    code: (error as { code?: string }).code ?? "UNKNOWN",
    errorMessage: error instanceof Error ? error.message : String(error)
  });
  if (error instanceof PushNotificationError) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message });
  }
  if ((error as { code?: string }).code === "FST_REQ_FILE_TOO_LARGE") {
    return reply.code(413).send({ code: "ATTACHMENT_TOO_LARGE", message: "附件不能超过 20 MB" });
  }
  if (error instanceof z.ZodError) {
    return reply.code(400).send({ code: "VALIDATION_ERROR", message: "提交的数据格式不正确", details: error.issues });
  }
  return reply.code(500).send({ code: "INTERNAL_ERROR", message: "服务器处理失败，请稍后重试" });
});

app.get("/api/v1/health", async () => ({
  status: "ok",
  time: new Date().toISOString(),
  setupRequired: setupRequired()
}));

app.get("/api/v1/session/me", async (request) => {
  const session = readSession(request);
  return {
    authenticated: Boolean(session),
    setupRequired: setupRequired(),
    username: session?.username,
    csrfToken: session?.csrfToken,
    vapidPublicKey: config.vapidPublicKey || undefined,
    serverTime: new Date().toISOString()
  };
});

app.post("/api/v1/session/setup", async (request, reply) => {
  if (!setupRequired()) return reply.code(409).send({ code: "SETUP_COMPLETE", message: "账户已经创建" });
  if (!isLoopbackHost(request)) {
    return reply.code(403).send({ code: "LOCAL_SETUP_ONLY", message: "首次设置只能在本机通过 localhost 完成" });
  }
  const body = z.object({
    username: z.string().trim().min(2).max(50),
    password: z.string().min(8).max(200)
  }).parse(request.body);
  await createAccount(body.username, body.password);
  ensureInbox();
  addAudit("account.setup", "system", "account", "localhost", { username: body.username });
  const csrfToken = issueSession(body.username, request, reply);
  return { authenticated: true, username: body.username, csrfToken };
});

app.post("/api/v1/session/login", async (request, reply) => {
  const limit = checkRateLimit(request.ip);
  if (!limit.allowed) {
    reply.header("Retry-After", limit.retryAfter);
    return reply.code(429).send({ code: "LOGIN_RATE_LIMITED", message: "登录尝试过多，请稍后再试" });
  }
  const body = z.object({
    username: z.string().trim().min(1).max(50),
    password: z.string().min(1).max(200)
  }).parse(request.body);
  const accountUsername = await verifyCredentials(body.username, body.password);
  if (!accountUsername) {
    return reply.code(401).send({ code: "INVALID_CREDENTIALS", message: "用户名或密码错误" });
  }
  resetRateLimit(request.ip);
  const csrfToken = issueSession(accountUsername, request, reply);
  return { authenticated: true, username: accountUsername, csrfToken };
});

app.post("/api/v1/session/logout", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  clearSession(request, reply);
  return { ok: true };
});

app.get("/api/v1/sync/pull", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  const query = z.object({
    cursor: z.coerce.number().int().nonnegative().default(0),
    limit: z.coerce.number().int().min(1).max(500).default(500),
    trashSnapshot: z.enum(["0", "1"]).optional()
  }).parse(request.query);
  return pullChanges(query.cursor, query.limit, query.trashSnapshot === "1");
});

app.get("/api/v1/sync/events", (request, reply) => {
  if (!requireSession(request, reply)) return;
  requestStartedAt.delete(request.id);
  reply.hijack();
  reply.raw.statusCode = 200;
  reply.raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
  reply.raw.setHeader("Connection", "keep-alive");
  reply.raw.setHeader("X-Accel-Buffering", "no");
  reply.raw.flushHeaders();
  addSyncSubscriber(reply.raw);
  writeLog("info", "sync realtime connected", {
    deviceId: String(request.headers["x-device-id"] ?? "unknown")
  });
});

app.post("/api/v1/sync/push", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const body = z.object({ operations: z.array(syncOperationSchema).min(1).max(200) }).parse(request.body);
  const result = applySyncOperations(body.operations);
  if (result.applied.some((applied) => applied.changed !== false)) {
    broadcastSyncChange(
      String(request.headers["x-device-id"] ?? body.operations[0]?.deviceId ?? "unknown"),
      String(request.headers["x-client-instance-id"] ?? "")
    );
  }
  return result;
});

app.get("/api/v1/attachments", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  const query = z.object({ taskId: z.string().uuid() }).parse(request.query);
  return db.prepare(
    `SELECT id, task_id AS taskId, original_name AS originalName, content_type AS contentType,
            size, sha256, created_at AS createdAt, deleted_at AS deletedAt
     FROM attachments WHERE task_id = ? AND deleted_at IS NULL ORDER BY created_at`
  ).all(query.taskId);
});

app.post("/api/v1/attachments", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const part = await request.file();
  if (!part) return reply.code(400).send({ code: "FILE_REQUIRED", message: "请选择附件" });
  const taskIdField = part.fields.taskId;
  const taskIdValue = taskIdField && !Array.isArray(taskIdField) && "value" in taskIdField
    ? taskIdField.value
    : undefined;
  const taskId = z.string().uuid().parse(taskIdValue);
  const bytes = await part.toBuffer();
  if (bytes.length > config.attachmentLimit) {
    return reply.code(413).send({ code: "ATTACHMENT_TOO_LARGE", message: "附件不能超过 20 MB" });
  }
  const id = crypto.randomUUID();
  const storedName = `${id}.bin`;
  const originalName = path.basename(part.filename).replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(0, 240) || "attachment";
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  fs.writeFileSync(path.join(config.dataDir, "attachments", storedName), bytes, { flag: "wx" });
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO attachments(id, task_id, stored_name, original_name, content_type, size, sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, taskId, storedName, originalName, part.mimetype || "application/octet-stream", bytes.length, sha256, createdAt);
  addAudit("attachment.create", "attachment", id, String(request.headers["x-device-id"] ?? "unknown"), { taskId, size: bytes.length });
  broadcastSyncChange(String(request.headers["x-device-id"] ?? "unknown"));
  reply.code(201);
  return { id, taskId, originalName, contentType: part.mimetype, size: bytes.length, sha256, createdAt };
});

app.get("/api/v1/attachments/:id", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  const id = z.string().uuid().parse((request.params as { id: string }).id);
  const row = db.prepare(
    "SELECT stored_name, original_name, content_type, size FROM attachments WHERE id = ? AND deleted_at IS NULL"
  ).get(id) as { stored_name: string; original_name: string; content_type: string; size: number } | undefined;
  if (!row) return reply.code(404).send({ code: "ATTACHMENT_NOT_FOUND", message: "附件不存在" });
  reply.type(row.content_type);
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Content-Length", row.size);
  const previewable = /^(image\/(?:png|jpeg|gif|webp|avif|heic|heif))$/i.test(row.content_type);
  reply.header("Content-Disposition", `${previewable ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  return reply.send(fs.createReadStream(path.join(config.dataDir, "attachments", row.stored_name)));
});

app.post("/api/v1/attachments/:id/open-office", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const id = z.string().uuid().parse((request.params as { id: string }).id);
  const row = db.prepare("SELECT original_name FROM attachments WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { original_name: string } | undefined;
  if (!row) return reply.code(404).send({ message: "附件不存在" });
  const ext = path.extname(row.original_name).toLowerCase();
  if (!officeMime[ext]) return reply.code(400).send({ message: "仅支持 Word 和 Excel 附件" });
  const ticket = officeTickets.issue(id, readSession(request)!.csrfToken);
  reply.header("Cache-Control", "no-store");
  return { path: `/api/v1/office-file/${id}/${encodeURIComponent(row.original_name)}?ticket=${ticket}`, application: ext.startsWith('.xls') ? 'excel' : 'word' };
});

// Office does not share the browser's session cookie. This read-only route accepts
// only a short-lived ticket issued after login + CSRF validation, scoped to one file.
app.get("/api/v1/office-file/:id/:name", async (request, reply) => {
  reply.header("Cache-Control", "private, no-store");
  const { id, name } = request.params as { id: string; name: string };
  const ticket = (request.query as { ticket?: unknown }).ticket;
  const csrfToken = typeof ticket === 'string' ? officeTickets.read(ticket, id) : null;
  if (!csrfToken || !db.prepare("SELECT 1 FROM sessions WHERE csrf_token = ? AND expires_at > ?").get(csrfToken, new Date().toISOString())) {
    return reply.code(401).send({ message: "打开链接已失效，请在清单中重新点击附件" });
  }
  const row = db.prepare("SELECT stored_name, original_name, size FROM attachments WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { stored_name: string; original_name: string; size: number } | undefined;
  if (!row || row.original_name !== name || !officeMime[path.extname(row.original_name).toLowerCase()]) return reply.code(404).send({ message: "附件不存在" });
  reply.type(officeMime[path.extname(row.original_name).toLowerCase()]);
  reply.header("Content-Length", row.size);
  reply.header("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  return reply.send(fs.createReadStream(path.join(config.dataDir, "attachments", row.stored_name)));
});

app.delete("/api/v1/attachments/:id", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const id = z.string().uuid().parse((request.params as { id: string }).id);
  const deletedAt = new Date().toISOString();
  const result = db.prepare("UPDATE attachments SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(deletedAt, id);
  addAudit("attachment.delete", "attachment", id, String(request.headers["x-device-id"] ?? "unknown"), {});
  if (result.changes > 0) broadcastSyncChange(String(request.headers["x-device-id"] ?? "unknown"));
  return { ok: true, deletedAt };
});

app.post("/api/v1/push/subscribe", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const body = z.object({
    deviceId: z.string().min(1).max(100),
    subscription: z.object({
      endpoint: z.string().url(),
      keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) })
    })
  }).parse(request.body);
  return { id: savePushSubscription(body.deviceId, body.subscription) };
});

app.post("/api/v1/push/test", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const body = z.object({ subscriptionId: z.string().uuid() }).parse(request.body);
  await sendTestNotification(body.subscriptionId);
  return { ok: true };
});

app.delete("/api/v1/push/:id", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const id = z.string().uuid().parse((request.params as { id: string }).id);
  db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(id);
  return { ok: true };
});

app.get("/api/v1/exports/json", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  reply.header("Content-Disposition", `attachment; filename="my-checklist-${new Date().toISOString().slice(0, 10)}.json"`);
  return exportSnapshot();
});

app.get("/api/v1/exports/csv", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  sendCsvArchive(reply);
});

app.get("/api/v1/backups", async (request, reply) => {
  if (!requireSession(request, reply)) return;
  return listBackups();
});

app.post("/api/v1/backups", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  return createBackup();
});

app.post("/api/v1/backups/verify", async (request, reply) => {
  if (!requireCsrf(request, reply)) return;
  const body = z.object({ name: z.string().min(1).max(300) }).parse(request.body);
  return verifyBackup(body.name);
});

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../client");
if (fs.existsSync(clientRoot)) {
  await app.register(fastifyStatic, {
    root: clientRoot,
    wildcard: false,
    cacheControl: false,
    setHeaders(response, filePath) {
      const name = path.basename(filePath);
      if (name === "index.html" || name === "sw.js" || name === "manifest.webmanifest") {
        response.setHeader("Cache-Control", "no-store, must-revalidate");
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    }
  });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ code: "NOT_FOUND", message: "接口不存在" });
    }
    const requestedPath = request.url.split("?")[0];
    const staleAsset = requestedPath.match(/^\/assets\/index-[A-Za-z0-9_-]+\.(js|css)$/);
    if (staleAsset) {
      const indexHtml = fs.readFileSync(path.join(clientRoot, "index.html"), "utf8");
      const extension = staleAsset[1];
      const currentAsset = indexHtml.match(new RegExp(`/assets/index-[A-Za-z0-9_-]+\\.${extension}`))?.[0];
      if (currentAsset) {
        const assetPath = path.join(clientRoot, ...currentAsset.split("/").filter(Boolean));
        if (fs.existsSync(assetPath)) {
          return reply
            .header("Cache-Control", "no-store")
            .type(extension === "js" ? "application/javascript" : "text/css")
            .send(fs.createReadStream(assetPath));
        }
      }
    }
    return reply.sendFile("index.html");
  });
}

ensureInbox();
// Starting/restarting after an update must not immediately prune user data.
// Retention remains scheduled below, independently of deploying a new build.
setInterval(() => void scanAndSendReminders().catch((error) => writeLog("error", "reminder scan failed", { errorMessage: String(error) })), 60_000).unref();
setInterval(() => {
  try {
    if (cleanupExpiredData() > 0) broadcastSyncChange("system-trash-retention");
  } catch (error) {
    writeLog("error", "trash cleanup failed", { errorMessage: String(error) });
  }
}, 6 * 60 * 60_000).unref();
setInterval(() => void runNightlyBackup().catch((error) => writeLog("error", "nightly backup failed", { errorMessage: String(error) })), 30 * 60_000).unref();

if (process.env.NODE_ENV !== "test") {
  await app.listen({ host: config.host, port: config.port });
  writeLog("info", "server started", { host: config.host, port: config.port });
}

export { app };
