import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { config } from "./config.js";
import { INBOX_ID, type ChangeRecord, type EntityType, type SyncPullResult, type TrashSnapshot } from "../shared/types.js";

export interface StoredEntity {
  entityType: EntityType;
  entityId: string;
  version: number;
  data: Record<string, unknown>;
  deletedAt: string | null;
  updatedAt: string;
}

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(path.join(config.dataDir, "attachments"), { recursive: true });
fs.mkdirSync(path.join(config.dataDir, "backups"), { recursive: true });
fs.mkdirSync(path.join(config.dataDir, "temp"), { recursive: true });

export const databasePath = path.join(config.dataDir, "app.sqlite");
export const db = new DatabaseSync(databasePath);
db.exec("PRAGMA journal_mode=WAL");
db.exec("PRAGMA foreign_keys=ON");
db.exec("PRAGMA busy_timeout=5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS entities (
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    data_json TEXT NOT NULL,
    deleted_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY(entity_type, entity_id)
  );
  CREATE INDEX IF NOT EXISTS entities_type_deleted_idx ON entities(entity_type, deleted_at);
  CREATE TABLE IF NOT EXISTS change_log (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    data_json TEXT,
    deleted_at TEXT,
    purged INTEGER NOT NULL DEFAULT 0,
    changed_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS change_log_cursor_idx ON change_log(cursor);
  CREATE INDEX IF NOT EXISTS change_log_entity_idx ON change_log(entity_type, entity_id, cursor);
  CREATE TABLE IF NOT EXISTS operations (
    operation_id TEXT PRIMARY KEY,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    changes_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_events(entity_type, entity_id);
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS attachments_task_idx ON attachments(task_id, deleted_at);
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS notification_deliveries (
    delivery_key TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    task_version INTEGER NOT NULL,
    remind_at TEXT NOT NULL,
    status TEXT NOT NULL,
    sent_at TEXT,
    details TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const changeLogColumns = db.prepare("PRAGMA table_info(change_log)").all() as Array<{ name: string }>;
if (!changeLogColumns.some((column) => column.name === "purged")) {
  db.exec("ALTER TABLE change_log ADD COLUMN purged INTEGER NOT NULL DEFAULT 0");
}

export function transaction<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function getEntity(entityType: EntityType, entityId: string): StoredEntity | null {
  const row = db.prepare(
    "SELECT entity_type, entity_id, version, data_json, deleted_at, updated_at FROM entities WHERE entity_type = ? AND entity_id = ?"
  ).get(entityType, entityId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    entityType: row.entity_type as EntityType,
    entityId: String(row.entity_id),
    version: Number(row.version),
    data: { ...JSON.parse(String(row.data_json)) as Record<string, unknown>,
      ...(row.deleted_at ? { deletedAt: String(row.deleted_at), updatedAt: String(row.updated_at) } : {}) },
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    updatedAt: String(row.updated_at)
  };
}

export function getEntityVersion(
  entityType: EntityType,
  entityId: string,
  version: number
): Record<string, unknown> | undefined {
  if (version <= 0) return undefined;
  const row = db.prepare(
    `SELECT data_json, deleted_at
     FROM change_log
     WHERE entity_type = ? AND entity_id = ? AND version = ?
     ORDER BY cursor DESC LIMIT 1`
  ).get(entityType, entityId, version) as { data_json?: string | null; deleted_at?: string | null } | undefined;
  if (!row) return undefined;
  if (row.data_json) return JSON.parse(row.data_json) as Record<string, unknown>;
  if (row.deleted_at) return { id: entityId, version, deletedAt: row.deleted_at };
  return undefined;
}

export function listEntities(entityType?: EntityType, includeDeleted = false): StoredEntity[] {
  const sql = entityType
    ? `SELECT entity_type, entity_id, version, data_json, deleted_at, updated_at
       FROM entities WHERE entity_type = ? ${includeDeleted ? "" : "AND deleted_at IS NULL"}`
    : `SELECT entity_type, entity_id, version, data_json, deleted_at, updated_at
       FROM entities ${includeDeleted ? "" : "WHERE deleted_at IS NULL"}`;
  const rows = (entityType ? db.prepare(sql).all(entityType) : db.prepare(sql).all()) as Record<string, unknown>[];
  return rows.map((row) => ({
    entityType: row.entity_type as EntityType,
    entityId: String(row.entity_id),
    version: Number(row.version),
    data: JSON.parse(String(row.data_json)) as Record<string, unknown>,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    updatedAt: String(row.updated_at)
  }));
}

export function appendChange(entity: StoredEntity): number {
  const result = db.prepare(
    `INSERT INTO change_log(entity_type, entity_id, version, data_json, deleted_at, purged, changed_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`
  ).run(
    entity.entityType,
    entity.entityId,
    entity.version,
    JSON.stringify(entity.data),
    entity.deletedAt,
    entity.updatedAt
  );
  return Number(result.lastInsertRowid);
}

export function appendPurgeChange(entityType: EntityType, entityId: string, version: number, changedAt: string): number {
  const result = db.prepare(
    `INSERT INTO change_log(entity_type, entity_id, version, data_json, deleted_at, purged, changed_at)
     VALUES (?, ?, ?, NULL, NULL, 1, ?)`
  ).run(entityType, entityId, version, changedAt);
  return Number(result.lastInsertRowid);
}

export function purgeEntity(entityType: EntityType, entityId: string, version: number, changedAt: string): void {
  if (entityType === "task") {
    const relatedTasks = db.prepare(
      `SELECT entity_id, version FROM entities
       WHERE entity_type = 'task' AND json_extract(data_json, '$.parentId') = ?`
    ).all(entityId) as Array<{ entity_id: string; version: number }>;
    for (const related of relatedTasks) {
      purgeEntity("task", related.entity_id, Number(related.version) + 1, changedAt);
    }

    const checklists = db.prepare(
      `SELECT entity_id, version FROM entities
       WHERE entity_type = 'checklist' AND json_extract(data_json, '$.taskId') = ?`
    ).all(entityId) as Array<{ entity_id: string; version: number }>;
    for (const checklist of checklists) {
      db.prepare("DELETE FROM entities WHERE entity_type = 'checklist' AND entity_id = ?").run(checklist.entity_id);
      appendPurgeChange("checklist", checklist.entity_id, Number(checklist.version) + 1, changedAt);
    }

    const attachments = db.prepare("SELECT stored_name FROM attachments WHERE task_id = ?").all(entityId) as Array<{ stored_name: string }>;
    db.prepare("DELETE FROM attachments WHERE task_id = ?").run(entityId);
    for (const attachment of attachments) {
      try {
        fs.unlinkSync(path.join(config.dataDir, "attachments", attachment.stored_name));
      } catch {
        // Missing bytes are already permanently deleted.
      }
    }
  }

  db.prepare("DELETE FROM entities WHERE entity_type = ? AND entity_id = ?").run(entityType, entityId);
  appendPurgeChange(entityType, entityId, version, changedAt);
}

export function addAudit(
  eventType: string,
  entityType: string,
  entityId: string,
  deviceId: string,
  changes: Record<string, unknown>
): void {
  db.prepare(
    `INSERT INTO audit_events(event_type, entity_type, entity_id, device_id, occurred_at, changes_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(eventType, entityType, entityId, deviceId, new Date().toISOString(), JSON.stringify(changes));
}

// Fill legacy tombstones from a known historical revision, never from another
// task and never by inventing a replacement title/note/list.
function deletedEntityContent(entityType: EntityType, entityId: string, version: number, deletedAt: string, data?: Record<string, unknown>): Record<string, unknown> {
  const row = db.prepare(`SELECT data_json FROM change_log
    WHERE entity_type = ? AND entity_id = ? AND version <= ? AND data_json IS NOT NULL
      AND (entity_type != 'task' OR (json_type(data_json, '$.title') = 'text' AND json_type(data_json, '$.note') = 'text'))
    ORDER BY cursor DESC LIMIT 1`).get(entityType, entityId, version) as { data_json: string } | undefined;
  const current = getEntity(entityType, entityId);
  return {
    ...(row ? JSON.parse(row.data_json) as Record<string, unknown> : {}),
    ...(current?.version === version ? current.data : {}),
    ...(data ?? {}),
    id: entityId, version, deletedAt, updatedAt: deletedAt
  };
}

export function getTrashSnapshot(): TrashSnapshot {
  const retained = listEntities("task", true).filter(entity => entity.deletedAt).map(entity => ({
    entityId: entity.entityId, version: entity.version, deletedAt: entity.deletedAt!,
    entity: deletedEntityContent("task", entity.entityId, entity.version, entity.deletedAt!, entity.data)
  }));
  // Older cleanup removed rows without a purge event. Absence alone is NOT
  // evidence: only a recorded delete/purge for this same ID qualifies.
  const removed = db.prepare(`SELECT c.entity_id, c.version FROM change_log c
    JOIN (SELECT entity_id, MAX(cursor) AS cursor FROM change_log WHERE entity_type = 'task' GROUP BY entity_id) latest ON c.cursor = latest.cursor
    LEFT JOIN entities e ON e.entity_type = 'task' AND e.entity_id = c.entity_id
    WHERE e.entity_id IS NULL AND (c.deleted_at IS NOT NULL OR c.purged = 1)`)
    .all() as Array<{ entity_id: string; version: number }>;
  return { retained, removed: removed.map(row => ({ entityId: row.entity_id, version: Number(row.version) })) };
}

export function pullChanges(cursor: number, limit = 500, includeTrashSnapshot = false): SyncPullResult {
  const rows = db.prepare(
    `SELECT cursor, entity_type, entity_id, version, data_json, deleted_at, purged, changed_at
     FROM change_log WHERE cursor > ? ORDER BY cursor ASC LIMIT ?`
  ).all(cursor, limit + 1) as Record<string, unknown>[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const changes = page.map((row) => ({
    cursor: Number(row.cursor),
    entityType: row.entity_type as EntityType,
    entityId: String(row.entity_id),
    version: Number(row.version),
    entity: row.deleted_at && !row.data_json
      ? deletedEntityContent(row.entity_type as EntityType, String(row.entity_id), Number(row.version), String(row.deleted_at))
      : row.data_json ? JSON.parse(String(row.data_json)) as Record<string, unknown> : undefined,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    purged: Boolean(row.purged),
    changedAt: String(row.changed_at)
  }));
  return { changes, cursor: changes.at(-1)?.cursor ?? cursor, hasMore,
    ...(includeTrashSnapshot && !hasMore ? { trash: getTrashSnapshot() } : {}) };
}

export function ensureInbox(): void {
  if (getEntity("list", INBOX_ID)) return;
  const now = new Date().toISOString();
  const data = {
    id: INBOX_ID,
    name: "收集箱",
    color: "#5b5bd6",
    icon: "inbox",
    sortOrder: 0,
    archived: false,
    isInbox: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    version: 1
  };
  const stored: StoredEntity = {
    entityType: "list",
    entityId: INBOX_ID,
    version: 1,
    data,
    deletedAt: null,
    updatedAt: now
  };
  db.prepare(
    `INSERT INTO entities(entity_type, entity_id, version, data_json, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?)`
  ).run("list", INBOX_ID, 1, JSON.stringify(data), now);
  appendChange(stored);
  addAudit("create", "list", INBOX_ID, "system", { name: "收集箱" });
}

export async function createDatabaseSnapshot(destination: string): Promise<void> {
  await sqliteBackup(db, destination);
}

export function cleanupExpiredData(): number {
  const cutoff = new Date(Date.now() - config.trashDays * 86_400_000).toISOString();
  const storedNames: string[] = [];
  const purgedCount = transaction(() => {
    // Retain a parent while any child is still active or separately recoverable.
    // Purging it recursively would delete work outside the expired-trash set.
    const expired = db.prepare(`SELECT entity_type, entity_id, version FROM entities e
      WHERE deleted_at IS NOT NULL AND deleted_at < ?
      AND (entity_type != 'task' OR NOT EXISTS (
        SELECT 1 FROM entities child WHERE child.entity_type = 'task'
        AND json_extract(child.data_json, '$.parentId') = e.entity_id))`)
      .all(cutoff) as Array<{ entity_type: EntityType; entity_id: string; version: number }>;
    const expiredChecklists: typeof expired = [];
    const removeAttachments = (where: string, value: string) => {
      const rows = db.prepare(`SELECT stored_name FROM attachments WHERE ${where}`).all(value) as Array<{ stored_name: string }>;
      storedNames.push(...rows.map(row => row.stored_name));
      db.prepare(`DELETE FROM attachments WHERE ${where}`).run(value);
    };
    removeAttachments("deleted_at IS NOT NULL AND deleted_at < ?", cutoff);
    for (const item of expired) {
      if (item.entity_type !== "task") continue;
      removeAttachments("task_id = ?", item.entity_id);
      expiredChecklists.push(...db.prepare(`SELECT entity_type, entity_id, version FROM entities
        WHERE entity_type = 'checklist' AND json_extract(data_json, '$.taskId') = ?`).all(item.entity_id) as typeof expired);
    }
    const changedAt = new Date().toISOString();
    const seen = new Set<string>();
    for (const item of [...expiredChecklists, ...expired]) {
      const key = `${item.entity_type}:${item.entity_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Do not recurse into active children: their task content is not trash.
      db.prepare("DELETE FROM entities WHERE entity_type = ? AND entity_id = ?").run(item.entity_type, item.entity_id);
      appendPurgeChange(item.entity_type, item.entity_id, Number(item.version) + 1, changedAt);
    }
    db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(new Date().toISOString());
    db.prepare("DELETE FROM operations WHERE created_at < ?").run(
      new Date(Date.now() - 30 * 86_400_000).toISOString()
    );
    return seen.size;
  });
  // Delete bytes only after the database transaction committed successfully.
  for (const name of new Set(storedNames)) {
    try { fs.unlinkSync(path.join(config.dataDir, "attachments", name)); } catch { /* Already absent. */ }
  }
  return purgedCount;
}
