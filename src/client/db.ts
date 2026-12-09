import Dexie, { type EntityTable } from "dexie";
import type {
  BaseEntity,
  EntityType,
  SyncConflict,
  SyncOperation
} from "../shared/types";
import type { TrashSnapshot } from "../shared/types";

export interface LocalEntity {
  key: string;
  entityType: EntityType;
  entityId: string;
  data: Record<string, unknown>;
  serverVersion: number;
  updatedAt: string;
  deletedAt?: string | null;
}

export interface OutboxRecord extends SyncOperation {
  entityKey: string;
  createdAt: string;
  baseEntity?: Record<string, unknown>;
  error?: string;
  /** Local-only safety flag: an inverse operation must not force remote edits. */
  undoGuard?: boolean;
}

export interface QueueUpsertOptions {
  baseEntity?: Record<string, unknown>;
  baseVersion?: number;
}

interface MetaRecord {
  id: string;
  value: string;
}

export interface ConflictRecord extends SyncConflict {
  id: string;
  createdAt: string;
}

class MyChecklistDatabase extends Dexie {
  entities!: EntityTable<LocalEntity, "key">;
  outbox!: EntityTable<OutboxRecord, "operationId">;
  meta!: EntityTable<MetaRecord, "id">;
  conflicts!: EntityTable<ConflictRecord, "id">;

  constructor() {
    super("my-checklist");
    this.version(1).stores({
      entities: "&key, entityType, entityId, updatedAt, deletedAt",
      outbox: "&operationId, &entityKey, createdAt",
      meta: "&id",
      conflicts: "&id, entityType, entityId, createdAt"
    });
  }
}

export const clientDb = new MyChecklistDatabase();

const OFFLINE_SESSION_META_ID = "trusted-offline-session:v1";
const OFFLINE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface OfflineSessionSnapshot {
  username: string;
  expiresAt: string;
}

export async function rememberOfflineSession(username: string, now = Date.now()): Promise<void> {
  const normalizedUsername = username.trim();
  if (!normalizedUsername) return;
  const snapshot: OfflineSessionSnapshot = {
    username: normalizedUsername,
    expiresAt: new Date(now + OFFLINE_SESSION_TTL_MS).toISOString()
  };
  await clientDb.meta.put({
    id: OFFLINE_SESSION_META_ID,
    value: JSON.stringify(snapshot)
  });
}

export async function readOfflineSession(now = Date.now()): Promise<OfflineSessionSnapshot | null> {
  const record = await clientDb.meta.get(OFFLINE_SESSION_META_ID);
  if (!record) return null;

  try {
    const snapshot = JSON.parse(record.value) as Partial<OfflineSessionSnapshot>;
    const expiresAt = typeof snapshot.expiresAt === "string" ? Date.parse(snapshot.expiresAt) : Number.NaN;
    if (typeof snapshot.username !== "string" || !snapshot.username.trim() || !Number.isFinite(expiresAt) || expiresAt <= now) {
      await clientDb.meta.delete(OFFLINE_SESSION_META_ID);
      return null;
    }
    return { username: snapshot.username.trim(), expiresAt: new Date(expiresAt).toISOString() };
  } catch {
    await clientDb.meta.delete(OFFLINE_SESSION_META_ID);
    return null;
  }
}

export async function forgetOfflineSession(): Promise<void> {
  await clientDb.meta.delete(OFFLINE_SESSION_META_ID);
}

export function entityKey(entityType: EntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

export function getDeviceId(): string {
  const key = "my-checklist-device-id";
  let value = localStorage.getItem(key);
  if (!value) {
    value = crypto.randomUUID();
    localStorage.setItem(key, value);
  }
  return value;
}

let clientInstanceId = "";

export function getClientInstanceId(): string {
  if (!clientInstanceId) clientInstanceId = crypto.randomUUID();
  return clientInstanceId;
}

const SERVER_CLOCK_OFFSET_KEY = "my-checklist-server-clock-offset";

export function calibrateServerClock(serverTime: string | undefined, requestStartedAt: number, requestFinishedAt: number): void {
  const serverTimestamp = serverTime ? Date.parse(serverTime) : Number.NaN;
  if (!Number.isFinite(serverTimestamp)) return;
  const midpoint = requestStartedAt + (requestFinishedAt - requestStartedAt) / 2;
  localStorage.setItem(SERVER_CLOCK_OFFSET_KEY, String(serverTimestamp - midpoint));
}

function syncNowIso(): string {
  const offset = Number(localStorage.getItem(SERVER_CLOCK_OFFSET_KEY) ?? 0);
  return new Date(Date.now() + (Number.isFinite(offset) ? offset : 0)).toISOString();
}

const SYNC_METADATA_FIELDS = new Set(["updatedAt", "version"]);

function sameEntityContent(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (SYNC_METADATA_FIELDS.has(key)) continue;
    if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) return false;
  }
  return true;
}

async function queueUpsertInternal<T extends BaseEntity>(
  entityType: EntityType,
  entity: T,
  allowRestore: boolean,
  options: QueueUpsertOptions = {}
): Promise<void> {
  const key = entityKey(entityType, entity.id);
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, async () => {
    const current = await clientDb.entities.get(key);
    // An editor that was already open may autosave after another device deleted
    // the entity. Do not let that stale save silently resurrect server data.
    if (current?.deletedAt && !allowRestore) return;
    const existing = await clientDb.outbox.where("entityKey").equals(key).first();
    const serverVersion = existing?.baseVersion
      ?? options.baseVersion
      ?? (typeof options.baseEntity?.version === "number" ? options.baseEntity.version : undefined)
      ?? entity.version
      ?? current?.serverVersion
      ?? 0;
    const baseEntity = existing?.baseEntity
      ?? options.baseEntity
      ?? current?.data
      ?? (serverVersion > 0 ? entity as unknown as Record<string, unknown> : undefined);
    const candidate = { ...entity, deletedAt: null } as unknown as Record<string, unknown>;
    // Repeated blur/save events must not create a new server version when no
    // user-visible field changed. Preserve any already queued operation.
    if (current && sameEntityContent(current.data, candidate)) return;
    const changedAt = syncNowIso();
    const updated = {
      ...entity,
      version: serverVersion,
      updatedAt: changedAt,
      deletedAt: null
    } as unknown as Record<string, unknown>;
    await clientDb.entities.put({
      key,
      entityType,
      entityId: entity.id,
      data: updated,
      serverVersion,
      updatedAt: String(updated.updatedAt),
      deletedAt: null
    });
    if (existing) {
      await clientDb.outbox.delete(existing.operationId);
      await clientDb.outbox.add({
        operationId: crypto.randomUUID(),
        entityKey: key,
        deviceId: getDeviceId(),
        entityType,
        entityId: entity.id,
        action: allowRestore ? "restore" : "upsert",
        baseVersion: serverVersion,
        baseEntity,
        undoGuard: existing.undoGuard,
        entity: updated,
          createdAt: changedAt
      });
    } else {
      await clientDb.outbox.add({
        operationId: crypto.randomUUID(),
        entityKey: key,
        deviceId: getDeviceId(),
        entityType,
        entityId: entity.id,
        action: allowRestore ? "restore" : "upsert",
        baseVersion: serverVersion,
        baseEntity,
        entity: updated,
          createdAt: changedAt
      });
    }
  });
}

export async function queueUpsert<T extends BaseEntity>(
  entityType: EntityType,
  entity: T,
  options: QueueUpsertOptions = {}
): Promise<void> {
  await queueUpsertInternal(entityType, entity, false, options);
}

export async function queueRestore<T extends BaseEntity>(entityType: EntityType, entity: T): Promise<void> {
  await queueUpsertInternal(entityType, { ...entity, deletedAt: null }, true);
}

export async function queueDelete(entityType: EntityType, entityId: string): Promise<void> {
  const key = entityKey(entityType, entityId);
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, async () => {
    const current = await clientDb.entities.get(key);
    const existing = await clientDb.outbox.where("entityKey").equals(key).first();
    const deletedAt = syncNowIso();
    if (current) {
      await clientDb.entities.update(key, {
        data: { ...current.data, deletedAt, updatedAt: deletedAt },
        deletedAt,
        updatedAt: deletedAt
      });
    }
    if (existing) {
      await clientDb.outbox.delete(existing.operationId);
      await clientDb.outbox.add({
        operationId: crypto.randomUUID(),
        entityKey: key,
        deviceId: getDeviceId(),
        entityType,
        entityId,
        action: "delete",
        baseVersion: current?.serverVersion ?? 0,
        entity: current?.data,
        undoGuard: existing.undoGuard,
        createdAt: deletedAt
      });
    } else {
      await clientDb.outbox.add({
        operationId: crypto.randomUUID(),
        entityKey: key,
        deviceId: getDeviceId(),
        entityType,
        entityId,
        action: "delete",
        baseVersion: current?.serverVersion ?? 0,
        entity: current?.data,
        createdAt: deletedAt
      });
    }
  });
}

export async function queuePurge(entityType: EntityType, entityId: string): Promise<void> {
  const key = entityKey(entityType, entityId);
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, async () => {
    const current = await clientDb.entities.get(key);
    if (!current?.deletedAt) throw new Error("只能永久删除回收站中的项目");
    const existing = await clientDb.outbox.where("entityKey").equals(key).first();
    if (existing) await clientDb.outbox.delete(existing.operationId);
    await clientDb.outbox.add({
      operationId: crypto.randomUUID(),
      entityKey: key,
      deviceId: getDeviceId(),
      entityType,
      entityId,
      action: "purge",
      baseVersion: current.serverVersion,
      createdAt: syncNowIso()
    });
    await clientDb.entities.delete(key);
  });
}

export async function putServerEntity(
  entityType: EntityType,
  entityId: string,
  version: number,
  data?: Record<string, unknown>,
  deletedAt?: string | null,
  purged = false
): Promise<boolean> {
  const key = entityKey(entityType, entityId);
  if (purged) {
    await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.conflicts, clientDb.meta, async () => {
      const current = await clientDb.entities.get(key);
      if (current && current.serverVersion > version) return;
      const pending = await clientDb.outbox.where("entityKey").equals(key).first();
      if (current) await clientDb.meta.put({ id: `trash-recovery:${key}:${current.serverVersion}`, value: JSON.stringify(current) });
      if (pending && (pending.action === "upsert" || pending.action === "restore")) {
        // A permanent remote delete must not silently destroy an unsent edit.
        // Keep it and require an explicit conflict choice; never auto-resurrect.
        await clientDb.conflicts.put({ id: pending.operationId, operationId: pending.operationId,
          entityType, entityId, localEntity: pending.entity, serverVersion: version,
          createdAt: new Date().toISOString() });
        await clientDb.outbox.update(pending.operationId, { error: "conflict" });
        return;
      }
      await clientDb.outbox.where("entityKey").equals(key).delete();
      await clientDb.entities.delete(key);
      await clientDb.conflicts.where("entityType").equals(entityType).and((conflict) => conflict.entityId === entityId).delete();
    });
    return true;
  }

  return clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.conflicts, async () => {
    const current = await clientDb.entities.get(key);
    // A repair replay can contain old revisions. They are already represented
    // locally, so they are safe to acknowledge without touching newer state.
    if (current && current.serverVersion > version) return true;

    const pending = await clientDb.outbox.where("entityKey").equals(key).first();
    if (pending) {
      // Never discard an unsent local edit merely because another device
      // deleted the entity. Leave it queued so the normal newest-write conflict
      // resolver can compare timestamps and either restore it or accept the
      // server tombstone. A duplicate local delete already has the same result.
      if (!deletedAt || pending.action !== "delete") {
        return false;
      }
      await clientDb.outbox.where("entityKey").equals(key).delete();
      await clientDb.conflicts
        .where("entityType")
        .equals(entityType)
        .and((conflict) => conflict.entityId === entityId)
        .delete();
    }

    if (deletedAt) {
      await clientDb.entities.put({
        key,
        entityType,
        entityId,
        data: {
          ...(current?.data ?? {}),
          ...(data ?? {}),
          id: entityId,
          version,
          updatedAt: String(data?.updatedAt ?? deletedAt),
          deletedAt
        },
        serverVersion: version,
        updatedAt: String(data?.updatedAt ?? deletedAt),
        deletedAt
      });
      return true;
    }

    if (!data) return true;
    await clientDb.entities.put({
      key,
      entityType,
      entityId,
      data,
      serverVersion: version,
      updatedAt: String(data.updatedAt ?? new Date().toISOString()),
      deletedAt: null
    });
    return true;
  });
}

export async function listLocalEntities<T>(entityType: EntityType, includeDeleted = false): Promise<T[]> {
  const rows = await clientDb.entities.where("entityType").equals(entityType).toArray();
  return rows.filter((row) => includeDeleted || !row.deletedAt).map((row) => row.data as T);
}

export async function reconcileTrashSnapshot(snapshot: TrashSnapshot): Promise<void> {
  for (const item of snapshot.retained) {
    await putServerEntity("task", item.entityId, item.version, item.entity, item.deletedAt);
  }
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.meta, clientDb.conflicts, async () => {
    for (const item of snapshot.removed) {
      const key = entityKey("task", item.entityId);
      const current = await clientDb.entities.get(key);
      // Only reconcile confirmed stale trash, never active tasks, newer state,
      // offline deletions/restores/edits, or records with unresolved conflicts.
      if (!current?.deletedAt || current.serverVersion > item.version) continue;
      if (await clientDb.outbox.where("entityKey").equals(key).count()) continue;
      if (await clientDb.conflicts.where("entityType").equals("task").and(c => c.entityId === item.entityId).count()) continue;
      // Keep a recoverable local snapshot before removing an obsolete display
      // record. This is not a permanent deletion operation sent to the server.
      await clientDb.meta.put({ id: `trash-recovery:${key}:${current.serverVersion}`, value: JSON.stringify(current) });
      await clientDb.entities.delete(key);
    }
  });
}

export async function clearLocalData(): Promise<void> {
  await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.conflicts, clientDb.meta, async () => {
    await Promise.all([
      clientDb.entities.clear(),
      clientDb.outbox.clear(),
      clientDb.conflicts.clear(),
      clientDb.meta.clear()
    ]);
  });
}
