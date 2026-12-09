// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarSchedulePicker } from "../src/client/App";
import { makeTask } from "../src/client/board-task-utils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
afterEach(() => { if (root) act(() => root.unmount()); document.body.replaceChildren(); });

it.each([null, { offsetMinutes: 5 }, { offsetMinutes: 0 }])("设置具体时间才添加默认提醒，保留已有 %j", (reminder) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onApply = vi.fn();
  act(() => root.render(<CalendarSchedulePicker task={{ ...makeTask("测试"), reminder }} onApply={onApply} onClear={() => {}} onClose={() => {}} />));
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="提醒"]')!;
  if (!reminder) expect(trigger.textContent).toContain("不提醒");
  act(() => container.querySelector<HTMLInputElement>('.schedule-all-day input')!.click());
  act(() => container.querySelector<HTMLButtonElement>('.schedule-picker-actions .primary')!.click());
  expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ allDay: false, reminder: reminder ?? { offsetMinutes: 10 } }));
  act(() => container.querySelector<HTMLInputElement>('.schedule-all-day input')!.click());
  act(() => container.querySelector<HTMLButtonElement>('.schedule-picker-actions .primary')!.click());
  expect(onApply).toHaveBeenLastCalledWith(expect.objectContaining({ allDay: true, reminder }));
});

it("设定时间后可以明确关闭提醒，确认不会重新打开", () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const onApply = vi.fn();
  act(() => root.render(<CalendarSchedulePicker task={makeTask("测试")} onApply={onApply} onClear={() => {}} onClose={() => {}} />));
  act(() => container.querySelector<HTMLInputElement>('.schedule-all-day input')!.click());
  act(() => document.querySelector<HTMLButtonElement>('button[aria-label="提醒"]')!.click());
  act(() => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(el => el.textContent === "不提醒")!.click());
  act(() => container.querySelector<HTMLButtonElement>('.schedule-picker-actions .primary')!.click());
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ allDay: false, reminder: null }));
});

it.each([null, { offsetMinutes: 5 }, { offsetMinutes: 10 }])("保留已有提醒设置 %j，允许改为提前五分钟", (reminder) => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const task = { ...makeTask("隔离测试"), allDay: false, startAt: "2026-09-27T09:00:00+08:00", endAt: "2026-09-27T10:00:00+08:00", reminder };
  const onApply = vi.fn();
  act(() => root.render(<CalendarSchedulePicker task={task} onApply={onApply} onClear={() => {}} onClose={() => {}} />));
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="提醒"]')!;
  expect(trigger.textContent).toContain(reminder ? `提前 ${reminder.offsetMinutes} 分钟` : "不提醒");
  expect(onApply).not.toHaveBeenCalled();
  act(() => trigger.click());
  const fiveMinutes = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(el => el.textContent === "提前 5 分钟")!;
  expect(fiveMinutes).toBeTruthy();
  act(() => fiveMinutes.click());
  expect(trigger.textContent).toContain("提前 5 分钟");
  act(() => container.querySelector<HTMLButtonElement>('.schedule-picker-actions .primary')!.click());
  expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ allDay: false, reminder: { offsetMinutes: 5 } }));
  expect(new Date(onApply.mock.calls[0][0].startAt).getTime()).toBe(new Date(task.startAt).getTime());
});
