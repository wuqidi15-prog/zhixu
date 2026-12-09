// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import type { Task } from "../src/shared/types";
import { canRestoreTrashTask, selectTrashTasks, trashTaskDate, trashTaskNote } from "../src/client/trash-utils";
import { clientDb, putServerEntity, queueDelete, queueRestore, queueUpsert, reconcileTrashSnapshot } from "../src/client/db";

const stamp = "2026-10-16T10:00:00.000Z";
const task = (overrides: Partial<Task> = {}): Task => ({ id: crypto.randomUUID(), createdAt: stamp, updatedAt: stamp, version: 2,
  title: "测试任务", note: "保留备注", listId: crypto.randomUUID(), tagIds: [], status: "active", priority: 0,
  pinned: false, allDay: true, timezone: "Asia/Shanghai", sortOrder: 0, deletedAt: stamp, ...overrides });
const seed = (item: Task) => putServerEntity("task", item.id, item.version, { ...item }, item.deletedAt);
afterEach(async () => {
  await Promise.all([clientDb.entities.clear(), clientDb.outbox.clear(), clientDb.meta.clear(), clientDb.conflicts.clear()]);
  localStorage.clear();
});

describe("trash display and recovery", () => {
  it("handles missing title, note, updatedAt and invalid dates without a crash", () => {
    const partial = { id: crypto.randomUUID(), version: 1, deletedAt: stamp } as Task;
    const invalid = task({ date: "invalid" });
    expect(selectTrashTasks([partial, invalid])).toHaveLength(2);
    expect(trashTaskDate(invalid)).toBeNull();
    expect(trashTaskNote(partial)).toBe("");
    expect(canRestoreTrashTask(partial)).toBe(false);
    expect(canRestoreTrashTask(task())).toBe(true);
  });
  it("searches only trash including children, without changing its input", () => {
    const active = task({ deletedAt: null });
    const child = task({ parentId: active.id });
    const all = [active, child, task({ title: "其他", note: "" })];
    expect(selectTrashTasks(all, "测试").map(t => t.id)).toEqual([child.id]);
    expect(selectTrashTasks(all, "保留备注")).toHaveLength(1);
    expect(all).toHaveLength(3);
  });
  it("normalizes tombstone timestamps without losing locally known content", async () => {
    const item = task({ deletedAt: null }); await seed(item);
    await putServerEntity("task", item.id, 3, undefined, stamp);
    expect((await clientDb.entities.get(`task:${item.id}`))?.data).toMatchObject({ title: item.title, note: item.note, updatedAt: stamp, deletedAt: stamp });
  });
  it("sends the content of a never-synced task when deleting it offline", async () => {
    const item = task({ deletedAt: null, version: 0 }); await queueUpsert("task", item); await queueDelete("task", item.id);
    expect((await clientDb.outbox.toArray())[0]).toMatchObject({ action: "delete", baseVersion: 0, entity: { title: item.title, note: item.note } });
  });
  it("hydrates old tombstones from the authoritative trash snapshot", async () => {
    const item = task(); await putServerEntity("task", item.id, item.version, undefined, stamp);
    await reconcileTrashSnapshot({ retained: [{ entityId: item.id, entity: { ...item }, version: item.version, deletedAt: stamp }], removed: [] });
    expect((await clientDb.entities.get(`task:${item.id}`))?.data.note).toBe(item.note);
  });
  it("archives confirmed ghost trash before removing it from the visible cache", async () => {
    const item = task(); await seed(item);
    await reconcileTrashSnapshot({ retained: [], removed: [{ entityId: item.id, version: 2 }] });
    expect(await clientDb.entities.get(`task:${item.id}`)).toBeUndefined();
    const archive = await clientDb.meta.get(`trash-recovery:task:${item.id}:2`);
    expect(JSON.parse(archive!.value).data.note).toBe(item.note);
    expect(await clientDb.outbox.count()).toBe(0);
  });
  it("never reconciles active, newer, pending-delete or pending-restore tasks away", async () => {
    const active = task({ deletedAt: null }), newer = task({ version: 4 }), deleting = task(), restoring = task();
    for (const item of [active, newer, deleting, restoring]) await seed(item);
    await queueDelete("task", deleting.id); await queueRestore("task", restoring);
    await reconcileTrashSnapshot({ retained: [], removed: [active, newer, deleting, restoring].map(t => ({ entityId: t.id, version: 2 })) });
    expect(await clientDb.entities.count()).toBe(4);
    expect(await clientDb.outbox.count()).toBe(2);
  });
  it("a permanent remote deletion preserves a pending phone edit as an explicit conflict", async () => {
    const item = task({ deletedAt: null }); await seed(item); await queueUpsert("task", { ...item, note: "手机未上传的新内容" });
    await putServerEntity("task", item.id, 3, undefined, undefined, true);
    expect((await clientDb.entities.get(`task:${item.id}`))?.data.note).toBe("手机未上传的新内容");
    expect((await clientDb.outbox.toArray())[0].error).toBe("conflict");
    expect(await clientDb.conflicts.count()).toBe(1);
  });
  it("ignores a replayed purge older than the local server revision", async () => {
    const item = task({ version: 4, deletedAt: null }); await seed(item);
    await putServerEntity("task", item.id, 3, undefined, undefined, true);
    expect(await clientDb.entities.count()).toBe(1);
  });
});
