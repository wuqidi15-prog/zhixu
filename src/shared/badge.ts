import { formatInTimeZone } from "date-fns-tz";
import type { Task } from "./types.js";

export function taskCalendarDateKey(task: Task, timeZone = "Asia/Shanghai"): string | null {
  if (task.allDay) return task.date ?? null;
  if (!task.startAt) return null;
  return formatInTimeZone(new Date(task.startAt), timeZone, "yyyy-MM-dd");
}

export function incompleteCalendarTaskCountForDay(
  tasks: Task[],
  dayKey: string,
  timeZone = "Asia/Shanghai"
): number {
  return tasks.filter((task) => (
    !task.deletedAt
    && task.status === "active"
    && taskCalendarDateKey(task, timeZone) === dayKey
  )).length;
}

export function incompleteCalendarTaskCountForToday(
  tasks: Task[],
  now = new Date(),
  timeZone = "Asia/Shanghai"
): number {
  return incompleteCalendarTaskCountForDay(
    tasks,
    formatInTimeZone(now, timeZone, "yyyy-MM-dd"),
    timeZone
  );
}
