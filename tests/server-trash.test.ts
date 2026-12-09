// @vitest-environment node
import { mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { EntityType, SyncOperation, Task } from "../src/shared/types";

// Set the isolated directory BEFORE importing the server module. Never open the live database.
const previousDataDir = process.env.DATA_DIR;
const fixtureDir = mkdtempSync(join(tmpdir(), "zhixu-trash-tests-"));
process.env.DATA_DIR = fixtureDir;
const { db, databasePath, appendChange, getEntity, pullChanges, getTrashSnapshot, cleanupExpiredData } = await import("../src/server/db");
const { applySyncOperations } = await import("../src/server/sync");
expect(databasePath).toBe(join(fixtureDir, "app.sqlite"));
afterAll(() => { db.close(); if (previousDataDir === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = previousDataDir; });
beforeEach(() => db.exec("DELETE FROM entities; DELETE FROM change_log; DELETE FROM operations; DELETE FROM attachments;"));
const now = () => new Date().toISOString();
const task = (overrides: Partial<Task> = {}): Task => ({ id: crypto.randomUUID(), version: 0, createdAt: now(), updatedAt: now(), title: "测试", note: "不能丢的备注",
  listId: crypto.randomUUID(), tagIds: [], status: "active", priority: 0, pinned: false, allDay: true, timezone: "Asia/Shanghai", sortOrder: 0, deletedAt: null, ...overrides });
function op(item: Task, action: SyncOperation["action"], baseVersion: number, entity = true): SyncOperation {
  return { operationId: crypto.randomUUID(), deviceId: "isolated-test", entityType: "task", entityId: item.id, action, baseVersion, ...(entity ? { entity: { ...item } } : {}) };
}
function insert(type: EntityType, data: Record<string, unknown>, version = 1) {
  const deletedAt = typeof data.deletedAt === "string" ? data.deletedAt : null;
  db.prepare("INSERT INTO entities VALUES (?, ?, ?, ?, ?, ?)").run(type, String(data.id), version, JSON.stringify(data), deletedAt, now());
  appendChange({ entityType: type, entityId: String(data.id), version, data, deletedAt, updatedAt: now() });
}

describe("server trash sync without touching live data", () => {
  it("includes deleted task content for a new device and restores it unchanged", () => {
    const item = task(); applySyncOperations([op(item, "upsert", 0)]); applySyncOperations([op(item, "delete", 1, false)]);
    const deleted = pullChanges(1).changes[0];
    expect(deleted.entity).toMatchObject({ title: item.title, note: item.note, deletedAt: expect.any(String) });
    const result = applySyncOperations([op(deleted.entity as unknown as Task, "restore", 2)]);
    expect(result.conflicts).toEqual([]); expect(getEntity("task", item.id)?.data).toMatchObject({ title: item.title, note: item.note, deletedAt: null });
  });
  it("preserves an offline create-then-delete payload on its first server sync", () => {
    const item = task(); applySyncOperations([op(item, "delete", 0)]);
    expect(getTrashSnapshot().retained[0].entity).toMatchObject({ title: item.title, note: item.note });
  });
  it("preserves the last offline edit before deleting an already synced task", () => {
    const item = task(); applySyncOperations([op(item, "upsert", 0)]);
    applySyncOperations([op({ ...item, note: "离线修改后删除" }, "delete", 1)]);
    expect(getTrashSnapshot().retained[0].entity.note).toBe("离线修改后删除");
  });
  it("allows only an explicit restore after a purge and keeps versions monotonic", () => {
    const item = task();
    applySyncOperations([op(item, "upsert", 0)]); applySyncOperations([op(item, "delete", 1)]); applySyncOperations([op(item, "purge", 2)]);
    expect(applySyncOperations([{ ...op(item, "upsert", 3), force: true }]).conflicts).toHaveLength(1);
    const restored = applySyncOperations([{ ...op(item, "restore", 3), force: true }]);
    expect(restored.applied[0].version).toBe(4);
    expect(getEntity("task", item.id)?.data.note).toBe(item.note);
  });
  it("hydrates legacy null delete events without modifying server rows", () => {
    const item = task(); applySyncOperations([op(item, "upsert", 0)]); applySyncOperations([op(item, "delete", 1, false)]);
    db.prepare("UPDATE change_log SET data_json = NULL WHERE deleted_at IS NOT NULL").run();
    const before = db.prepare("SELECT * FROM entities").all();
    expect(pullChanges(1).changes[0].entity?.note).toBe(item.note);
    expect(pullChanges(2, 500, true).trash?.retained[0].entity.note).toBe(item.note);
    expect(db.prepare("SELECT * FROM entities").all()).toEqual(before);
  });
  it("reconciles only known legacy deletions absent from the current store, only on the final page", () => {
    const removed = task(), active = task();
    applySyncOperations([op(removed, "upsert", 0), op(active, "upsert", 0)]); applySyncOperations([op(removed, "delete", 1, false)]);
    db.prepare("DELETE FROM entities WHERE entity_id = ?").run(removed.id);
    expect(pullChanges(0, 1, true).trash).toBeUndefined();
    expect(getTrashSnapshot().removed).toEqual([{ entityId: removed.id, version: 2 }]);
    expect(getEntity("task", active.id)?.data.note).toBe(active.note);
  });
  it("logs expiry for tasks/checklists, keeps active children and parent attachments, and is idempotent", () => {
    const old = new Date(Date.now() - 10 * 86400000).toISOString();
    const expired = task({ deletedAt: old }), parent = task({ deletedAt: old }), child = task({ parentId: parent.id }), fresh = task({ deletedAt: now() });
    for (const item of [expired, parent, child, fresh]) insert("task", { ...item });
    const checklist = { id: crypto.randomUUID(), taskId: expired.id, title: "附带项", version: 1, createdAt: old, updatedAt: old }; insert("checklist", checklist);
    for (const item of [expired, parent, child]) {
      const stored = `${item.id}.bin`; writeFileSync(join(fixtureDir, "attachments", stored), "fixture bytes");
      db.prepare("INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)").run(crypto.randomUUID(), item.id, stored, stored, "application/octet-stream", 13, "fixture", now());
    }
    const cursor = pullChanges(0).cursor; cleanupExpiredData();
    const changes = pullChanges(cursor).changes;
    expect(new Set(changes.filter(c => c.purged).map(c => c.entityId))).toEqual(new Set([expired.id, checklist.id]));
    expect(getEntity("task", expired.id)).toBeNull();
    for (const item of [parent, child, fresh]) expect(getEntity("task", item.id)?.data.note).toBe(item.note);
    expect(existsSync(join(fixtureDir, "attachments", `${expired.id}.bin`))).toBe(false);
    expect(existsSync(join(fixtureDir, "attachments", `${parent.id}.bin`))).toBe(true);
    expect(existsSync(join(fixtureDir, "attachments", `${child.id}.bin`))).toBe(true);
    const finalCursor = pullChanges(0).cursor; cleanupExpiredData(); expect(pullChanges(finalCursor).changes).toEqual([]);
  });
});
