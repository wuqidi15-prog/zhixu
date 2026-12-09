import {
  addDays,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isBefore,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfWeek
} from "date-fns";
import type { Task } from "../shared/types";

export function localDateTime(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function toIso(value: string): string | null {
  return value ? new Date(value).toISOString() : null;
}

export function todayKey(): string {
  return format(new Date(), "yyyy-MM-dd");
}

export function calendarScheduleLabel(date: Date, allDay: boolean): string {
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
  const today = startOfDay(new Date());
  const targetDay = startOfDay(date);
  const dayOffset = Math.round((targetDay.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  const thisWeekStart = addDays(today, -today.getDay());
  const targetWeekStart = addDays(targetDay, -date.getDay());
  const weekOffset = Math.round((targetWeekStart.getTime() - thisWeekStart.getTime()) / (7 * 24 * 60 * 60 * 1000));
  const relativeWeekday = dayOffset === -1
    ? "昨天"
    : dayOffset === 0
      ? "今天"
      : dayOffset === 1
        ? "明天"
        : weekOffset === 1
          ? `下${weekday}`
          : weekOffset === -1
            ? `上${weekday}`
            : weekday;
  return allDay ? `${format(date, "M月d日")}，${relativeWeekday}` : `${format(date, "M月d日")}，${relativeWeekday}，${format(date, "H:mm")}`;
}

export function addMinutesToClock(value: string, minutes: number): string {
  const [hours, mins] = value.split(":").map(Number);
  const total = (hours * 60 + mins + minutes + 24 * 60) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function roundedCurrentTime(): Date {
  const rounded = new Date();
  rounded.setSeconds(0, 0);
  rounded.setMinutes(Math.round(rounded.getMinutes() / 30) * 30);
  return rounded;
}

export function taskDay(task: Task): Date | null {
  if (task.allDay && task.date) return parseISO(task.date);
  if (task.startAt) return new Date(task.startAt);
  return null;
}

export function compareCalendarTasks(left: Task, right: Task): number {
  const leftHasTime = !left.allDay && Boolean(left.startAt);
  const rightHasTime = !right.allDay && Boolean(right.startAt);
  if (leftHasTime !== rightHasTime) return leftHasTime ? -1 : 1;
  if (leftHasTime && rightHasTime) {
    const timeOrder = (left.startAt ?? "").localeCompare(right.startAt ?? "");
    if (timeOrder !== 0) return timeOrder;
  }
  const leftOrder = left.calendarSortOrder ?? left.sortOrder;
  const rightOrder = right.calendarSortOrder ?? right.sortOrder;
  if (leftOrder !== rightOrder) return leftOrder - rightOrder;
  return left.title.localeCompare(right.title, "zh-CN");
}

export function calendarTasksForDisplay(tasks: Task[]): Task[] {
  return tasks.filter((task) => !task.deletedAt);
}

export function reorderCalendarTasks(tasks: Task[], sourceId: string, targetId: string, after: boolean): Task[] {
  const source = tasks.find(task => task.id === sourceId && !task.deletedAt);
  const target = tasks.find(task => task.id === targetId && !task.deletedAt);
  if (!source || !target || sourceId === targetId) return [];
  const bucket = (task: Task) => {
    const date = taskDay(task);
    return date ? `${format(date, "yyyy-MM-dd")}:${task.allDay ? "all-day" : task.startAt}` : null;
  };
  const key = bucket(source);
  if (!key || key !== bucket(target)) return [];
  const ordered = tasks.filter(task => !task.deletedAt && bucket(task) === key).sort(compareCalendarTasks);
  const next = ordered.filter(task => task.id !== sourceId);
  next.splice(next.findIndex(task => task.id === targetId) + Number(after), 0, source);
  if (ordered.every((task, index) => next[index].id === task.id)) return [];
  return next.map((task, index) => ({ ...task, calendarSortOrder: index * 1000 }));
}

export function monthCalendarDays(month: Date): Date[] {
  const monthStart = startOfMonth(month);
  const gridStart = startOfWeek(monthStart, { weekStartsOn: 0 });
  const gridEnd = endOfWeek(endOfMonth(monthStart), { weekStartsOn: 0 });
  return eachDayOfInterval({ start: gridStart, end: gridEnd });
}

export function calendarWheelCarryPixels(deltaY: number, weekRowHeight: number): number {
  return Math.min(Math.abs(deltaY), weekRowHeight);
}

type AppBadgeTarget = {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

export async function updateAppBadge(count: number, target?: AppBadgeTarget): Promise<void> {
  const badgeTarget = target ?? (typeof navigator === "undefined" ? undefined : navigator as AppBadgeTarget);
  if (!badgeTarget) return;
  try {
    if (count > 0 && badgeTarget.setAppBadge) await badgeTarget.setAppBadge(count);
    else if (count <= 0 && badgeTarget.clearAppBadge) await badgeTarget.clearAppBadge();
    else if (count <= 0 && badgeTarget.setAppBadge) await badgeTarget.setAppBadge(0);
  } catch {
    // Badging is optional and must never block the task app.
  }
}

export function mobileMonthSwipeOffset(deltaX: number, deltaY: number, threshold = 44): -1 | 0 | 1 {
  if (Math.abs(deltaX) < threshold || Math.abs(deltaX) <= Math.abs(deltaY) * 1.2) return 0;
  return deltaX < 0 ? 1 : -1;
}

export function mobilePullToSyncDistance(deltaX: number, deltaY: number, scrollTop: number, maxDistance = 72): number {
  if (scrollTop > 6 || deltaY <= 0 || deltaY <= Math.abs(deltaX) * 1.15) return 0;
  return Math.min(maxDistance, Math.round(deltaY * .72));
}

export function showMobileCalendarMarkers(day: Date, today: Date, taskCount: number): boolean {
  return taskCount > 0 && !isBefore(startOfDay(day), startOfDay(today));
}
