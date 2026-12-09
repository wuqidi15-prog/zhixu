import { describe, expect, it, vi } from "vitest";
import { moveBoardTaskUpdates, reorderBoardTasks } from "../src/client/board-task-utils";
import type { Task } from "../src/shared/types";

const timestamp = "2026-09-22T02:00:00.000Z";

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id, title: id, note: "保留备注", listId: "contacts", parentId: null,
    tagIds: ["friend"], status: "active", priority: 0, pinned: false,
    allDay: true, date: "2026-09-23", startAt: null, endAt: null,
    timezone: "Asia/Shanghai", completedAt: null, groupId: "old-group",
    sortOrder: 1000, recurrence: null, reminder: null, seriesId: null,
    createdAt: timestamp, updatedAt: timestamp, version: 3, deletedAt: null,
    ...overrides
  };
}

describe("board group movement consistency", () => {
  it("appends changed descendants after the existing top-level reorder result", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id, sortOrder: 7000 });
    const completed = task("completed", { parentId: child.id, status: "completed", completedAt: timestamp, sortOrder: 8000 });
    const target = task("target", { groupId: "new-group", sortOrder: 2000 });

    const updates = reorderBoardTasks([parent, child, completed, target], parent.id, target.id, "after");

    expect(updates.map((item) => item.id)).toEqual(["target", "parent", "child", "completed"]);
    expect(updates.slice(0, 2).map((item) => item.sortOrder)).toEqual([1000, 2000]);
    expect(updates[2]).toEqual({ ...child, groupId: "new-group" });
    expect(updates[3]).toEqual({ ...completed, groupId: "new-group" });
    expect(parent.groupId).toBe("old-group");
    expect(child.groupId).toBe("old-group");
  });

  it("corrects descendant list ownership to the moved parent's list without changing the parent link", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id, listId: "wrong-list" });
    const target = task("target", { groupId: "new-group" });

    const updates = reorderBoardTasks([parent, child, target], parent.id, target.id, "before");

    expect(updates.find((item) => item.id === child.id)).toEqual({ ...child, listId: parent.listId, groupId: target.groupId });
  });

  it("does not append unchanged children during a same-group reorder", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id });
    const target = task("target");

    expect(reorderBoardTasks([parent, child, target], parent.id, target.id, "after").map((item) => item.id)).toEqual(["target", "parent"]);
  });

  it("moves the branch into an empty group and changes only location fields", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id, sortOrder: 6000 });
    const completed = task("completed", { parentId: parent.id, status: "completed", completedAt: timestamp, sortOrder: 7000 });
    const now = vi.spyOn(Date, "now").mockReturnValue(123456);
    try {
      expect(moveBoardTaskUpdates([parent, child, completed], parent.id, "empty-group")).toEqual([
        { ...parent, groupId: "empty-group", sortOrder: 123456 },
        { ...child, groupId: "empty-group" },
        { ...completed, groupId: "empty-group" }
      ]);
    } finally {
      now.mockRestore();
    }
  });

  it("does not modify recycled or unrelated tasks, but reaches live deeper descendants", () => {
    const parent = task("parent");
    const recycled = task("recycled", { parentId: parent.id, deletedAt: timestamp });
    const grandchild = task("grandchild", { parentId: recycled.id });
    const unrelated = task("unrelated");
    const unrelatedChild = task("unrelated-child", { parentId: unrelated.id });

    const updates = moveBoardTaskUpdates([parent, recycled, grandchild, unrelated, unrelatedChild], parent.id, "new-group");

    expect(updates.map((item) => item.id)).toEqual(["parent", "grandchild"]);
    expect(updates[1]).toEqual({ ...grandchild, groupId: "new-group" });
    expect(recycled.groupId).toBe("old-group");
  });

  it("does not write anything when the group and all child placements are already correct", () => {
    const parent = task("parent", { groupId: null });
    const child = task("child", { parentId: parent.id, groupId: undefined });
    expect(moveBoardTaskUpdates([parent, child], parent.id, null)).toEqual([]);
  });

  it("repairs only inconsistent child placement when the parent already belongs to the target group", () => {
    const parent = task("parent");
    const correct = task("correct", { parentId: parent.id });
    const wrong = task("wrong", { parentId: parent.id, groupId: "wrong-group" });
    expect(moveBoardTaskUpdates([parent, correct, wrong], parent.id, "old-group")).toEqual([{ ...wrong, groupId: "old-group" }]);
  });

  it("preserves lifting a subtask to the top level, with its descendants following it", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id });
    const grandchild = task("grandchild", { parentId: child.id });

    const updates = moveBoardTaskUpdates([parent, child, grandchild], child.id, "new-group");

    expect(updates.map((item) => item.id)).toEqual(["child", "grandchild"]);
    expect(updates[0]).toMatchObject({ parentId: null, listId: "contacts", groupId: "new-group" });
    expect(updates[1]).toEqual({ ...grandchild, groupId: "new-group" });
  });

  it("normalizes missing destination groups to ungrouped for parent and children", () => {
    const parent = task("parent");
    const child = task("child", { parentId: parent.id });
    const target = task("target", { groupId: undefined });
    expect(reorderBoardTasks([parent, child, target], parent.id, target.id, "before").filter((item) => item.id !== target.id).every((item) => item.groupId === null)).toBe(true);
  });

  it("safely terminates on a malformed parent cycle without duplicate updates", () => {
    const first = task("first", { parentId: "second" });
    const second = task("second", { parentId: "first" });
    const updates = moveBoardTaskUpdates([first, second], first.id, "new-group");
    expect(updates.map((item) => item.id)).toEqual(["first", "second"]);
    expect(updates[0].parentId).toBe(null);
    expect(updates[1].parentId).toBe("first");
  });

  it("ignores a missing or recycled move source", () => {
    const recycled = task("recycled", { deletedAt: timestamp });
    expect(moveBoardTaskUpdates([recycled], "missing", "new-group")).toEqual([]);
    expect(moveBoardTaskUpdates([recycled], recycled.id, "new-group")).toEqual([]);
  });

  it("retains reorder rejection for cross-list, self, missing, or nested targets", () => {
    const parent = task("parent");
    const crossList = task("cross-list", { listId: "direction" });
    const nested = task("nested", { parentId: parent.id });
    const tasks = [parent, crossList, nested];
    for (const targetId of [parent.id, crossList.id, nested.id, "missing"]) {
      expect(reorderBoardTasks(tasks, parent.id, targetId, "after")).toEqual([]);
    }
  });
});
