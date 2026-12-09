import type {
  Attachment,
  SessionInfo,
  SyncPullResult,
  SyncPushResult
} from "../shared/types";
import {
  clientDb,
  calibrateServerClock,
  entityKey,
  getClientInstanceId,
  getDeviceId,
  putServerEntity,
  reconcileTrashSnapshot,
  type ConflictRecord,
  type OutboxRecord
} from "./db";
import { planFieldLevelConflictResolution, planNewestConflictResolution } from "./conflict-resolution";
import { APP_NAME } from "../shared/branding";

let csrfToken = "";
let syncPromise: Promise<void> | null = null;
let syncRequested = false;
const AUTHORITATIVE_REPLAY_META_ID = "sync-repair:authoritative-deletions:v1";
export const LAST_SUCCESSFUL_SYNC_META_ID = "last-successful-sync-at";
const SESSION_REQUEST_TIMEOUT_MS = 4_000;
const SYNC_REQUEST_TIMEOUT_MS = 10_000;
const MAX_OUTBOX_BATCHES_PER_PASS = 25;

export class HttpApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
    this.name = "HttpApiError";
  }
}

export function isSessionApiError(error: unknown): boolean {
  return error instanceof HttpApiError
    && (error.status === 401 || error.code === "CSRF_INVALID");
}

async function api<T>(url: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (csrfToken && !["GET", "HEAD"].includes(init.method ?? "GET")) headers.set("X-CSRF-Token", csrfToken);
  headers.set("X-Device-Id", getDeviceId());
  headers.set("X-Client-Instance-Id", getClientInstanceId());

  const controller = timeoutMs ? new AbortController() : null;
  const externalSignal = init.signal;
  const abortFromExternalSignal = () => controller?.abort(externalSignal?.reason);
  if (externalSignal && controller) {
    if (externalSignal.aborted) abortFromExternalSignal();
    else externalSignal.addEventListener("abort", abortFromExternalSignal, { once: true });
  }
  const timeout = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetch(url, {
      ...init,
      headers,
      credentials: "same-origin",
      signal: controller?.signal ?? externalSignal
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({ message: response.statusText })) as {
        code?: unknown;
        message?: unknown;
      };
      const message = typeof payload.message === "string" ? payload.message : "请求失败";
      const code = typeof payload.code === "string" ? payload.code : undefined;
      throw new HttpApiError(message, response.status, code);
    }
    return response.json() as Promise<T>;
  } catch (error) {
    if (controller?.signal.aborted && !externalSignal?.aborted) {
      throw new Error("连接服务器超时");
    }
    throw error;
  } finally {
    if (timeout !== null) window.clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", abortFromExternalSignal);
  }
}

export async function getSession(): Promise<SessionInfo> {
  const requestStartedAt = Date.now();
  const session = await api<SessionInfo>("/api/v1/session/me", {}, SESSION_REQUEST_TIMEOUT_MS);
  calibrateServerClock(session.serverTime, requestStartedAt, Date.now());
  csrfToken = session.csrfToken ?? "";
  return session;
}

export async function setupAccount(username: string, password: string): Promise<void> {
  const session = await api<SessionInfo>("/api/v1/session/setup", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });
  csrfToken = session.csrfToken ?? "";
}

export async function login(username: string, password: string): Promise<void> {
  const session = await api<SessionInfo>("/api/v1/session/login", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });
  csrfToken = session.csrfToken ?? "";
}

export async function logout(): Promise<void> {
  await api("/api/v1/session/logout", { method: "POST", body: "{}" });
  csrfToken = "";
}

async function pushOutboxBatch(): Promise<boolean> {
  const queued = await clientDb.outbox.orderBy("createdAt").toArray();
  const operations = queued.filter((operation) => operation.error !== "conflict").slice(0, 200);
  if (!operations.length) return false;
  const wireOperations = operations.map(({ entityKey: _entityKey, createdAt: _createdAt, error: _error, baseEntity: _baseEntity, undoGuard: _undoGuard, ...operation }) => operation);
  const result = await api<SyncPushResult>("/api/v1/sync/push", {
    method: "POST",
    body: JSON.stringify({ operations: wireOperations })
  }, SYNC_REQUEST_TIMEOUT_MS);
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.conflicts, async () => {
    for (const applied of result.applied) {
      const key = entityKey(applied.entityType, applied.entityId);
      const existing = await clientDb.entities.get(key);
      const latestPending = await clientDb.outbox.where("entityKey").equals(key).first();
      if (latestPending && latestPending.operationId !== applied.operationId) {
        await clientDb.outbox.delete(applied.operationId);
        await clientDb.outbox.update(latestPending.operationId, {
          baseVersion: applied.version,
          baseEntity: applied.entity ?? latestPending.baseEntity,
          force: false,
          error: undefined
        });
        if (existing) await clientDb.entities.update(key, { serverVersion: applied.version });
        continue;
      }
      await clientDb.outbox.delete(applied.operationId);
      if (applied.purged) {
        await clientDb.entities.delete(key);
      } else if (applied.entity) {
        await clientDb.entities.put({
          key,
          entityType: applied.entityType,
          entityId: applied.entityId,
          data: applied.entity,
          serverVersion: applied.version,
          updatedAt: String(applied.entity.updatedAt ?? new Date().toISOString()),
          deletedAt: null
        });
      } else if (existing) {
        await clientDb.entities.update(key, { serverVersion: applied.version });
      }
    }
    for (const conflict of result.conflicts) {
      const sent = operations.find((operation) => operation.operationId === conflict.operationId);
      const key = entityKey(conflict.entityType, conflict.entityId);
      const latestPending = await clientDb.outbox.where("entityKey").equals(key).first();
      const pending = latestPending ?? sent;
      const targetOperationId = pending?.operationId ?? conflict.operationId;
      const plan = pending && ["upsert", "restore"].includes(pending.action)
        ? planFieldLevelConflictResolution(conflict, pending)
        : planNewestConflictResolution(conflict, pending);
      if (plan.winner === "server") {
        await clientDb.outbox.delete(targetOperationId);
        if (targetOperationId !== conflict.operationId) await clientDb.outbox.delete(conflict.operationId);
        await clientDb.conflicts.delete(targetOperationId);
        await clientDb.conflicts.delete(conflict.operationId);
        if (!conflict.serverEntity) {
          await clientDb.entities.delete(key);
        } else {
          const serverDeletedAt = typeof conflict.serverEntity.deletedAt === "string"
            ? conflict.serverEntity.deletedAt
            : null;
          await clientDb.entities.put({
            key,
            entityType: conflict.entityType,
            entityId: conflict.entityId,
            data: conflict.serverEntity,
            serverVersion: conflict.serverVersion,
            updatedAt: String(conflict.serverEntity.updatedAt ?? serverDeletedAt ?? new Date().toISOString()),
            deletedAt: serverDeletedAt
          });
        }
        continue;
      }
      if (plan.winner === "local" && pending) {
        const mergedEntity = plan.mergedEntity ?? pending.entity;
        await clientDb.outbox.update(targetOperationId, {
          action: plan.retryAction ?? pending.action,
          baseVersion: conflict.serverVersion,
          baseEntity: conflict.serverEntity,
          entity: mergedEntity,
          force: plan.mergedEntity ? false : true,
          error: undefined
        });
        if (plan.mergedEntity) {
          await clientDb.entities.put({
            key,
            entityType: conflict.entityType,
            entityId: conflict.entityId,
            data: plan.mergedEntity,
            serverVersion: conflict.serverVersion,
            updatedAt: String(plan.mergedEntity.updatedAt ?? new Date().toISOString()),
            deletedAt: null
          });
        }
        await clientDb.conflicts.delete(targetOperationId);
        await clientDb.conflicts.delete(conflict.operationId);
        continue;
      }
      await clientDb.conflicts.put({
        ...conflict,
        operationId: targetOperationId,
        id: targetOperationId,
        localEntity: pending?.entity,
        createdAt: new Date().toISOString()
      } as ConflictRecord);
      await clientDb.outbox.update(targetOperationId, { error: "conflict" });
    }
  });
  return true;
}

async function drainOutbox(): Promise<void> {
  for (let batch = 0; batch < MAX_OUTBOX_BATCHES_PER_PASS; batch += 1) {
    if (!await pushOutboxBatch()) return;
  }
  const remaining = await clientDb.outbox.filter((operation) => operation.error !== "conflict").count();
  if (remaining > 0) syncRequested = true;
}

async function pullServer(): Promise<void> {
  const replayCompleted = (await clientDb.meta.get(AUTHORITATIVE_REPLAY_META_ID))?.value === "done";
  let requestCursor = replayCompleted ? Number((await clientDb.meta.get("cursor"))?.value ?? 0) : 0;
  let committedCursor = requestCursor;
  let blocked = false;
  let more = true;
  while (more) {
    const result = await api<SyncPullResult>(
      `/api/v1/sync/pull?cursor=${requestCursor}&limit=500&trashSnapshot=1`,
      {},
      SYNC_REQUEST_TIMEOUT_MS
    );
    for (const change of result.changes) {
      const handled = await putServerEntity(
        change.entityType,
        change.entityId,
        change.version,
        change.entity,
        change.deletedAt,
        change.purged
      );
      if (!handled) {
        // Keep the durable cursor before the first blocked change, but continue
        // through the page so an unrelated conflict cannot stall later deletes.
        blocked = true;
      } else if (!blocked) {
        committedCursor = change.cursor;
      }
    }
    requestCursor = result.cursor;
    more = result.hasMore;
    if (!more && result.trash) await reconcileTrashSnapshot(result.trash);
  }
  // The one-time repair must finish even if an existing conflict is already
  // tracked locally; the final push below will keep that conflict explicit.
  // During ordinary incremental sync, retain the conservative pre-conflict
  // cursor so a newly queued local operation cannot lose a server revision.
  const durableCursor = !replayCompleted || !blocked ? requestCursor : committedCursor;
  await clientDb.meta.put({ id: "cursor", value: String(durableCursor) });
  if (!replayCompleted || !blocked) {
    await clientDb.meta.put({ id: AUTHORITATIVE_REPLAY_META_ID, value: "done" });
  }
}

export function syncNow(): Promise<void> {
  syncRequested = true;
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    if (!navigator.onLine) return;
    do {
      syncRequested = false;
      await pullServer();
      await drainOutbox();
      await pullServer();
      await clientDb.meta.put({ id: LAST_SUCCESSFUL_SYNC_META_ID, value: new Date().toISOString() });
    } while (syncRequested && navigator.onLine);
  })().finally(() => {
    syncPromise = null;
  });
  return syncPromise;
}

export function subscribeSyncEvents(onChange: () => void): () => void {
  if (!("EventSource" in window)) return () => undefined;
  const source = new EventSource("/api/v1/sync/events");
  source.addEventListener("change", (event) => {
    try {
      const payload = JSON.parse((event as MessageEvent<string>).data) as { sourceClientInstanceId?: string };
      if (payload.sourceClientInstanceId === getClientInstanceId()) return;
    } catch {
      // A malformed notification is harmless; pulling remains the source of truth.
    }
    window.dispatchEvent(new CustomEvent("my-checklist:remote-change"));
    onChange();
  });
  return () => source.close();
}

export async function resolveConflict(id: string, choice: "server" | "local"): Promise<void> {
  const conflict = await clientDb.conflicts.get(id);
  if (!conflict) return;
  const outbox = await clientDb.outbox.get(conflict.operationId) as OutboxRecord | undefined;
  const key = entityKey(conflict.entityType, conflict.entityId);
  if (choice === "server") {
    if (conflict.serverEntity) {
      const serverDeletedAt = typeof conflict.serverEntity.deletedAt === "string"
        ? conflict.serverEntity.deletedAt
        : null;
      await clientDb.entities.put({
        key,
        entityType: conflict.entityType,
        entityId: conflict.entityId,
        data: conflict.serverEntity,
        serverVersion: conflict.serverVersion,
        updatedAt: String(conflict.serverEntity.updatedAt ?? new Date().toISOString()),
        deletedAt: serverDeletedAt
      });
    } else {
      await clientDb.entities.delete(key);
    }
    if (outbox) await clientDb.outbox.delete(outbox.operationId);
  } else if (outbox) {
    const serverWasDeleted = !conflict.serverEntity || typeof conflict.serverEntity.deletedAt === "string";
    await clientDb.outbox.update(outbox.operationId, {
      action: serverWasDeleted && outbox.action === "upsert" ? "restore" : outbox.action,
      baseVersion: conflict.serverVersion,
      force: true,
      error: undefined
    });
  }
  await clientDb.conflicts.delete(id);
  await syncNow();
}

export async function getAttachments(taskId: string): Promise<Attachment[]> {
  return api<Attachment[]>(`/api/v1/attachments?taskId=${encodeURIComponent(taskId)}`);
}

export async function prepareOfficeAttachment(id: string): Promise<string> {
  const result = await api<{ path: string; application: string }>(`/api/v1/attachments/${encodeURIComponent(id)}/open-office`, { method: "POST", body: "{}" });
  const url = new URL(result.path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/v1/office-file/') || !['excel', 'word'].includes(result.application)) throw new Error('打开附件的链接无效');
  return `ms-${result.application}:ofv|u|${url.href}`;
}

export async function uploadAttachment(taskId: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append("taskId", taskId);
  form.append("file", file);
  return api<Attachment>("/api/v1/attachments", { method: "POST", body: form });
}

export async function deleteAttachment(id: string): Promise<void> {
  await api(`/api/v1/attachments/${id}`, { method: "DELETE", body: "{}" });
}

export async function subscribePush(publicKey: string): Promise<string> {
  if (!window.isSecureContext) throw new Error("手机通知需要安全连接，请使用 HTTPS 地址打开应用");
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches
    || (navigator as Navigator & { standalone?: boolean }).standalone;
  if (appleMobile && !standalone) throw new Error(`请先在 Safari 中将“${APP_NAME}”添加到主屏幕，再从主屏幕图标打开并开启通知`);
  if (!("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) {
    throw new Error("当前浏览器不支持手机推送；iPhone 需 iOS 16.4 或更高版本，并从主屏幕打开应用");
  }
  if (!publicKey) throw new Error("服务器尚未配置通知，请联系管理员");
  // Request directly from the button gesture, before awaiting service worker setup.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error(`通知权限没有开启，请在手机系统的通知设置中允许“${APP_NAME}”发送通知，然后重试`);
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_resolve, reject) => {
      readyTimer = setTimeout(() => reject(new Error("通知组件还未就绪，请联网重新打开应用后重试")), 10_000);
    })
  ]).finally(() => clearTimeout(readyTimer));
  const padding = "=".repeat((4 - publicKey.length % 4) % 4);
  const base64 = (publicKey + padding).replaceAll("-", "+").replaceAll("_", "/");
  const key = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key
  });
  const json = subscription.toJSON();
  const result = await api<{ id: string }>("/api/v1/push/subscribe", {
    method: "POST",
    body: JSON.stringify({
      deviceId: getDeviceId(),
      subscription: {
        endpoint: json.endpoint,
        keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth }
      }
    })
  }, SYNC_REQUEST_TIMEOUT_MS);
  return result.id;
}

export async function testPush(subscriptionId: string): Promise<void> {
  await api("/api/v1/push/test", {
    method: "POST",
    body: JSON.stringify({ subscriptionId })
  }, SYNC_REQUEST_TIMEOUT_MS);
}

export async function createBackupNow(): Promise<{ name: string }> {
  return api("/api/v1/backups", { method: "POST", body: "{}" });
}
