/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListBoard } from "../src/client/App";
import { boardEdgeScrollVelocity } from "../src/client/use-board-drag";
import type { Task, TaskGroup, TaskList } from "../src/shared/types";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const now = "2026-09-22T02:00:00.000Z";
const list: TaskList = {
  id: "contacts", name: "人脉", color: "#4772fa", sortOrder: 1000, archived: false,
  createdAt: now, updatedAt: now, deletedAt: null, version: 1
};
const group: TaskGroup = {
  id: "contacts-group", listId: list.id, name: "同事", sortOrder: 1000,
  createdAt: now, updatedAt: now, deletedAt: null, version: 1
};

function task(id: string, sortOrder: number, parentId: string | null = null): Task {
  return {
    id, title: id, note: "备注", listId: list.id, parentId, tagIds: [], status: "active",
    priority: 0, pinned: false, allDay: true, date: null, startAt: null, endAt: null,
    timezone: "Asia/Shanghai", completedAt: null, groupId: group.id, sortOrder,
    recurrence: null, reminder: null, seriesId: null, createdAt: now, updatedAt: now,
    version: 1, deletedAt: null
  };
}

type PointerOptions = {
  x?: number;
  y?: number;
  pointerId?: number;
  pointerType?: "touch" | "mouse";
  isPrimary?: boolean;
};

function pointer(target: EventTarget, type: string, options: PointerOptions = {}): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const values = {
    button: 0,
    buttons: type === "pointerup" || type === "pointercancel" ? 0 : 1,
    clientX: options.x ?? 40,
    clientY: options.y ?? 300,
    pointerId: options.pointerId ?? 1,
    pointerType: options.pointerType ?? "touch",
    isPrimary: options.isPrimary ?? true
  };
  for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value });
  act(() => target.dispatchEvent(event));
  return event;
}

function rect(element: Element, top: number, height: number, left = 0, width = 320) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: left, y: top, top, bottom: top + height, left, right: left + width,
    width, height, toJSON: () => ({})
  });
}

function frame() {
  act(() => vi.advanceTimersByTime(20));
}

function touchMove(target: EventTarget = window, cancelable = true): Event {
  const event = new Event("touchmove", { bubbles: true, cancelable });
  act(() => target.dispatchEvent(event));
  return event;
}

const roots: Root[] = [];
const originalElementFromPoint = Object.getOwnPropertyDescriptor(document, "elementFromPoint");

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalElementFromPoint) Object.defineProperty(document, "elementFromPoint", originalElementFromPoint);
  else Reflect.deleteProperty(document, "elementFromPoint");
  vi.useRealTimers();
  document.body.replaceChildren();
});

function board(tasks = [task("first", 1000), task("second", 2000)], expandedParentId: string | null = null) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const callbacks = {
    onSelect: vi.fn(), onTaskContextMenu: vi.fn(), onRenameGroup: vi.fn(),
    onRenameUngrouped: vi.fn(), onDeleteGroup: vi.fn(), onAddTask: vi.fn(),
    onMoveTask: vi.fn(), onNestTask: vi.fn(), onReorderTask: vi.fn(),
    onReorderSubtask: vi.fn(), onComplete: vi.fn()
  };
  act(() => root.render(<ListBoard
    list={list} groups={[group]} tasks={tasks} tags={[]} expandedParentId={expandedParentId}
    {...callbacks}
  />));

  const column = container.querySelector<HTMLElement>(".board-column")!;
  rect(container.querySelector(".board-surface")!, 0, 560);
  rect(container.querySelector(".board-columns")!, 0, 560);
  rect(column, 0, 560);
  const cards = Array.from(container.querySelectorAll<HTMLElement>("[data-board-task-id]"));
  cards.forEach((card, index) => rect(card, 100 + index * 160, 120));
  let hit: Element | null = cards[0] ?? column;
  const elementFromPoint = vi.fn(() => hit);
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: elementFromPoint });

  return {
    container, column, ...callbacks,
    card: (id: string) => container.querySelector<HTMLElement>(`[data-board-task-id="${id}"]`)!,
    row: (id: string) => container.querySelector<HTMLElement>(`[data-board-subtask-id="${id}"]`)!,
    hit: (element: Element | null) => { hit = element; }
  };
}

function dragHandle(card: HTMLElement): HTMLElement {
  const handle = card.querySelector<HTMLElement>(".board-drag-handle");
  expect(handle, "a dedicated touch drag handle must be present").not.toBeNull();
  return handle!;
}

function noDrop(ui: ReturnType<typeof board>) {
  expect(ui.onReorderTask).not.toHaveBeenCalled();
  expect(ui.onReorderSubtask).not.toHaveBeenCalled();
  expect(ui.onNestTask).not.toHaveBeenCalled();
  expect(ui.onMoveTask).not.toHaveBeenCalled();
}

function scrollableBoard(ui: ReturnType<typeof board>) {
  const surface = ui.container.querySelector<HTMLElement>(".board-surface")!;
  for (const [name, value] of Object.entries({
    clientWidth: 320, clientHeight: 560, scrollWidth: 960, scrollHeight: 1600
  })) Object.defineProperty(surface, name, { configurable: true, value });
  surface.scrollTop = 200;
  surface.scrollLeft = 200;
  ui.hit(ui.column);
  return surface;
}

describe("看板拖动边缘自动滚动", () => {
  it("中心不滚，靠近边缘按方向逐渐加速且限速", () => {
    expect(boardEdgeScrollVelocity(160, 0, 320)).toBe(0);
    expect(boardEdgeScrollVelocity(48, 0, 320)).toBe(0);
    expect(boardEdgeScrollVelocity(272, 0, 320)).toBe(0);
    expect(boardEdgeScrollVelocity(0, 0, 320)).toBe(-420);
    expect(boardEdgeScrollVelocity(320, 0, 320)).toBe(420);
    expect(boardEdgeScrollVelocity(10, 0, 320)).toBeLessThan(boardEdgeScrollVelocity(30, 0, 320));
    expect(boardEdgeScrollVelocity(310, 0, 320)).toBeGreaterThan(boardEdgeScrollVelocity(290, 0, 320));
    for (let position = 0; position <= 320; position++) {
      expect(Math.abs(boardEdgeScrollVelocity(position, 0, 320))).toBeLessThanOrEqual(420);
    }
  });

  it("区间外和无效尺寸不滚，窄容器中心仍不滚", () => {
    expect(boardEdgeScrollVelocity(-1, 0, 320)).toBe(0);
    expect(boardEdgeScrollVelocity(321, 0, 320)).toBe(0);
    expect(boardEdgeScrollVelocity(0, 0, 0)).toBe(0);
    expect(boardEdgeScrollVelocity(20, 40, 0)).toBe(0);
    expect(boardEdgeScrollVelocity(20, 0, 40)).toBe(0);
    expect(boardEdgeScrollVelocity(0, 0, 40)).toBe(-420);
    expect(boardEdgeScrollVelocity(40, 0, 40)).toBe(420);
  });

  it.each([
    ["右下", 310, 550, 1],
    ["左上", 10, 10, -1]
  ] as const)("手指静止在%s边缘也会持续逐帧滚动", (_edge, x, y, direction) => {
    const ui = board();
    const surface = scrollableBoard(ui);
    pointer(dragHandle(ui.card("second")), "pointerdown");
    pointer(window, "pointermove", { x, y });
    frame();
    const firstLeft = surface.scrollLeft;
    const firstTop = surface.scrollTop;
    expect((firstLeft - 200) * direction).toBeGreaterThan(0);
    expect((firstTop - 200) * direction).toBeGreaterThan(0);
    // No additional pointermove: holding the edge should continue scrolling.
    act(() => vi.advanceTimersByTime(80));
    expect((surface.scrollLeft - firstLeft) * direction).toBeGreaterThan(0);
    expect((surface.scrollTop - firstTop) * direction).toBeGreaterThan(0);
    expect(Math.abs(surface.scrollLeft - 200)).toBeLessThanOrEqual(420 * 0.12);
    expect(Math.abs(surface.scrollTop - 200)).toBeLessThanOrEqual(420 * 0.12);
  });

  it.each(["pointercancel", "pointerup"] as const)("%s 后停止自动滚动", (end) => {
    const ui = board();
    const surface = scrollableBoard(ui);
    pointer(dragHandle(ui.card("second")), "pointerdown");
    pointer(window, "pointermove", { x: 310, y: 550 });
    frame();
    expect(surface.scrollTop).toBeGreaterThan(200);
    pointer(window, end, { x: 310, y: 550 });
    const stopped = [surface.scrollLeft, surface.scrollTop];
    act(() => vi.advanceTimersByTime(160));
    expect([surface.scrollLeft, surface.scrollTop]).toEqual(stopped);
    if (end === "pointercancel") noDrop(ui);
  });

  it.each([
    ["右侧", 330, 550], ["左侧", -10, 550],
    ["上方", 310, -10], ["下方", 310, 570]
  ] as const)("指针离开看板%s时暂停两个方向的自动滚动", (_edge, x, y) => {
    const ui = board();
    const surface = scrollableBoard(ui);
    pointer(dragHandle(ui.card("second")), "pointerdown");
    pointer(window, "pointermove", { x: 310, y: 550 });
    frame();
    expect(surface.scrollTop).toBeGreaterThan(200);
    ui.hit(document.body);
    pointer(window, "pointermove", { x, y });
    const stopped = [surface.scrollLeft, surface.scrollTop];
    act(() => vi.advanceTimersByTime(100));
    expect([surface.scrollLeft, surface.scrollTop]).toEqual(stopped);
    pointer(window, "pointerup", { x, y });
    noDrop(ui);
  });

  it("手柄轻点未达到拖动阈值时，不启动自动滚动", () => {
    const ui = board();
    const surface = scrollableBoard(ui);
    pointer(dragHandle(ui.card("second")), "pointerdown", { x: 310, y: 550 });
    pointer(window, "pointermove", { x: 311, y: 551 });
    act(() => vi.advanceTimersByTime(100));
    expect([surface.scrollLeft, surface.scrollTop]).toEqual([200, 200]);
    pointer(window, "pointerup", { x: 311, y: 551 });
    noDrop(ui);
  });
});

describe("看板拖动与原生触摸滚动隔离", () => {
  it("正文普通滑动的 touchmove 不会被阻止", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(source, "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    expect(touchMove(source).defaultPrevented).toBe(false);
    pointer(window, "pointerup", { y: 110 });
    noDrop(ui);
  });

  it("手柄尚未达到拖动阈值时不阻止 touchmove", () => {
    const ui = board();
    const handle = dragHandle(ui.card("second"));
    pointer(handle, "pointerdown");
    pointer(window, "pointermove", { x: 41, y: 301 });
    expect(touchMove(handle).defaultPrevented).toBe(false);
    pointer(window, "pointerup", { x: 41, y: 301 });
    noDrop(ui);
  });

  it("手柄已启动触摸拖动时立即阻止可取消的原生 touchmove", () => {
    const ui = board();
    const handle = dragHandle(ui.card("second"));
    pointer(handle, "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    // Before the next animation frame: a quick fling must already be blocked.
    expect(touchMove(handle).defaultPrevented).toBe(true);
    frame();
    expect(touchMove(handle).defaultPrevented).toBe(true);
  });

  it.each([
    ["touch", "pointerup"],
    ["touch", "pointercancel"],
    ["mouse", "pointerup"]
  ] as const)("%s 的 %s 结束后不再阻止 touchmove", (pointerType, end) => {
    const ui = board();
    const source = ui.card("second");
    pointer(dragHandle(source), "pointerdown", { pointerType });
    pointer(window, "pointermove", { y: 110, pointerType });
    expect(touchMove(source).defaultPrevented).toBe(pointerType === "touch");
    pointer(window, end, { y: 110, pointerType });
    expect(touchMove(source).defaultPrevented).toBe(false);
    frame();
    expect(touchMove(source).defaultPrevented).toBe(false);
    if (end === "pointercancel") noDrop(ui);
  });

  it("鼠标拖动过程中不会阻止独立的 touchmove", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(source, "pointerdown", { pointerType: "mouse" });
    pointer(window, "pointermove", { y: 110, pointerType: "mouse" });
    frame();
    expect(source.classList.contains("is-dragging")).toBe(true);
    expect(touchMove(source).defaultPrevented).toBe(false);
  });

  it("不可取消的 touchmove 不调用 preventDefault，也不会抛出错误", () => {
    const ui = board();
    const handle = dragHandle(ui.card("second"));
    pointer(handle, "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    const event = new Event("touchmove", { bubbles: true, cancelable: false });
    const preventDefault = vi.spyOn(event, "preventDefault");
    expect(() => act(() => handle.dispatchEvent(event))).not.toThrow();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("看板手机触摸拖动", () => {
  it("普通卡片滑动不启动拖动，也不阻止浏览器滚动", () => {
    const ui = board();
    const source = ui.card("second");
    const down = pointer(source, "pointerdown");
    const move = pointer(window, "pointermove", { y: 110 });
    frame();
    pointer(window, "pointerup", { y: 110 });
    expect(down.defaultPrevented).toBe(false);
    expect(move.defaultPrevented).toBe(false);
    expect(source.classList.contains("is-dragging")).toBe(false);
    expect(ui.container.querySelector(".is-reorder-target")).toBeNull();
    noDrop(ui);
  });

  it("使用专用手柄可拖动到另一张卡片前面", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(dragHandle(source), "pointerdown");
    const move = pointer(window, "pointermove", { y: 110 });
    frame();
    expect(move.defaultPrevented).toBe(true);
    expect(source.classList.contains("is-dragging")).toBe(true);
    expect(ui.card("first").classList.contains("is-reorder-before")).toBe(true);
    pointer(window, "pointerup", { y: 110 });
    expect(ui.onReorderTask).toHaveBeenCalledExactlyOnceWith("second", "first", "before");
    expect(ui.onNestTask).not.toHaveBeenCalled();
  });

  it("轻点手柄不移动任务或打开任务详情", () => {
    const ui = board();
    const handle = dragHandle(ui.card("second"));
    pointer(handle, "pointerdown");
    pointer(handle, "pointerup");
    act(() => handle.click());
    noDrop(ui);
    expect(ui.onSelect).not.toHaveBeenCalled();
  });

  it.each(["touch", "mouse"] as const)("%s 在完成按钮上滑动不启动拖动", (pointerType) => {
    const ui = board();
    const source = ui.card("second");
    const complete = source.querySelector<HTMLButtonElement>(".board-complete-box")!;
    pointer(complete, "pointerdown", { pointerType });
    pointer(window, "pointermove", { y: 110, pointerType });
    frame();
    pointer(window, "pointerup", { y: 110, pointerType });
    noDrop(ui);
    expect(source.classList.contains("is-dragging")).toBe(false);
  });

  it("鼠标仍可以直接拖动卡片正文", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(source, "pointerdown", { pointerType: "mouse" });
    pointer(window, "pointermove", { y: 110, pointerType: "mouse" });
    frame();
    pointer(window, "pointerup", { y: 110, pointerType: "mouse" });
    expect(ui.onReorderTask).toHaveBeenCalledExactlyOnceWith("second", "first", "before");
  });

  it.each(["outside", "no-hit"] as const)("移到有效目标后，在 %s 松手不会提交旧落点", (outside) => {
    const ui = board();
    pointer(dragHandle(ui.card("second")), "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    frame();
    expect(ui.card("first").classList.contains("is-reorder-before")).toBe(true);
    ui.hit(outside === "outside" ? document.body : null);
    // A captured pointerup can still target the source; elementFromPoint is authoritative.
    pointer(ui.card("second"), "pointerup", { x: 700, y: 700 });
    noDrop(ui);
    expect(ui.container.querySelector(".is-dragging")).toBeNull();
    expect(ui.container.querySelector(".is-reorder-target")).toBeNull();
  });

  it("拖动结束后的下一次独立点击可以直接打开任务", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(dragHandle(source), "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    frame();
    pointer(window, "pointerup", { y: 110 });
    // Touch dragging can suppress its generated click entirely, so no click is sent here.
    ui.hit(ui.card("first"));
    pointer(ui.card("first"), "pointerdown", { pointerId: 2, y: 150 });
    pointer(ui.card("first"), "pointerup", { pointerId: 2, y: 150 });
    act(() => ui.card("first").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    expect(ui.onSelect).toHaveBeenCalledExactlyOnceWith("first");
  });

  it("鼠标拖动 Escape 取消后抑制派生点击，但不吞掉下一次独立点击", () => {
    const ui = board();
    const source = ui.card("second");
    pointer(source, "pointerdown", { pointerType: "mouse" });
    pointer(window, "pointermove", { y: 110, pointerType: "mouse" });
    frame();
    expect(source.classList.contains("is-dragging")).toBe(true);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    pointer(source, "pointerup", { y: 110, pointerType: "mouse" });
    const derivedClick = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    act(() => source.dispatchEvent(derivedClick));
    expect(derivedClick.defaultPrevented).toBe(true);
    expect(ui.onSelect).not.toHaveBeenCalled();
    noDrop(ui);

    ui.hit(ui.card("first"));
    pointer(ui.card("first"), "pointerdown", { pointerId: 2, y: 150, pointerType: "mouse" });
    pointer(ui.card("first"), "pointerup", { pointerId: 2, y: 150, pointerType: "mouse" });
    act(() => ui.card("first").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
    expect(ui.onSelect).toHaveBeenCalledExactlyOnceWith("first");
  });

  it.each(["pointercancel", "Escape", "second-touch"] as const)("%s 安全取消正在进行的拖动", (cancel) => {
    const ui = board();
    pointer(dragHandle(ui.card("second")), "pointerdown");
    pointer(window, "pointermove", { y: 110 });
    frame();
    expect(ui.card("second").classList.contains("is-dragging")).toBe(true);
    if (cancel === "Escape") {
      act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    } else if (cancel === "second-touch") {
      pointer(document.body, "pointerdown", { pointerId: 2, isPrimary: false, x: 700 });
    } else {
      pointer(window, "pointercancel");
    }
    pointer(window, "pointerup", { y: 110 });
    frame();
    noDrop(ui);
    expect(ui.container.querySelector(".is-dragging")).toBeNull();
    expect(ui.container.querySelector(".is-reorder-target")).toBeNull();
  });

  it("子任务普通触摸不拖动，使用手柄可维持同级排序", () => {
    const parent = task("parent", 1000);
    const first = task("child-first", 1000, parent.id);
    const second = task("child-second", 2000, parent.id);
    const ui = board([parent, first, second], parent.id);
    const target = ui.row(first.id);
    const source = ui.row(second.id);
    rect(ui.card(parent.id), 100, 350);
    rect(target, 250, 60);
    rect(source, 330, 60);
    ui.hit(target);
    pointer(source, "pointerdown", { y: 350 });
    pointer(window, "pointermove", { y: 255 });
    frame();
    pointer(window, "pointerup", { y: 255 });
    noDrop(ui);

    pointer(dragHandle(source), "pointerdown", { y: 350, pointerId: 2 });
    pointer(window, "pointermove", { y: 255, pointerId: 2 });
    frame();
    expect(target.classList.contains("is-reorder-before")).toBe(true);
    pointer(window, "pointerup", { y: 255, pointerId: 2 });
    expect(ui.onReorderSubtask).toHaveBeenCalledExactlyOnceWith(second.id, first.id, "before");
    expect(ui.onReorderTask).not.toHaveBeenCalled();
    expect(ui.onNestTask).not.toHaveBeenCalled();
  });

  it("子任务在另一同级项外松手不会执行之前的排序", () => {
    const parent = task("parent", 1000);
    const first = task("child-first", 1000, parent.id);
    const second = task("child-second", 2000, parent.id);
    const ui = board([parent, first, second], parent.id);
    const target = ui.row(first.id);
    const source = ui.row(second.id);
    rect(ui.card(parent.id), 100, 350);
    rect(target, 250, 60);
    rect(source, 330, 60);
    ui.hit(target);
    pointer(dragHandle(source), "pointerdown", { y: 350 });
    pointer(window, "pointermove", { y: 255 });
    frame();
    ui.hit(document.body);
    pointer(window, "pointerup", { x: 700, y: 700 });
    noDrop(ui);
  });
});
