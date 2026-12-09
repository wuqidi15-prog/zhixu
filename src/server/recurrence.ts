import { addDays, addMonths, addYears, differenceInCalendarDays, differenceInCalendarWeeks, getDaysInMonth } from "date-fns";
import type { RecurrenceRule, Task } from "../shared/types.js";

function atUtcDate(value: string): Date {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00.000Z`) : new Date(value);
}

function withClampedDay(base: Date, year: number, month: number, day: number): Date {
  const candidate = new Date(base);
  candidate.setUTCFullYear(year, month, 1);
  candidate.setUTCDate(Math.min(day, getDaysInMonth(candidate)));
  return candidate;
}

export function nextOccurrence(rule: RecurrenceRule, after: Date): Date {
  const anchor = atUtcDate(rule.anchor);
  const interval = Math.max(1, rule.interval);

  if (rule.frequency === "daily") {
    const elapsed = Math.max(0, differenceInCalendarDays(after, anchor));
    let candidate = addDays(anchor, Math.floor(elapsed / interval) * interval);
    while (candidate <= after) candidate = addDays(candidate, interval);
    return candidate;
  }

  if (rule.frequency === "weekly") {
    const weekdays = rule.byWeekdays?.length ? rule.byWeekdays : [anchor.getUTCDay()];
    let candidate = addDays(new Date(after), 1);
    candidate.setUTCHours(anchor.getUTCHours(), anchor.getUTCMinutes(), anchor.getUTCSeconds(), anchor.getUTCMilliseconds());
    for (let count = 0; count < 3700; count += 1) {
      const weeks = differenceInCalendarWeeks(candidate, anchor, { weekStartsOn: 1 });
      if (candidate >= anchor && weeks % interval === 0 && weekdays.includes(candidate.getUTCDay())) return candidate;
      candidate = addDays(candidate, 1);
    }
  }

  if (rule.frequency === "monthly") {
    const targetDay = rule.dayOfMonth ?? anchor.getUTCDate();
    let step = 0;
    while (step < 2400) {
      const monthBase = addMonths(anchor, step * interval);
      const candidate = withClampedDay(anchor, monthBase.getUTCFullYear(), monthBase.getUTCMonth(), targetDay);
      if (candidate > after) return candidate;
      step += 1;
    }
  }

  const targetMonth = (rule.month ?? anchor.getUTCMonth() + 1) - 1;
  const targetDay = rule.dayOfMonth ?? anchor.getUTCDate();
  let step = 0;
  while (step < 400) {
    const yearBase = addYears(anchor, step * interval);
    const candidate = withClampedDay(anchor, yearBase.getUTCFullYear(), targetMonth, targetDay);
    if (candidate > after) return candidate;
    step += 1;
  }

  throw new Error("无法计算下一次周期任务");
}

export function createNextRecurringTask(task: Task, now = new Date()): Task {
  if (!task.recurrence) throw new Error("任务没有重复规则");
  const currentAnchor = task.allDay ? task.date : task.startAt;
  if (!currentAnchor) throw new Error("周期任务缺少日期");
  const next = nextOccurrence(task.recurrence, now);
  const nextIso = next.toISOString();
  const duration = task.startAt && task.endAt
    ? new Date(task.endAt).getTime() - new Date(task.startAt).getTime()
    : 0;
  const createdAt = now.toISOString();
  return {
    ...task,
    id: crypto.randomUUID(),
    status: "active",
    completedAt: null,
    version: 1,
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
    date: task.allDay ? nextIso.slice(0, 10) : null,
    startAt: task.allDay ? null : nextIso,
    endAt: !task.allDay && duration > 0 ? new Date(next.getTime() + duration).toISOString() : null,
    seriesId: task.seriesId ?? task.id
  };
}
