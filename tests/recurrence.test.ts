import { describe, expect, it } from "vitest";
import { nextOccurrence } from "../src/server/recurrence.js";

describe("固定日历周期", () => {
  it("每日任务跳过已经错过的周期", () => {
    const result = nextOccurrence(
      { frequency: "daily", interval: 1, anchor: "2026-07-01T09:00:00.000Z" },
      new Date("2026-07-04T12:00:00.000Z")
    );
    expect(result.toISOString()).toBe("2026-07-05T09:00:00.000Z");
  });

  it("每月 31 日在短月份落到月末", () => {
    const result = nextOccurrence(
      { frequency: "monthly", interval: 1, dayOfMonth: 31, anchor: "2026-01-31T09:00:00.000Z" },
      new Date("2026-01-31T10:00:00.000Z")
    );
    expect(result.toISOString()).toBe("2026-02-28T09:00:00.000Z");
  });

  it("闰日年度任务在非闰年落到二月末", () => {
    const result = nextOccurrence(
      { frequency: "yearly", interval: 1, month: 2, dayOfMonth: 29, anchor: "2024-02-29T09:00:00.000Z" },
      new Date("2024-03-01T00:00:00.000Z")
    );
    expect(result.toISOString()).toBe("2025-02-28T09:00:00.000Z");
  });

  it("每周任务只命中指定星期", () => {
    const result = nextOccurrence(
      { frequency: "weekly", interval: 1, byWeekdays: [1, 5], anchor: "2026-07-20T09:00:00.000Z" },
      new Date("2026-07-21T10:00:00.000Z")
    );
    expect(result.getUTCDay()).toBe(5);
  });
});
