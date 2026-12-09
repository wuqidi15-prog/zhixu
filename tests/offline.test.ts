// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import type { Task } from "../src/shared/types";
import { createBaseEntity, INBOX_ID } from "../src/shared/types";
import {
  clientDb,
  forgetOfflineSession,
  putServerEntity,
  queueDelete,
  queuePurge,
  queueRestore,
  queueUpsert,
  readOfflineSession,
  rememberOfflineSession
} from "../src/client/db";
import { createOfflineClientSession, isMobileOfflineClient } from "../src/client/offline-session";

function task(title: string): Task {
  return {
    ...createBaseEntity(),
    title,
    note: "",
    listId: INBOX_ID,
    tagIds: [],
    status: "active",
    priority: 0,
    pinned: false,
    allDay: true,
    date: null,
    startAt: null,
    endAt: null,
    timezone: "Asia/Shanghai",
    completedAt: null,
    sortOrder: 1,
    recurrence: null,
    reminder: null,
    seriesId: null
  };
}

beforeEach(async () => {
  await clientDb.entities.clear();
  await clientDb.outbox.clear();
  await clientDb.conflicts.clear();
  await clientDb.meta.clear();
  localStorage.clear();
});

describe("offline session fallback", () => {
  it("opens an empty local workspace when the private server is unavailable", async () => {
    expect(await createOfflineClientSession(true)).toMatchObject({
      authenticated: true,
      setupRequired: false,
      username: "本机离线",
      offline: true
    });
  });

  it("restores a recently authenticated local session", async () => {
    const now = Date.now();
    await rememberOfflineSession("WD", now);

    expect(await readOfflineSession(now + 1000)).toMatchObject({ username: "WD" });
    expect(await createOfflineClientSession(true)).toMatchObject({ username: "WD", offline: true });
  });

  it("blocks the desktop workspace when the private server is unavailable", async () => {
    await rememberOfflineSession("WD");

    expect(await createOfflineClientSession(false)).toEqual({
      authenticated: false,
      setupRequired: false,
      offline: true,
      offlineAccessBlocked: true
    });
  });

  it("allows offline access only for mobile clients", () => {
    expect(isMobileOfflineClient({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5 })).toBe(true);
    expect(isMobileOfflineClient({ userAgent: "Mozilla/5.0 (Linux; Android 15)", platform: "Linux armv8l", maxTouchPoints: 5 })).toBe(true);
    expect(isMobileOfflineClient({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(isMobileOfflineClient({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 })).toBe(false);
  });

  it("rejects expired and malformed local sessions", async () => {
    const now = Date.UTC(2026, 7, 9, 12);
    await rememberOfflineSession("WD", now);
    expect(await readOfflineSession(now + 31 * 24 * 60 * 60 * 1000)).toBeNull();

    await clientDb.meta.put({ id: "trusted-offline-session:v1", value: "not-json" });
    expect(await readOfflineSession(now)).toBeNull();
  });

  it("removes the local session on logout", async () => {
    await rememberOfflineSession("WD");
    await forgetOfflineSession();
    expect(await readOfflineSession()).toBeNull();
  });
});

describe("离线队列", () => {
  it("同一实体的多次编辑合并为一条操作", async () => {
    const item = task("第一版");
    await queueUpsert("task", item);
    const firstOperationId = (await clientDb.outbox.toArray())[0]?.operationId;
    await queueUpsert("task", { ...item, title: "第二版" });
    expect(await clientDb.outbox.count()).toBe(1);
    expect((await clientDb.outbox.toArray())[0]?.operationId).not.toBe(firstOperationId);
    expect((await clientDb.entities.get(`task:${item.id}`))?.data.title).toBe("第二版");
  });

  it("内容没有变化时不会制造新的待同步版本", async () => {
    const item = { ...task("没有变化"), version: 3 };
    await clientDb.entities.put({
      key: `task:${item.id}`,
      entityType: "task",
      entityId: item.id,
      data: item,
      serverVersion: 3,
      updatedAt: item.updatedAt,
      deletedAt: null
    });

    await queueUpsert("task", { ...item, updatedAt: new Date().toISOString() });

    expect(await clientDb.outbox.count()).toBe(0);
    expect((await clientDb.entities.get(`task:${item.id}`))?.data).toEqual(item);
  });

  it("离线删除保留墓碑并轮换幂等操作号", async () => {
    const item = task("待删除");
    await queueUpsert("task", item);
    const upsertOperationId = (await clientDb.outbox.toArray())[0]?.operationId;
    await queueDelete("task", item.id);
    expect(await clientDb.outbox.count()).toBe(1);
    expect((await clientDb.outbox.toArray())[0]?.operationId).not.toBe(upsertOperationId);
    expect((await clientDb.entities.get(`task:${item.id}`))?.deletedAt).toBeTruthy();
  });

  it("永久删除移除本地实体并排队同步清除", async () => {
    const item = task("永久删除");
    await queueUpsert("task", item);
    await queueDelete("task", item.id);
    await queuePurge("task", item.id);
    expect(await clientDb.entities.get(`task:${item.id}`)).toBeUndefined();
    const operation = (await clientDb.outbox.toArray())[0];
    expect(operation?.action).toBe("purge");
    expect(operation?.entityId).toBe(item.id);
  });

  it("普通保存不会复活已被其他设备删除的任务", async () => {
    const item = task("不能复活");
    const deletedAt = new Date().toISOString();
    await clientDb.entities.put({
      key: `task:${item.id}`,
      entityType: "task",
      entityId: item.id,
      data: { ...item, version: 2, deletedAt },
      serverVersion: 2,
      updatedAt: deletedAt,
      deletedAt
    });

    await queueUpsert("task", { ...item, title: "旧编辑器自动保存" });

    expect(await clientDb.outbox.count()).toBe(0);
    expect((await clientDb.entities.get(`task:${item.id}`))?.deletedAt).toBe(deletedAt);
  });

  it("只有显式恢复才能复活回收站任务", async () => {
    const item = task("可恢复");
    const deletedAt = new Date().toISOString();
    await clientDb.entities.put({
      key: `task:${item.id}`,
      entityType: "task",
      entityId: item.id,
      data: { ...item, version: 3, deletedAt },
      serverVersion: 3,
      updatedAt: deletedAt,
      deletedAt
    });

    await queueRestore("task", item);

    expect((await clientDb.outbox.toArray())[0]?.action).toBe("restore");
    expect((await clientDb.entities.get(`task:${item.id}`))?.deletedAt).toBeNull();
  });

  it("服务器删除不会直接丢弃等待上传的普通保存", async () => {
    const item = task("旧的本地保存");
    await queueUpsert("task", item);
    const deletedAt = new Date().toISOString();

    const handled = await putServerEntity(
      "task",
      item.id,
      8,
      { ...item, version: 8, deletedAt },
      deletedAt
    );

    expect(handled).toBe(false);
    expect(await clientDb.outbox.count()).toBe(1);
    expect((await clientDb.outbox.toArray())[0]?.action).toBe("upsert");
    expect((await clientDb.entities.get(`task:${item.id}`))?.deletedAt).toBeNull();
  });

  it("服务器删除不能越过显式恢复操作", async () => {
    const item = task("显式恢复");
    const deletedAt = new Date().toISOString();
    await clientDb.entities.put({
      key: `task:${item.id}`,
      entityType: "task",
      entityId: item.id,
      data: { ...item, version: 3, deletedAt },
      serverVersion: 3,
      updatedAt: deletedAt,
      deletedAt
    });
    await queueRestore("task", item);

    const handled = await putServerEntity(
      "task",
      item.id,
      4,
      { ...item, version: 4, deletedAt },
      deletedAt
    );

    expect(handled).toBe(false);
    expect((await clientDb.outbox.toArray())[0]?.action).toBe("restore");
    expect((await clientDb.entities.get(`task:${item.id}`))?.deletedAt).toBeNull();
  });
});
