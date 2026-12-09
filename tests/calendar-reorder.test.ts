import { describe, expect, it } from "vitest";
import { makeTask } from "../src/client/board-task-utils";
import { compareCalendarTasks, reorderCalendarTasks } from "../src/client/calendar-utils";
const tasks = ["甲", "乙", "丙", "丁"].map((title, i) => ({ ...makeTask(title), id: title, allDay: true, date: "2026-10-03", sortOrder: i * 1000 }));
describe("日历同一天排序", () => {
  it("向上和向下插入，不改变日期或看板顺序", () => {
    const up = reorderCalendarTasks(tasks, "丁", "甲", false);
    expect(up.map(t => t.id)).toEqual(["丁", "甲", "乙", "丙"]);
    expect(up.every(t => t.date === "2026-10-03" && t.sortOrder === tasks.find(x => x.id === t.id)!.sortOrder)).toBe(true);
    const down = reorderCalendarTasks(up, "丁", "丙", true);
    expect(down.sort(compareCalendarTasks).map(t => t.id)).toEqual(["甲", "乙", "丙", "丁"]);
  });
  it("没有移动、跨日期、删除项不生成排序", () => {
    expect(reorderCalendarTasks(tasks, "甲", "乙", false)).toEqual([]);
    expect(reorderCalendarTasks(tasks, "甲", "甲", false)).toEqual([]);
    expect(reorderCalendarTasks([...tasks, { ...tasks[0], id: "外", date: "2026-10-04" }], "外", "甲", false)).toEqual([]);
    expect(reorderCalendarTasks(tasks.map(t => ({ ...t, deletedAt: "2026-10-03" })), "丁", "甲", false)).toEqual([]);
  });
  it("保留有时间优先和时间先后，只允许相同时间内排序", () => {
    const timed = tasks.map((t,i) => ({ ...t, allDay: false, startAt: `2026-10-03T0${i + 1}:00:00Z` }));
    expect(reorderCalendarTasks(timed, "丁", "甲", false)).toEqual([]);
    expect([...tasks, ...timed].sort(compareCalendarTasks).slice(0,4).every(t => !t.allDay)).toBe(true);
  });
});
