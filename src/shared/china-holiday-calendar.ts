export type ChinaCalendarDayType = "rest" | "work";

export interface ChinaCalendarDayInfo {
  type: ChinaCalendarDayType;
  label: "休" | "班";
  holidayName: string;
  /** Only the first day of the official break shows its name in the calendar. */
  holidayStartName?: string;
}

interface ChinaHolidaySchedule {
  name: string;
  restDates: readonly string[];
  workDates?: readonly string[];
}

// 国务院办公厅公布的节假日安排。只标记法定放假日和因调休上班的周末，
// 普通周六、周日不进入这份数据表。
const OFFICIAL_HOLIDAY_SCHEDULES: readonly ChinaHolidaySchedule[] = [
  {
    name: "2025年元旦",
    restDates: ["2025-01-01"]
  },
  {
    name: "2025年春节",
    restDates: [
      "2025-01-28", "2025-01-29", "2025-01-30", "2025-01-31",
      "2025-02-01", "2025-02-02", "2025-02-03", "2025-02-04"
    ],
    workDates: ["2025-01-26", "2025-02-08"]
  },
  {
    name: "2025年清明节",
    restDates: ["2025-04-04", "2025-04-05", "2025-04-06"]
  },
  {
    name: "2025年劳动节",
    restDates: ["2025-05-01", "2025-05-02", "2025-05-03", "2025-05-04", "2025-05-05"],
    workDates: ["2025-04-27"]
  },
  {
    name: "2025年端午节",
    restDates: ["2025-05-31", "2025-06-01", "2025-06-02"]
  },
  {
    name: "2025年国庆节、中秋节",
    restDates: [
      "2025-10-01", "2025-10-02", "2025-10-03", "2025-10-04",
      "2025-10-05", "2025-10-06", "2025-10-07", "2025-10-08"
    ],
    workDates: ["2025-09-28", "2025-10-11"]
  },
  {
    name: "2026年元旦",
    restDates: ["2026-01-01", "2026-01-02", "2026-01-03"],
    workDates: ["2026-01-04"]
  },
  {
    name: "2026年春节",
    restDates: [
      "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19",
      "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23"
    ],
    workDates: ["2026-02-14", "2026-02-28"]
  },
  {
    name: "2026年清明节",
    restDates: ["2026-04-04", "2026-04-05", "2026-04-06"]
  },
  {
    name: "2026年劳动节",
    restDates: ["2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05"],
    workDates: ["2026-05-09"]
  },
  {
    name: "2026年端午节",
    restDates: ["2026-06-19", "2026-06-20", "2026-06-21"]
  },
  {
    name: "2026年中秋节",
    restDates: ["2026-09-25", "2026-09-26", "2026-09-27"],
    workDates: ["2026-09-20"]
  },
  {
    name: "2026年国庆节",
    restDates: [
      "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04",
      "2026-10-05", "2026-10-06", "2026-10-07"
    ],
    workDates: ["2026-10-10"]
  }
];

export const CHINA_HOLIDAY_CALENDAR_YEARS = Object.freeze(
  [...new Set(OFFICIAL_HOLIDAY_SCHEDULES.map((schedule) => Number(schedule.restDates[0].slice(0, 4))))].sort((a, b) => a - b)
);

export const LATEST_CHINA_HOLIDAY_CALENDAR_YEAR = CHINA_HOLIDAY_CALENDAR_YEARS.at(-1)!;

const CHINA_CALENDAR_DAY_INFO = new Map<string, ChinaCalendarDayInfo>();

for (const schedule of OFFICIAL_HOLIDAY_SCHEDULES) {
  for (const date of schedule.restDates) {
    CHINA_CALENDAR_DAY_INFO.set(date, {
      type: "rest",
      label: "休",
      holidayName: schedule.name,
      ...(date === schedule.restDates[0] ? { holidayStartName: schedule.name.replace(/^\d{4}年/, "") } : {})
    });
  }
  for (const date of schedule.workDates ?? []) {
    CHINA_CALENDAR_DAY_INFO.set(date, { type: "work", label: "班", holidayName: schedule.name });
  }
}

export function getChinaCalendarDayInfo(dateKey: string): ChinaCalendarDayInfo | null {
  return CHINA_CALENDAR_DAY_INFO.get(dateKey) ?? null;
}

export function describeChinaCalendarDay(info: ChinaCalendarDayInfo): string {
  return info.type === "rest" ? `${info.holidayName}休息` : `${info.holidayName}调休上班`;
}

/**
 * 国务院通常在年末公布下一年度安排。当前年度缺失时立即提醒；
 * 当前年度已覆盖时，从 11 月起提醒维护下一年度。
 */
export function chinaHolidayCalendarUpdateYear(now = new Date()): number | null {
  const currentYear = now.getFullYear();
  if (!CHINA_HOLIDAY_CALENDAR_YEARS.includes(currentYear)) return currentYear;
  const nextYear = currentYear + 1;
  if (now.getMonth() >= 10 && !CHINA_HOLIDAY_CALENDAR_YEARS.includes(nextYear)) return nextYear;
  return null;
}
