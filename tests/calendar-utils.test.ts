import { describe, expect, it } from "vitest";
import { calendarWheelCarryPixels, monthCalendarDays } from "../src/client/calendar-utils";

describe("month calendar range", () => {
  it("starts with the week containing the first day and ends with the week containing month end", () => {
    const days = monthCalendarDays(new Date(2026, 8, 8));

    expect(days).toHaveLength(35);
    expect(days[0]).toEqual(new Date(2026, 7, 30));
    expect(days.at(-1)).toEqual(new Date(2026, 9, 3));
  });

  it("uses a sixth row only when the month needs it", () => {
    expect(monthCalendarDays(new Date(2026, 7, 1))).toHaveLength(42);
  });

  it("keeps edge continuation within one calendar row", () => {
    expect(calendarWheelCarryPixels(64, 150)).toBe(64);
    expect(calendarWheelCarryPixels(-420, 150)).toBe(150);
  });
});
