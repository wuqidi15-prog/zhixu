import { describe, expect, it } from "vitest";
import { chinaHolidayCalendarUpdateYear, describeChinaCalendarDay, getChinaCalendarDayInfo } from "../src/shared/china-holiday-calendar";

describe("China holiday calendar", () => {
  it("marks official holiday rest dates", () => {
    expect(getChinaCalendarDayInfo("2026-10-01")).toEqual({
      type: "rest",
      label: "休",
      holidayName: "2026年国庆节",
      holidayStartName: "国庆节"
    });
  });

  it("shows the holiday name only on the first day of its official break", () => {
    expect(getChinaCalendarDayInfo("2026-09-25")?.holidayStartName).toBe("中秋节");
    for (const date of ["2026-09-26", "2026-09-27", "2026-10-02", "2026-10-07"]) {
      expect(getChinaCalendarDayInfo(date)?.label).toBe("休");
      expect(getChinaCalendarDayInfo(date)?.holidayStartName).toBeUndefined();
    }
    expect(getChinaCalendarDayInfo("2026-06-19")?.holidayStartName).toBe("端午节");
  });

  it("uses the break's first day even when the festival itself is later", () => {
    expect(getChinaCalendarDayInfo("2026-02-15")?.holidayStartName).toBe("春节");
    expect(getChinaCalendarDayInfo("2026-02-17")?.holidayStartName).toBeUndefined();
  });

  it("preserves both names for a combined holiday break", () => {
    expect(getChinaCalendarDayInfo("2025-10-01")?.holidayStartName).toBe("国庆节、中秋节");
    expect(getChinaCalendarDayInfo("2025-10-06")?.holidayStartName).toBeUndefined();
  });

  it("marks adjusted weekend workdays", () => {
    const info = getChinaCalendarDayInfo("2026-10-10");
    expect(info).toEqual({ type: "work", label: "班", holidayName: "2026年国庆节" });
    expect(info && describeChinaCalendarDay(info)).toBe("2026年国庆节调休上班");
  });

  it("does not mark a normal weekend", () => {
    expect(getChinaCalendarDayInfo("2026-08-08")).toBeNull();
  });

  it("keeps the previous official year available", () => {
    expect(getChinaCalendarDayInfo("2025-02-08")?.label).toBe("班");
    expect(getChinaCalendarDayInfo("2025-06-01")?.label).toBe("休");
  });

  it("starts reminding about the next year in November", () => {
    expect(chinaHolidayCalendarUpdateYear(new Date(2026, 9, 31))).toBeNull();
    expect(chinaHolidayCalendarUpdateYear(new Date(2026, 10, 1))).toBe(2027);
    expect(chinaHolidayCalendarUpdateYear(new Date(2027, 0, 1))).toBe(2027);
  });
});
