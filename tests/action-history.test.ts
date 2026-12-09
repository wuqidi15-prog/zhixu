// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { clearUndoHistory, getUndoState, isAppUndoShortcut, markAttachmentDeletedForUndo, performUserAction, registerUndoPreparation, undoLastAction } from "../src/client/action-history";
import { clientDb, entityKey, putServerEntity, queueUpsert } from "../src/client/db";
import { createBaseEntity, INBOX_ID, type BaseEntity, type EntityType, type Task } from "../src/shared/types";

const list = { ...createBaseEntity(INBOX_ID), name: "收集箱", color: "#4777f6", sortOrder: 0, archived: false, isInbox: true };
function task(title = "原任务"): Task {
  return { ...createBaseEntity(), title, note: "原备注", listId: INBOX_ID, tagIds: [], status: "active", priority: 0, pinned: false, allDay: true, date: "2026-09-19", timezone: "Asia/Shanghai", sortOrder: 0 };
}
async function seed(type: EntityType, entity: BaseEntity) {
  await putServerEntity(type, entity.id, 1, { ...entity, version: 1 });
}
async function read(id: string) { return (await clientDb.entities.get(entityKey("task", id)))!.data; }
async function edit(entity: Task) { await performUserAction([{ action: "upsert", type: "task", entity }]); }
async function remote(entity: Task) {
  await clientDb.outbox.clear();
  await putServerEntity("task", entity.id, 8, { ...entity, version: 8 });
}
beforeEach(async () => {
  clearUndoHistory();
  await clientDb.entities.clear();
  await clientDb.outbox.clear();
  await clientDb.conflicts.clear();
  await clientDb.meta.clear();
  localStorage.clear();
  await seed("list", list);
});

describe("user action undo", () => {
  it("undoes an edit and queues the inverse through ordinary synchronization", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, title: "新标题" });
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).title).toBe(original.title);
    expect((await clientDb.outbox.toArray())[0]).toMatchObject({ action: "upsert", undoGuard: true, entity: { title: original.title } });
    expect(getUndoState().count).toBe(0);
  });
  it("undoes creation with a recoverable delete", async () => {
    const created = task(); await edit(created);
    expect(await undoLastAction()).toBe(true);
    expect((await read(created.id)).deletedAt).toBeTruthy();
  });
  it("undoes completion", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, status: "completed", completedAt: new Date().toISOString() });
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).status).toBe("active");
    expect((await read(original.id)).completedAt).toBeUndefined();
  });
  it("restores a deleted task even after the server rewrites the tombstone timestamp", async () => {
    const original = task(); await seed("task", original);
    await performUserAction([{ action: "delete", type: "task", id: original.id }]);
    await clientDb.outbox.clear();
    const deletedAt = "2026-09-20T00:00:00.000Z";
    await putServerEntity("task", original.id, 2, { ...original, version: 2, deletedAt }, deletedAt);
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).deletedAt).toBeNull();
    expect((await clientDb.outbox.toArray())[0]).toMatchObject({ action: "restore", baseVersion: 2, undoGuard: true });
  });
  it("undoes a recycle-bin restore", async () => {
    const original = task(); const stamp = new Date().toISOString();
    await putServerEntity("task", original.id, 1, { ...original, deletedAt: stamp }, stamp);
    await performUserAction([{ action: "restore", type: "task", entity: original }]);
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).deletedAt).toBeTruthy();
  });
  it("undoes a multi-row drag as exactly one step", async () => {
    const a = task("A"), b = { ...task("B"), sortOrder: 1000 };
    await seed("task", a); await seed("task", b);
    await performUserAction([
      { action: "upsert", type: "task", entity: { ...a, sortOrder: 1000 } },
      { action: "upsert", type: "task", entity: { ...b, sortOrder: 0 } }
    ], "调整任务顺序");
    expect(getUndoState().count).toBe(1);
    expect(await undoLastAction()).toBe(true);
    expect((await read(a.id)).sortOrder).toBe(0);
    expect((await read(b.id)).sortOrder).toBe(1000);
  });
  it("preserves new phone edits to unrelated fields after an acknowledged save", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, priority: 3 });
    await remote({ ...original, priority: 3, note: "手机最新备注" });
    expect(await undoLastAction()).toBe(true);
    expect(await read(original.id)).toMatchObject({ priority: 0, note: "手机最新备注", version: 8 });
    expect((await clientDb.outbox.toArray())[0].baseVersion).toBe(8);
  });
  it("blocks undo if the phone changed the same field", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, title: "电脑标题" });
    await remote({ ...original, title: "手机标题" });
    expect(await undoLastAction()).toBe(false);
    expect((await read(original.id)).title).toBe("手机标题");
    expect(getUndoState()).toMatchObject({ count: 1, error: true });
    expect(await clientDb.outbox.count()).toBe(0);
  });
  it("never partially undoes a batch when one member has changed remotely", async () => {
    const a = task("A"), b = task("B");
    await seed("task", a); await seed("task", b);
    await performUserAction([a, b].map(entity => ({ action: "upsert", type: "task", entity: { ...entity, sortOrder: 1000 } })));
    await remote({ ...b, sortOrder: 9000 });
    expect(await undoLastAction()).toBe(false);
    expect((await read(a.id)).sortOrder).toBe(1000);
    expect((await read(b.id)).sortOrder).toBe(9000);
  });
  it("does not resurrect a remotely purged task", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, title: "已编辑" });
    await putServerEntity("task", original.id, 3, undefined, undefined, true);
    expect(await undoLastAction()).toBe(false);
    expect((await clientDb.entities.get(entityKey("task", original.id)))?.data.title).toBe("已编辑");
    expect((await clientDb.outbox.toArray())[0].error).toBe("conflict");
  });
  it("does not discard a pending manual sync conflict", async () => {
    const original = task(); await seed("task", original); await edit({ ...original, priority: 3 });
    await clientDb.outbox.toCollection().modify({ error: "conflict" });
    expect(await undoLastAction()).toBe(false);
    expect((await read(original.id)).priority).toBe(3);
  });
  it("protects a new child added to a task before undoing the parent's creation", async () => {
    const parent = task(); await edit(parent);
    await seed("task", { ...task("新子任务"), parentId: parent.id });
    expect(await undoLastAction()).toBe(false);
    expect((await read(parent.id)).deletedAt).toBeNull();
  });
  it("protects a newly created task if another device adds an optional field", async () => {
    const original = task(); await edit(original);
    await remote({ ...original, groupId: crypto.randomUUID() });
    expect(await undoLastAction()).toBe(false);
    expect((await read(original.id)).deletedAt).toBeNull();
  });
  it("keeps the remote conflict guard if an unsent undo is followed by another edit", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, title: "B" }); await undoLastAction();
    await edit({ ...original, note: "另一处编辑" });
    expect((await clientDb.outbox.toArray())[0].undoGuard).toBe(true);
  });
  it("does not restore a task into a group deleted on another device", async () => {
    const group = { ...createBaseEntity(), listId: INBOX_ID, name: "分组", sortOrder: 0 };
    await seed("group", group);
    const original = { ...task(), groupId: group.id }; await seed("task", original);
    await edit({ ...original, groupId: null });
    await clientDb.entities.delete(entityKey("group", group.id));
    expect(await undoLastAction()).toBe(false);
    expect((await read(original.id)).groupId).toBeNull();
  });
  it("restores a group and its assignments together", async () => {
    const group = { ...createBaseEntity(), listId: INBOX_ID, name: "分组", sortOrder: 0 };
    const original = { ...task(), groupId: group.id };
    await seed("group", group); await seed("task", original);
    await performUserAction([
      { action: "upsert", type: "task", entity: { ...original, groupId: null } },
      { action: "delete", type: "group", id: group.id }
    ]);
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).groupId).toBe(group.id);
    expect((await clientDb.entities.get(entityKey("group", group.id)))?.deletedAt).toBeNull();
  });
  it("walks back consecutive actions including versions updated by synchronization", async () => {
    const original = task(); await seed("task", original);
    await edit({ ...original, title: "B" });
    await edit({ ...original, title: "C" });
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).title).toBe("B");
    expect(await undoLastAction()).toBe(true);
    expect((await read(original.id)).title).toBe(original.title);
  });
  it("waits for a save already queued before Ctrl+Z", async () => {
    const original = task(); await seed("task", original);
    const saving = edit({ ...original, title: "B" });
    const undoing = undoLastAction();
    await saving; expect(await undoing).toBe(true);
    expect((await read(original.id)).title).toBe(original.title);
  });
  it("flushes the active editor before choosing which action to undo", async () => {
    const original = task(); await seed("task", original);
    const unregister = registerUndoPreparation(async () => { await edit({ ...original, title: "待保存" }); return true; });
    try { expect(await undoLastAction()).toBe(true); } finally { unregister(); }
    expect((await read(original.id)).title).toBe(original.title);
  });
  it("does not record a no-op blur/save", async () => {
    const original = task(); await seed("task", original); await edit(original);
    expect(getUndoState().count).toBe(0);
  });
  it("does not record server updates or automatic conflict-repair writes", async () => {
    const original = task(); await seed("task", original); await queueUpsert("task", { ...original, title: "repair" });
    expect(getUndoState().count).toBe(0);
  });
  it("bounds history to 50 actions", async () => {
    const original = task(); await seed("task", original);
    for (let i = 0; i < 55; i++) await edit({ ...original, title: String(i) });
    expect(getUndoState().count).toBe(50);
  });
  it("clearly marks operations with server-generated recurrence side effects unsupported", async () => {
    const original = { ...task(), recurrence: { frequency: "daily" as const, interval: 1, anchor: "2026-09-19" } };
    await seed("task", original); await edit({ ...original, status: "completed" });
    expect(await undoLastAction()).toBe(false);
    expect(getUndoState().message).toContain("周期任务");
  });
  it("clears undo history at irreversible operations and session boundaries", async () => {
    await edit(task()); clearUndoHistory("永久删除无法撤销");
    expect(await undoLastAction()).toBe(false);
    expect(getUndoState().message).toContain("永久删除");
    clearUndoHistory(); expect(getUndoState().message).toBe("");
  });
  it("does not put a deleted attachment link back through a later note save", async () => {
    const attachmentId = crypto.randomUUID();
    const original = { ...task(), note: `<img src="/api/v1/attachments/${attachmentId}">` };
    await seed("task", original);
    markAttachmentDeletedForUndo(attachmentId);
    await edit({ ...original, note: "" });
    expect(await undoLastAction()).toBe(false);
    expect((await read(original.id)).note).toBe("");
    expect(getUndoState().message).toContain("附件文件已删除");
  });
});

describe("Ctrl+Z ownership", () => {
  function shortcut(element: HTMLElement, init: KeyboardEventInit = {}) {
    document.body.append(element);
    const event = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, composed: true, ...init });
    let handled = false;
    const listener = (event: KeyboardEvent) => { handled = isAppUndoShortcut(event); };
    window.addEventListener("keydown", listener);
    element.dispatchEvent(event);
    window.removeEventListener("keydown", listener); element.remove();
    return handled;
  }
  it("handles Ctrl+Z and Command+Z outside editors", () => {
    expect(shortcut(document.createElement("button"))).toBe(true);
    expect(shortcut(document.createElement("div"), { ctrlKey: false, metaKey: true })).toBe(true);
  });
  it("leaves title, text, search and rich-note undo to the native editor", () => {
    for (const tag of ["input", "textarea", "select"]) expect(shortcut(document.createElement(tag))).toBe(false);
    const editor = document.createElement("div"); editor.setAttribute("contenteditable", "true");
    expect(shortcut(editor)).toBe(false);
    const nested = document.createElement("div"); nested.setAttribute("contenteditable", "true");
    const span = document.createElement("span"); nested.append(span); document.body.append(nested);
    const event = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true });
    let handled = true; nested.addEventListener("keydown", e => { handled = isAppUndoShortcut(e); }); span.dispatchEvent(event);
    expect(handled).toBe(false); nested.remove();
  });
  it("does not hijack redo, IME composition or unrelated keys", () => {
    expect(shortcut(document.createElement("div"), { shiftKey: true })).toBe(false);
    expect(shortcut(document.createElement("div"), { isComposing: true })).toBe(false);
    expect(shortcut(document.createElement("div"), { key: "y" })).toBe(false);
  });
});
