import { describe, expect, it, vi } from "vitest";
import { updateAppBadge } from "../src/client/calendar-utils";
import { incompleteCalendarTaskCountForToday } from "../src/shared/badge";
import type { Task } from "../src/shared/types";

const now = "2026-08-09T00:00:00.000Z";

function task(id: string, input: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    note: "",
    listId: "direction",
    parentId: null,
    tagIds: [],
    status: "active",
    priority: 0,
    pinned: false,
    allDay: true,
    date: "2026-08-09",
    startAt: null,
    endAt: null,
    timezone: "Asia/Shanghai",
    completedAt: null,
    groupId: null,
    sortOrder: 1000,
    recurrence: null,
    reminder: null,
    seriesId: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
    ...input
  };
}

describe("主屏幕角标计数", () => {
  it("只统计今天未完成且未删除的日历任务", () => {
    const tasks = [
      task("all-day"),
      task("timed", { allDay: false, date: null, startAt: "2026-08-09T08:30:00+08:00" }),
      task("completed", { status: "completed", completedAt: now }),
      task("deleted", { deletedAt: now }),
      task("tomorrow", { date: "2026-08-10" }),
      task("undated", { date: null })
    ];

    expect(incompleteCalendarTaskCountForToday(tasks, new Date("2026-08-09T12:00:00+08:00"))).toBe(2);
  });

  it("有任务时写入数字，没有任务时清除角标", async () => {
    const setAppBadge = vi.fn(async () => undefined);
    const clearAppBadge = vi.fn(async () => undefined);
    const target = { setAppBadge, clearAppBadge };

    await updateAppBadge(3, target);
    expect(setAppBadge).toHaveBeenCalledWith(3);
    await updateAppBadge(0, target);
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
  });
});
