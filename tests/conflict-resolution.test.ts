import { describe, expect, it } from "vitest";
import { planFieldLevelConflictResolution, planNewestConflictResolution } from "../src/client/conflict-resolution";
import type { OutboxRecord } from "../src/client/db";
import type { SyncConflict } from "../src/shared/types";

const localTime = "2026-08-10T08:00:00.000Z";
const serverTime = "2026-08-10T07:00:00.000Z";

function operation(overrides: Partial<OutboxRecord> = {}): OutboxRecord {
  return {
    operationId: "11111111-1111-4111-8111-111111111111",
    entityKey: "task:22222222-2222-4222-8222-222222222222",
    deviceId: "device-a",
    entityType: "task",
    entityId: "22222222-2222-4222-8222-222222222222",
    action: "upsert",
    baseVersion: 1,
    entity: { id: "22222222-2222-4222-8222-222222222222", updatedAt: localTime },
    createdAt: localTime,
    ...overrides
  };
}

function conflict(serverEntity: Record<string, unknown> | undefined): SyncConflict {
  return {
    operationId: "11111111-1111-4111-8111-111111111111",
    entityType: "task",
    entityId: "22222222-2222-4222-8222-222222222222",
    serverEntity,
    serverVersion: 2
  };
}

describe("last-write-wins conflict resolution", () => {
  it("never force-applies an undo over a newer server operation", () => {
    expect(planNewestConflictResolution(conflict({ updatedAt: serverTime }), operation({ action: "delete", undoGuard: true }))).toEqual({ winner: "manual" });
    expect(planFieldLevelConflictResolution(conflict({ updatedAt: serverTime }), operation({ undoGuard: true }))).toEqual({ winner: "manual" });
    expect(planFieldLevelConflictResolution(conflict({ deletedAt: serverTime }), operation({ action: "restore", undoGuard: true }))).toEqual({ winner: "manual" });
  });
  it("keeps a newer local edit", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: serverTime }),
      operation()
    )).toMatchObject({ winner: "local", retryAction: "upsert" });
  });

  it("keeps a newer server edit", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: localTime }),
      operation({
        entity: { updatedAt: serverTime },
        createdAt: serverTime
      })
    )).toMatchObject({ winner: "server" });
  });

  it("uses the server as the deterministic tie breaker", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: localTime }),
      operation()
    )).toMatchObject({ winner: "server" });
  });

  it("converts a newer local save into an explicit restore over a server tombstone", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: serverTime, deletedAt: serverTime }),
      operation()
    )).toMatchObject({ winner: "local", retryAction: "restore" });
  });

  it("compares a local delete using its queued creation time", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: serverTime }),
      operation({ action: "delete", entity: undefined })
    )).toMatchObject({ winner: "local", retryAction: "delete" });
  });

  it("preserves an unsent edit after a server purge for an explicit choice", () => {
    expect(planNewestConflictResolution(
      conflict(undefined),
      operation()
    )).toEqual({ winner: "manual" });
  });

  it("leaves permanent-delete conflicts for explicit confirmation", () => {
    expect(planNewestConflictResolution(
      conflict({ updatedAt: serverTime }),
      operation({ action: "purge", entity: undefined })
    )).toEqual({ winner: "manual" });
  });
});

describe("field-level three-way conflict resolution", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const base = {
    id,
    title: "示例",
    note: "旧备注",
    priority: 0,
    updatedAt: "2026-08-10T06:00:00.000Z",
    createdAt: "2026-08-01T00:00:00.000Z",
    version: 1,
    deletedAt: null
  };

  it("keeps independent phone and desktop field edits", () => {
    const plan = planFieldLevelConflictResolution(
      {
        ...conflict({ ...base, note: "手机备注", updatedAt: serverTime, version: 2 }),
        baseEntity: base
      },
      operation({
        baseEntity: base,
        entity: { ...base, priority: 3, updatedAt: localTime }
      })
    );

    expect(plan).toMatchObject({
      winner: "local",
      mergedEntity: { note: "手机备注", priority: 3, version: 2 }
    });
  });

  it("keeps the newer server value when both devices edit the same field", () => {
    const plan = planFieldLevelConflictResolution(
      {
        ...conflict({ ...base, note: "手机较新", updatedAt: localTime, version: 2 }),
        baseEntity: base
      },
      operation({
        baseEntity: base,
        entity: { ...base, note: "电脑较旧", updatedAt: serverTime },
        createdAt: serverTime
      })
    );

    expect(plan).toMatchObject({ winner: "server", conflictingFields: ["note"] });
  });

  it("keeps the newer local value when both devices edit the same field", () => {
    const plan = planFieldLevelConflictResolution(
      {
        ...conflict({ ...base, note: "手机较旧", updatedAt: serverTime, version: 2 }),
        baseEntity: base
      },
      operation({
        baseEntity: base,
        entity: { ...base, note: "电脑较新", updatedAt: localTime }
      })
    );

    expect(plan).toMatchObject({
      winner: "local",
      conflictingFields: ["note"],
      mergedEntity: { note: "电脑较新" }
    });
  });

  it("does not force an entire stale record when no common base is available", () => {
    expect(planFieldLevelConflictResolution(
      conflict({ ...base, note: "服务器内容", updatedAt: serverTime, version: 2 }),
      operation({ entity: { ...base, note: "本地内容", updatedAt: localTime } })
    )).toEqual({ winner: "manual" });
  });
});
