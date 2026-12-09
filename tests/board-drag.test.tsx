/** @vitest-environment jsdom */

import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CalendarSchedulePicker, inlineImageAttachmentIds, insertInlineImageAtRange, ListBoard, MobileMonthCalendar, relocateTask, richNoteHtmlHasPersistableContent, sanitizeRichNoteHtml, shouldBlankDefaultTaskTitle, shouldRestoreDefaultTaskTitle, TaskAttachments, TaskTitleInput } from "../src/client/App";
import { clipboardImageFile, isPreviewImage } from "../src/client/attachment-utils";
import { boardCardDropIntent, boardReorderTargetAtY, defaultCollapsedBoardTaskIds, makeSubtask, nestBoardTaskUpdates, reorderBoardTasks, reorderSiblingSubtasks, tasksToNamedGroup, tasksToUngroupAfterGroupDelete } from "../src/client/board-task-utils";
import { calendarTasksForDisplay, compareCalendarTasks, mobileMonthSwipeOffset, mobilePullToSyncDistance, showMobileCalendarMarkers } from "../src/client/calendar-utils";
import { displayListColor, displayTagColor } from "../src/client/display-colors";
import type { Attachment, Task, TaskList } from "../src/shared/types";
import { taskSchema } from "../src/shared/validation";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const now = "2026-08-02T12:00:00.000Z";

function task(id: string, title: string): Task {
  return {
    id,
    title,
    note: "",
    listId: "direction",
    parentId: null,
    tagIds: [],
    status: "active",
    priority: 0,
    pinned: false,
    allDay: true,
    date: null,
    startAt: null,
    endAt: null,
    timezone: "Asia/Shanghai",
    completedAt: null,
    groupId: "opportunity",
    sortOrder: 1000,
    recurrence: null,
    reminder: null,
    seriesId: null,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null
  };
}

describe("calendar task ordering", () => {
  it("puts timed tasks first and orders them from early to late", () => {
    const allDay = { ...task("all-day", "全天"), date: "2026-08-10", sortOrder: 1000 };
    const afternoon = { ...task("afternoon", "下午"), allDay: false, startAt: "2026-08-10T14:00:00+08:00", sortOrder: 3000 };
    const morning = { ...task("morning", "上午"), allDay: false, startAt: "2026-08-10T08:30:00+08:00", sortOrder: 2000 };

    expect([allDay, afternoon, morning].sort(compareCalendarTasks).map((item) => item.id)).toEqual([
      "morning",
      "afternoon",
      "all-day"
    ]);
  });
});

describe("board task ordering", () => {
  it("moves a task across lists into the selected group", () => {
    const source = { ...task("source", "示例组 文档集2期"), listId: "contacts", groupId: null, parentId: "former-parent" };

    const moved = relocateTask(source, "direction", "opportunity-2026", 9000);

    expect(moved).toMatchObject({
      id: source.id,
      listId: "direction",
      groupId: "opportunity-2026",
      parentId: null,
      sortOrder: 9000
    });
  });

  it("uses the whole column height to choose the nearest insertion slot", () => {
    const cards = [
      { taskId: "first", top: 100, bottom: 200 },
      { taskId: "second", top: 220, bottom: 320 },
      { taskId: "third", top: 340, bottom: 440 }
    ];

    expect(boardReorderTargetAtY(cards, 80)).toEqual({ taskId: "first", placement: "before" });
    expect(boardReorderTargetAtY(cards, 210)).toEqual({ taskId: "second", placement: "before" });
    expect(boardReorderTargetAtY(cards, 330)).toEqual({ taskId: "third", placement: "before" });
    expect(boardReorderTargetAtY(cards, 500)).toEqual({ taskId: "third", placement: "after" });
  });

  it("uses card edges for sorting and the card center for nesting", () => {
    expect(boardCardDropIntent(100, 300, 110)).toEqual({ kind: "reorder", placement: "before" });
    expect(boardCardDropIntent(100, 300, 200)).toEqual({ kind: "nest" });
    expect(boardCardDropIntent(100, 300, 290)).toEqual({ kind: "reorder", placement: "after" });
  });

  it("reorders top-level cards within a group", () => {
    const first = { ...task("first", "第一项"), sortOrder: 1000 };
    const second = { ...task("second", "第二项"), sortOrder: 2000 };
    const third = { ...task("third", "第三项"), sortOrder: 3000 };

    const reordered = reorderBoardTasks([first, second, third], third.id, first.id, "before");

    expect(reordered.map((item) => item.id)).toEqual([third.id, first.id, second.id]);
    expect(reordered.map((item) => item.sortOrder)).toEqual([1000, 2000, 3000]);
  });

  it("moves a top-level card into the target card's group while preserving its placement", () => {
    const source = { ...task("source", "来源"), groupId: "other", sortOrder: 1000 };
    const first = { ...task("first", "第一项"), groupId: "opportunity", sortOrder: 1000 };
    const target = { ...task("target", "目标"), groupId: "opportunity", sortOrder: 2000 };

    const reordered = reorderBoardTasks([source, first, target], source.id, target.id, "after");

    expect(reordered.map((item) => item.id)).toEqual([first.id, target.id, source.id]);
    expect(reordered.at(-1)?.groupId).toBe("opportunity");
  });
});

describe("默认新任务标题输入", () => {
  it("看板详情聚焦时清空默认标题", () => {
    expect(shouldBlankDefaultTaskTitle(false, "新任务")).toBe(true);
    expect(shouldBlankDefaultTaskTitle(false, "已有标题")).toBe(false);
    expect(shouldBlankDefaultTaskTitle(true, "新任务")).toBe(true);
    expect(shouldBlankDefaultTaskTitle(false, "无标题")).toBe(true);
    expect(shouldBlankDefaultTaskTitle(true, "无标题")).toBe(true);
    expect(shouldBlankDefaultTaskTitle(true, "  无标题  ")).toBe(true);
    expect(shouldBlankDefaultTaskTitle(true, "无标题项目的跟进")).toBe(false);
  });

  it("没有输入就失焦时恢复默认标题", () => {
    expect(shouldRestoreDefaultTaskTitle(false, true, "新任务")).toBe(true);
    expect(shouldRestoreDefaultTaskTitle(false, false, "新任务")).toBe(false);
    expect(shouldRestoreDefaultTaskTitle(false, true, "已有标题")).toBe(false);
    expect(shouldRestoreDefaultTaskTitle(false, true, "无标题")).toBe(true);
    expect(shouldRestoreDefaultTaskTitle(true, true, "无标题")).toBe(true);
    expect(shouldRestoreDefaultTaskTitle(true, false, "无标题")).toBe(false);
  });

  it.each([
    [false, "新任务"], [true, "新任务"],
    [false, "无标题"], [true, "无标题"]
  ] as const)("详情弹窗 %s 的默认标题 %s 点击清空，未输入失焦后恢复", (calendarPopover, defaultTitle) => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onSave = vi.fn();

    function Harness() {
      const [title, setTitle] = useState<string>(defaultTitle);
      const [untitled, setUntitled] = useState(false);
      return <TaskTitleInput
        calendarPopover={calendarPopover}
        isNew={false}
        title={title}
        untitled={untitled}
        onUntitledChange={setUntitled}
        onTitleChange={setTitle}
        onSave={onSave}
      />;
    }

    act(() => root.render(<Harness />));
    const input = container.querySelector<HTMLInputElement>(".detail-title")!;
    expect(input.value).toBe(defaultTitle);

    act(() => input.focus());
    expect(input.value).toBe("");

    act(() => input.blur());
    expect(input.value).toBe(defaultTitle);
    expect(onSave).not.toHaveBeenCalled();
    act(() => input.focus());
    expect(input.value).toBe("");
    act(() => root.unmount());
    container.remove();
  });
});

const list: TaskList = {
  id: "direction",
  name: "方向",
  color: "#5f5ce6",
  sortOrder: 1000,
  archived: false,
  createdAt: now,
  updatedAt: now,
  version: 1,
  deletedAt: null
};

describe("清单显示颜色", () => {
  it.each([
    ["收集箱", "#4772fa"],
    ["方向", "#8c5efa"],
    ["人脉", "#4772fa"],
    ["桃子", "#34d17b"],
    ["投资", "#ef4444"]
  ])("%s 使用约定颜色", (name, color) => {
    expect(displayListColor({ name, color: "#000000" })).toBe(color);
  });

  it("自定义清单保留原颜色", () => {
    expect(displayListColor({ name: "自定义", color: "#123456" })).toBe("#123456");
  });
});

describe("标签显示颜色", () => {
  it.each([
    ["企业", "#ffac38"],
    ["安全", "#6e75f4"],
    ["政务", "#4ca1ff"]
  ])("%s 使用截图约定颜色", (name, color) => {
    expect(displayTagColor({ name, color: "#000000" })).toBe(color);
  });

  it("自定义标签保留原颜色", () => {
    expect(displayTagColor({ name: "其他", color: "#123456" })).toBe("#123456");
  });
});

describe("任务图片附件", () => {
  it("只内联预览安全的图片类型", () => {
    expect(isPreviewImage({ contentType: "image/png" })).toBe(true);
    expect(isPreviewImage({ contentType: "IMAGE/JPEG" })).toBe(true);
    expect(isPreviewImage({ contentType: "image/heic" })).toBe(true);
    expect(isPreviewImage({ contentType: "image/svg+xml" })).toBe(false);
    expect(isPreviewImage({ contentType: "text/html" })).toBe(false);
  });

  it("从剪贴板提取图片并补全文件名", () => {
    const pasted = new File(["png"], "", { type: "image/png" });
    const file = clipboardImageFile({
      0: { kind: "file", type: "image/png", getAsFile: () => pasted },
      length: 1
    });

    expect(file?.type).toBe("image/png");
    expect(file?.name).toMatch(/^clipboard-image-\d+\.png$/);
  });

  it("点击图片使用应用内预览，不再打开新页面", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const attachment: Attachment = {
      id: "image-1",
      taskId: "task-1",
      originalName: "日程.png",
      contentType: "image/png",
      size: 128,
      sha256: "abc",
      createdAt: now,
      deletedAt: null
    };

    act(() => root.render(<TaskAttachments attachments={[attachment]} deletingId={null} onDelete={() => undefined} />));
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
    const previewButton = container.querySelector<HTMLButtonElement>('button[aria-label="预览图片 日程.png"]');
    expect(previewButton).toBeTruthy();
    act(() => previewButton!.click());
    expect(document.body.querySelector('[role="dialog"][aria-label="图片预览 日程.png"]')).toBeTruthy();
    act(() => document.body.querySelector<HTMLButtonElement>('button[aria-label="关闭图片预览"]')!.click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    act(() => root.unmount());
  });

  it("已插入备注的图片不再在顶部附件区重复显示", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const attachment: Attachment = {
      id: "image-inline-1",
      taskId: "task-1",
      originalName: "内嵌.png",
      contentType: "image/png",
      size: 128,
      sha256: "abc",
      createdAt: now,
      deletedAt: null
    };

    act(() => root.render(<TaskAttachments attachments={[attachment]} inlineImageIds={[attachment.id]} deletingId={null} onDelete={() => undefined} />));
    expect(container.querySelector(".task-attachments")).toBeNull();
    act(() => root.unmount());
  });

  it("只保留本站附件图片并可识别内嵌附件编号", () => {
    const html = sanitizeRichNoteHtml('<p>前文</p><span data-inline-attachment-id="image-1"><img src="https://evil.example/x.png" data-attachment-id="image-1" alt="日程图"><button data-delete-attachment-id="image-1"></button></span><p>后文</p><img src="https://evil.example/y.png">');
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const image = parsed.querySelector('img[data-attachment-id="image-1"]');
    expect(image?.getAttribute("src")).toBe("/api/v1/attachments/image-1");
    expect(parsed.querySelectorAll("img")).toHaveLength(1);
    expect(inlineImageAttachmentIds(`richhtml:${html}`)).toEqual(["image-1"]);
  });

  it("把图片插入到当前光标前后文字之间", () => {
    const editor = document.createElement("div");
    editor.textContent = "前后";
    const range = document.createRange();
    range.setStart(editor.firstChild!, 1);
    range.collapse(true);

    insertInlineImageAtRange(range, { id: "image-caret-1", originalName: "光标图.png" });

    expect(editor.childNodes[0].textContent).toBe("前");
    expect((editor.childNodes[1] as HTMLElement).dataset.inlineAttachmentId).toBe("image-caret-1");
    expect(editor.querySelector('img[data-attachment-id="image-caret-1"]')?.getAttribute("alt")).toBe("光标图.png");
    expect(editor.textContent?.replace(/\u200B/g, "")).toBe("前后");
  });
});

describe("日历任务可见性", () => {
  it("保留有日期的子任务，只排除已删除任务", () => {
    const parent = task("parent", "示例活动筹备组");
    const child = { ...task("child", "示例甲"), parentId: parent.id, date: "2026-08-14" };
    const deleted = { ...task("deleted", "已删除"), deletedAt: now };

    expect(calendarTasksForDisplay([parent, child, deleted]).map((item) => item.id)).toEqual(["parent", "child"]);
  });
});

describe("添加子任务", () => {
  it("立即生成无标题子任务，并继承主任务的清单和分组", () => {
    const parent = task("parent", "示例小组");
    const existingChild = { ...task("existing", "甲方"), parentId: parent.id, sortOrder: 2400 };

    const child = makeSubtask(parent, [parent, existingChild]);

    expect(child.title).toBe("无标题");
    expect(child.parentId).toBe(parent.id);
    expect(child.listId).toBe(parent.listId);
    expect(child.groupId).toBe(parent.groupId);
    expect(child.sortOrder).toBe(3400);
  });

  it("按拖动落点重新计算同级子任务顺序", () => {
    const parent = task("parent", "示例小组");
    const first = { ...task("first", "甲方"), parentId: parent.id, sortOrder: 1000 };
    const second = { ...task("second", "示例乙"), parentId: parent.id, sortOrder: 2000 };
    const third = { ...task("third", "示例丙"), parentId: parent.id, sortOrder: 3000 };

    const reordered = reorderSiblingSubtasks([parent, first, second, third], third.id, first.id, "before");

    expect(reordered.map((item) => item.id)).toEqual([third.id, first.id, second.id]);
    expect(reordered.map((item) => item.sortOrder)).toEqual([1000, 2000, 3000]);
  });
});

describe("日程具体时间", () => {
  it("可移除具体时间并回到只保留日期的状态", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const timedTask: Task = {
      ...task("timed", "会面"),
      allDay: false,
      date: null,
      startAt: "2026-08-03T07:00:00.000Z",
      endAt: "2026-08-03T08:00:00.000Z"
    };

    act(() => {
      root.render(<CalendarSchedulePicker task={timedTask} onApply={() => undefined} onClear={() => undefined} onClose={() => undefined} />);
    });

    const clearTime = container.querySelector<HTMLButtonElement>('button[aria-label="移除具体时间"]');
    expect(clearTime).toBeTruthy();
    act(() => clearTime!.click());

    expect(container.querySelector<HTMLInputElement>('.schedule-all-day input')?.checked).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="设置具体时间"]')).toBeTruthy();
    act(() => root.unmount());
  });
});

describe("富文本编号保存", () => {
  it("保留任意编号列表的起始数字", () => {
    expect(sanitizeRichNoteHtml('<ol start="10"><li>第十项</li></ol>')).toBe('<ol start="10"><li>第十项</li></ol>');
  });

  it("保留文档中的 Tab 缩进层级并清除非法层级", () => {
    expect(sanitizeRichNoteHtml('<div data-indent-level="2">缩进段落</div><p data-indent-level="99">非法层级</p>'))
      .toBe('<div data-indent-level="2">缩进段落</div><p>非法层级</p>');
  });

  it("没有文字的检查项也会保留", () => {
    const html = sanitizeRichNoteHtml('<div><input type="checkbox" contenteditable="false">&nbsp;</div>');
    expect(richNoteHtmlHasPersistableContent(html)).toBe(true);
  });
});

describe("手机月历滑动切月", () => {
  it("左滑进入下个月，右滑返回上个月", () => {
    expect(mobileMonthSwipeOffset(-72, 4)).toBe(1);
    expect(mobileMonthSwipeOffset(68, -3)).toBe(-1);
  });

  it("短距离或纵向滑动不会切换月份", () => {
    expect(mobileMonthSwipeOffset(30, 2)).toBe(0);
    expect(mobileMonthSwipeOffset(-48, 76)).toBe(0);
  });
});

describe("手机月历下拉同步手势", () => {
  it("只接受位于顶部且方向明确的下拉手势", () => {
    expect(mobilePullToSyncDistance(3, 100, 0)).toBe(72);
    expect(mobilePullToSyncDistance(60, 65, 0)).toBe(0);
    expect(mobilePullToSyncDistance(2, -70, 0)).toBe(0);
    expect(mobilePullToSyncDistance(2, 100, 12)).toBe(0);
    expect(mobilePullToSyncDistance(2, 60, 5)).toBe(43);
  });

  it("下拉距离会受到上限保护", () => {
    expect(mobilePullToSyncDistance(0, 1_000, 0)).toBe(72);
  });

  it("拉过触发距离并松手会立即调用强制同步", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onForceSync = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<MobileMonthCalendar
        tasks={[]}
        lists={[list]}
        onChange={() => undefined}
        onSelect={() => undefined}
        onCreate={() => undefined}
        onForceSync={onForceSync}
      />);
    });

    const calendar = container.querySelector<HTMLElement>(".mobile-calendar-view");
    expect(calendar).toBeTruthy();
    act(() => {
      calendar!.dispatchEvent(touchEvent("touchstart", 120, 80));
      calendar!.dispatchEvent(touchEvent("touchmove", 122, 190));
    });
    expect(container.textContent).toContain("松开立即同步");
    await act(async () => {
      calendar!.dispatchEvent(touchEvent("touchend"));
      await Promise.resolve();
    });
    expect(onForceSync).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("同步完成");
    act(() => root.unmount());
    container.remove();
  });

  it("手势中途回到顶部后继续下拉也能触发同步", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onForceSync = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<MobileMonthCalendar
        tasks={[]}
        lists={[list]}
        onChange={() => undefined}
        onSelect={() => undefined}
        onCreate={() => undefined}
        onForceSync={onForceSync}
      />);
    });

    const calendar = container.querySelector<HTMLElement>(".mobile-calendar-view")!;
    calendar.scrollTop = 18;
    act(() => calendar.dispatchEvent(touchEvent("touchstart", 120, 80)));
    calendar.scrollTop = 0;
    act(() => {
      calendar.dispatchEvent(touchEvent("touchmove", 121, 120));
      calendar.dispatchEvent(touchEvent("touchmove", 122, 180));
    });
    expect(container.textContent).toContain("松开立即同步");
    await act(async () => {
      calendar.dispatchEvent(touchEvent("touchend"));
      await Promise.resolve();
    });
    expect(onForceSync).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });

  it("从日历页面顶部标题区域开始下拉也能触发同步", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onForceSync = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<main className="calendar-workspace">
        <header className="topbar"><div><p>PLAN</p><h1>日历</h1></div></header>
        <MobileMonthCalendar
          tasks={[]}
          lists={[list]}
          onChange={() => undefined}
          onSelect={() => undefined}
          onCreate={() => undefined}
          onForceSync={onForceSync}
        />
      </main>);
    });

    const heading = container.querySelector<HTMLElement>(".topbar h1")!;
    act(() => {
      heading.dispatchEvent(touchEvent("touchstart", 120, 80));
      heading.dispatchEvent(touchEvent("touchmove", 122, 150));
    });
    expect(container.textContent).toContain("松开立即同步");
    await act(async () => {
      heading.dispatchEvent(touchEvent("touchend"));
      await Promise.resolve();
    });
    expect(onForceSync).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });

  it("从日期数字上开始下拉也能触发同步", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onForceSync = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<MobileMonthCalendar
        tasks={[]}
        lists={[list]}
        onChange={() => undefined}
        onSelect={() => undefined}
        onCreate={() => undefined}
        onForceSync={onForceSync}
      />);
    });

    const dayButton = container.querySelector<HTMLButtonElement>(".mobile-month-day")!;
    act(() => {
      dayButton.dispatchEvent(touchEvent("touchstart", 120, 80));
      dayButton.dispatchEvent(touchEvent("touchmove", 122, 150));
    });
    expect(container.textContent).toContain("松开立即同步");
    await act(async () => {
      dayButton.dispatchEvent(touchEvent("touchend"));
      await Promise.resolve();
    });
    expect(onForceSync).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });

  it("iPhone 的 Pointer Events 通道也能触发同步", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onForceSync = vi.fn().mockResolvedValue(undefined);

    act(() => {
      root.render(<MobileMonthCalendar
        tasks={[]}
        lists={[list]}
        onChange={() => undefined}
        onSelect={() => undefined}
        onCreate={() => undefined}
        onForceSync={onForceSync}
      />);
    });

    const header = container.querySelector<HTMLElement>(".mobile-calendar-header")!;
    act(() => {
      header.dispatchEvent(pointerEvent("pointerdown", { pointerId: 7, clientX: 120, clientY: 80, pointerType: "touch", isPrimary: true }));
      header.dispatchEvent(pointerEvent("pointermove", { pointerId: 7, clientX: 122, clientY: 150, pointerType: "touch", isPrimary: true }));
    });
    expect(container.textContent).toContain("松开立即同步");
    await act(async () => {
      header.dispatchEvent(pointerEvent("pointerup", { pointerId: 7, clientX: 122, clientY: 150, pointerType: "touch", isPrimary: true }));
      await Promise.resolve();
    });
    expect(onForceSync).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });
});

function touchEvent(type: string, clientX = 0, clientY = 0): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touches = type === "touchend" || type === "touchcancel" ? [] : [{ clientX, clientY }];
  Object.defineProperty(event, "touches", { value: touches });
  return event;
}

describe("手机月历任务提示点", () => {
  const today = new Date(2026, 7, 8);

  it("过去日期即使有任务也不显示提示点", () => {
    expect(showMobileCalendarMarkers(new Date(2026, 7, 6), today, 1)).toBe(false);
  });

  it("今天和未来日期有任务时继续显示提示点", () => {
    expect(showMobileCalendarMarkers(new Date(2026, 7, 8), today, 1)).toBe(true);
    expect(showMobileCalendarMarkers(new Date(2026, 7, 9), today, 2)).toBe(true);
    expect(showMobileCalendarMarkers(new Date(2026, 7, 9), today, 0)).toBe(false);
  });
});

describe("手机月历当天新增入口", () => {
  it("当天已有任务时仍在标题行提供新增按钮，并把选中日期传给创建入口", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const today = new Date();
    const dayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const onCreate = vi.fn();

    act(() => {
      root.render(<MobileMonthCalendar
        tasks={[{ ...task("today-task", "当天已有任务"), date: dayKey }]}
        lists={[list]}
        onChange={() => undefined}
        onSelect={() => undefined}
        onCreate={onCreate}
        onForceSync={async () => undefined}
      />);
    });

    const addButton = container.querySelector<HTMLButtonElement>('.mobile-day-agenda-add');
    expect(addButton).toBeTruthy();
    expect(addButton?.getAttribute("aria-label")).toContain("添加任务");
    act(() => addButton!.click());
    expect(onCreate).toHaveBeenCalledTimes(1);
    const [start, end, allDay] = onCreate.mock.calls[0] as [Date, Date, boolean];
    expect(start.getFullYear()).toBe(today.getFullYear());
    expect(start.getMonth()).toBe(today.getMonth());
    expect(start.getDate()).toBe(today.getDate());
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(allDay).toBe(true);
    act(() => root.unmount());
  });
});

function pointerEvent(type: string, input: { pointerId: number; clientX: number; clientY: number; button?: number; pointerType?: string; isPrimary?: boolean }): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(input)) Object.defineProperty(event, key, { value });
  return event;
}

describe("nesting a board task", () => {
  it("preserves existing children by flattening them beside the nested task", () => {
    const parent = { ...task("parent", "示例组"), sortOrder: 1000 };
    const existing = { ...task("existing", "原有子任务"), parentId: parent.id, sortOrder: 2000 };
    const source = { ...task("source", "甲员"), sortOrder: 3000 };
    const hiddenChild = { ...task("hidden", "无标题"), parentId: source.id, listId: "inbox", groupId: null, sortOrder: 1000 };

    const updates = nestBoardTaskUpdates([parent, existing, source, hiddenChild], source.id, parent.id);

    expect(updates.map((item) => item.id)).toEqual([source.id, hiddenChild.id]);
    expect(updates.every((item) => item.parentId === parent.id)).toBe(true);
    expect(updates.every((item) => item.listId === parent.listId && item.groupId === parent.groupId)).toBe(true);
    expect(updates.map((item) => item.sortOrder)).toEqual([3000, 4000]);
  });
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("看板任务拖入主任务", () => {
  it("可以从看板顶部添加大分组", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onAddGroup = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[]}
        tasks={[]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddGroup={onAddGroup}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    const addButton = container.querySelector<HTMLButtonElement>(".board-add-group");
    expect(addButton?.textContent).toContain("添加分组");
    act(() => addButton!.click());
    const dialog = document.body.querySelector<HTMLElement>(".board-group-dialog");
    expect(dialog?.textContent).toContain("添加分组");
    const nameInput = dialog?.querySelector<HTMLInputElement>('input[aria-label="分组名称"]');
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      valueSetter?.call(nameInput, "新分组");
      nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const confirmButton = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes("添加"));
    act(() => confirmButton!.click());
    expect(onAddGroup).toHaveBeenCalledWith("新分组");
    act(() => root.unmount());
  });

  it("任务卡片的备注状态只显示一个图标", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const notedTask = { ...task("noted", "示例丁"), note: "有内容" };

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[notedTask]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    expect(container.querySelector(".board-card-meta span")?.textContent).toBe("有备注");
    expect(container.querySelector(".board-card-meta")?.textContent).not.toContain("▤");
    act(() => root.unmount());
  });

  it("进入清单时默认折叠所有带子任务的主任务", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const parent = task("parent", "示例活动筹备组");
    const child = { ...task("child", "示例甲"), parentId: parent.id };

    expect(defaultCollapsedBoardTaskIds([parent, child])).toEqual([parent.id]);
    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[parent, child]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    expect(container.querySelector(".board-titlebar")).toBeNull();
    expect(container.querySelector('button[aria-label="向 【2026示例】 添加任务"]')).toBeTruthy();
    const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="展开子任务：示例活动筹备组"]');
    expect(expandButton).toBeTruthy();
    expect(container.querySelector(".board-subtask-row")).toBeNull();
    act(() => expandButton!.click());
    expect(container.querySelector(".board-subtask-row")?.textContent).toContain("示例甲");
    act(() => root.unmount());
  });

  it("子任务可拖到同级子任务前面调整显示顺序", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const parent = task("parent", "示例小组");
    const first = { ...task("first", "甲方"), parentId: parent.id, sortOrder: 1000 };
    const second = { ...task("second", "示例乙"), parentId: parent.id, sortOrder: 2000 };
    const onReorderSubtask = vi.fn();
    const onNestTask = vi.fn();
    const onReorderTask = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[parent, first, second]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={onNestTask}
        onReorderSubtask={onReorderSubtask}
        onComplete={() => undefined}
      />);
    });

    const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="展开子任务：示例小组"]');
    act(() => expandButton!.click());
    const rows = Array.from(container.querySelectorAll<HTMLElement>(".board-subtask-row"));
    const target = rows.find((row) => row.dataset.boardSubtaskId === first.id)!;
    const source = rows.find((row) => row.dataset.boardSubtaskId === second.id)!;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ x: 0, y: 100, top: 100, left: 0, right: 300, bottom: 158, width: 300, height: 58, toJSON: () => ({}) });

    act(() => source.dispatchEvent(pointerEvent("pointerdown", { pointerId: 12, clientX: 30, clientY: 150, button: 0 })));
    act(() => target.dispatchEvent(pointerEvent("pointermove", { pointerId: 12, clientX: 30, clientY: 110 })));
    expect(target.classList.contains("is-reorder-before")).toBe(true);
    act(() => target.dispatchEvent(pointerEvent("pointerup", { pointerId: 12, clientX: 30, clientY: 110 })));

    expect(onReorderSubtask).toHaveBeenCalledWith(second.id, first.id, "before");
    expect(onNestTask).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("顶级任务可拖到目标卡片边缘调整排列顺序", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const first = { ...task("first", "第一项"), sortOrder: 1000 };
    const second = { ...task("second", "第二项"), sortOrder: 2000 };
    const onReorderTask = vi.fn();
    const onNestTask = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "机会", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[first, second]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={onNestTask}
        onReorderTask={onReorderTask}
        onComplete={() => undefined}
      />);
    });

    const cards = Array.from(container.querySelectorAll<HTMLElement>("article.board-card"));
    const source = cards.find((card) => card.textContent?.includes("第二项"))!;
    const target = cards.find((card) => card.textContent?.includes("第一项"))!;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({ x: 0, y: 100, top: 100, left: 0, right: 300, bottom: 200, width: 300, height: 100, toJSON: () => ({}) });

    act(() => source.dispatchEvent(pointerEvent("pointerdown", { pointerId: 18, clientX: 30, clientY: 300, button: 0 })));
    act(() => target.dispatchEvent(pointerEvent("pointermove", { pointerId: 18, clientX: 30, clientY: 110 })));
    expect(target.classList.contains("is-reorder-before")).toBe(true);
    act(() => target.dispatchEvent(pointerEvent("pointerup", { pointerId: 18, clientX: 30, clientY: 110 })));

    expect(onReorderTask).toHaveBeenCalledWith(second.id, first.id, "before");
    expect(onNestTask).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("删除分组时保留任务并移到未分组", () => {
    const parent = task("parent", "示例活动筹备组");
    const child = { ...task("child", "示例甲"), parentId: parent.id, status: "completed" as const, completedAt: now };
    const other = { ...task("other", "其他分组任务"), groupId: "other-group" };
    const deleted = { ...task("deleted", "已删除任务"), deletedAt: now };

    const affected = tasksToUngroupAfterGroupDelete([parent, child, other, deleted], "opportunity");

    expect(affected.map((item) => item.id)).toEqual(["parent", "child"]);
    expect(affected.every((item) => item.groupId === null)).toBe(true);
    expect(parent.groupId).toBe("opportunity");
    expect(child.parentId).toBe(parent.id);
    expect(child.status).toBe("completed");
  });

  it("重命名未分组时把同一清单中的现有任务归入新分组", () => {
    const parent = { ...task("parent", "示例活动筹备组"), groupId: null };
    const child = { ...task("child", "示例甲"), parentId: parent.id, groupId: null, status: "completed" as const, completedAt: now };
    const otherList = { ...task("other", "其他清单任务"), listId: "people", groupId: null };
    const deleted = { ...task("deleted", "已删除任务"), groupId: null, deletedAt: now };

    const affected = tasksToNamedGroup([parent, child, otherList, deleted], "direction", "named-group");

    expect(affected.map((item) => item.id)).toEqual(["parent", "child"]);
    expect(affected.every((item) => item.groupId === "named-group")).toBe(true);
    expect(child.parentId).toBe(parent.id);
    expect(child.status).toBe("completed");
  });

  it("分组菜单提供重命名和删除操作", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const group = { id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null };
    const onRenameGroup = vi.fn();
    const onDeleteGroup = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[group]}
        tasks={[task("parent", "示例活动筹备组")]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={onRenameGroup}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={onDeleteGroup}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    const manageButton = container.querySelector<HTMLButtonElement>('button[aria-label="管理分组 【2026示例】"]');
    expect(manageButton).toBeTruthy();
    act(() => manageButton!.click());
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("重命名");
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("删除分组");

    const renameButton = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((button) => button.textContent?.includes("重命名"));
    act(() => renameButton!.click());
    const renameDialog = document.body.querySelector<HTMLElement>('.board-group-dialog');
    const nameInput = renameDialog?.querySelector<HTMLInputElement>('input[aria-label="分组名称"]');
    expect(renameDialog?.textContent).toContain("重命名分组");
    expect(nameInput?.value).toBe(group.name);
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      valueSetter?.call(nameInput, "新机会");
      nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveButton = Array.from(renameDialog!.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.includes("保存"));
    act(() => saveButton!.click());
    expect(onRenameGroup).toHaveBeenCalledWith(group, "新机会");

    act(() => manageButton!.click());
    const deleteButton = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((button) => button.textContent?.includes("删除分组"));
    act(() => deleteButton!.click());
    const deleteDialog = document.body.querySelector<HTMLElement>('.board-group-dialog');
    expect(deleteDialog?.textContent).toContain("任务本身不会被删除");
    const confirmDeleteButton = deleteDialog?.querySelector<HTMLButtonElement>('button.danger');
    act(() => confirmDeleteButton!.click());
    expect(onDeleteGroup).toHaveBeenCalledWith(group);
    act(() => root.unmount());
  });

  it("未分组列可以重命名为真实分组", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onRenameUngrouped = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[]}
        tasks={[{ ...task("parent", "新任务"), groupId: null }]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={onRenameUngrouped}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    const manageButton = container.querySelector<HTMLButtonElement>('button[aria-label="管理分组 未分组"]');
    expect(manageButton).toBeTruthy();
    act(() => manageButton!.click());
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("重命名");
    expect(container.querySelector('[role="menu"]')?.textContent).not.toContain("删除分组");

    const renameButton = container.querySelector<HTMLButtonElement>('[role="menuitem"]');
    act(() => renameButton!.click());
    const renameDialog = document.body.querySelector<HTMLElement>('.board-group-dialog');
    const nameInput = renameDialog?.querySelector<HTMLInputElement>('input[aria-label="分组名称"]');
    expect(nameInput?.value).toBe("未分组");
    act(() => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      valueSetter?.call(nameInput, "关键人物");
      nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveButton = Array.from(renameDialog!.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent?.includes("保存"));
    act(() => saveButton!.click());
    expect(onRenameUngrouped).toHaveBeenCalledWith("关键人物");
    act(() => root.unmount());
  });

  it("同步校验保留父任务关系", () => {
    const parentId = "11111111-1111-4111-8111-111111111111";
    const parsed = taskSchema.parse({
      ...task("22222222-2222-4222-8222-222222222222", "示例丙"),
      listId: "33333333-3333-4333-8333-333333333333",
      groupId: "44444444-4444-4444-8444-444444444444",
      parentId
    });
    expect(parsed.parentId).toBe(parentId);
  });

  it("快速拖入时显示子任务预览并触发归入回调", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onNestTask = vi.fn();
    const onReorderTask = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[task("parent", "示例活动筹备组"), task("child", "示例丙")]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={onNestTask}
        onReorderTask={onReorderTask}
        onComplete={() => undefined}
      />);
    });

    const cards = Array.from(container.querySelectorAll<HTMLElement>("article.board-card"));
    const source = cards.find((card) => card.textContent?.includes("示例丙"));
    const target = cards.find((card) => card.textContent?.includes("示例活动筹备组"));
    expect(source).toBeTruthy();
    expect(target).toBeTruthy();
    target!.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, right: 300, bottom: 100, left: 0,
      width: 300, height: 100, toJSON: () => ({})
    } as DOMRect);

    act(() => source!.dispatchEvent(pointerEvent("pointerdown", { pointerId: 7, clientX: 20, clientY: 20, button: 0 })));
    act(() => target!.dispatchEvent(pointerEvent("pointermove", { pointerId: 7, clientX: 40, clientY: 50 })));

    expect(target!.classList.contains("is-subtask-drop-target")).toBe(true);
    expect(source!.classList.contains("is-dragging")).toBe(true);
    expect(document.body.querySelector(".board-drag-ghost")?.textContent).toContain("示例丙");

    act(() => target!.dispatchEvent(pointerEvent("pointerup", { pointerId: 7, clientX: 40, clientY: 50 })));
    expect(document.body.querySelector(".board-drag-ghost")).toBeNull();
    expect(onNestTask).toHaveBeenCalledTimes(1);
    expect(onNestTask).toHaveBeenCalledWith("child", "parent");
    expect(onReorderTask).not.toHaveBeenCalled();

    onNestTask.mockClear();
    act(() => source!.dispatchEvent(pointerEvent("pointerdown", { pointerId: 8, clientX: 20, clientY: 20, button: 0 })));
    act(() => source!.dispatchEvent(pointerEvent("pointermove", { pointerId: 8, clientX: 40, clientY: 50 })));
    act(() => target!.dispatchEvent(pointerEvent("pointerup", { pointerId: 8, clientX: 40, clientY: 50 })));
    expect(onNestTask).toHaveBeenCalledTimes(1);
    expect(onNestTask).toHaveBeenCalledWith("child", "parent");

    act(() => root.unmount());
  });

  it("指针离开原卡片后由窗口继续接管并完成拖入", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onNestTask = vi.fn();

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[task("parent", "示例组"), task("child", "甲员")]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={onNestTask}
        onComplete={() => undefined}
      />);
    });

    const cards = Array.from(container.querySelectorAll<HTMLElement>("article.board-card"));
    const source = cards.find((card) => card.textContent?.includes("甲员"))!;
    const target = cards.find((card) => card.textContent?.includes("示例组"))!;
    source.getBoundingClientRect = () => ({ x: 0, y: 120, top: 120, right: 300, bottom: 220, left: 0, width: 300, height: 100, toJSON: () => ({}) } as DOMRect);
    target.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, right: 300, bottom: 100, left: 0, width: 300, height: 100, toJSON: () => ({}) } as DOMRect);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: vi.fn(() => target) });

    act(() => source.dispatchEvent(pointerEvent("pointerdown", { pointerId: 21, clientX: 30, clientY: 160, button: 0 })));
    act(() => window.dispatchEvent(pointerEvent("pointermove", { pointerId: 21, clientX: 40, clientY: 50 })));
    expect(target.classList.contains("is-subtask-drop-target")).toBe(true);
    act(() => window.dispatchEvent(pointerEvent("pointerup", { pointerId: 21, clientX: 40, clientY: 50 })));

    expect(onNestTask).toHaveBeenCalledTimes(1);
    expect(onNestTask).toHaveBeenCalledWith("child", "parent");
    Reflect.deleteProperty(document, "elementFromPoint");
    act(() => root.unmount());
  });

  it("子任务可拖到分组空白处恢复为独立任务", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const onMoveTask = vi.fn();
    const parent = task("parent", "示例活动筹备组");
    const child = { ...task("child", "示例丙"), parentId: parent.id };

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[parent, child]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={onMoveTask}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="展开子任务：示例活动筹备组"]');
    expect(expandButton).toBeTruthy();
    act(() => expandButton!.click());
    const childRow = container.querySelector<HTMLElement>(".board-subtask-row");
    const column = container.querySelector<HTMLElement>(".board-column");
    expect(childRow).toBeTruthy();
    expect(column).toBeTruthy();

    act(() => childRow!.dispatchEvent(pointerEvent("pointerdown", { pointerId: 9, clientX: 20, clientY: 20, button: 0 })));
    act(() => column!.dispatchEvent(pointerEvent("pointermove", { pointerId: 9, clientX: 80, clientY: 120 })));
    expect(document.body.querySelector(".board-drag-ghost")?.classList.contains("is-subtask")).toBe(true);
    act(() => column!.dispatchEvent(pointerEvent("pointerup", { pointerId: 9, clientX: 80, clientY: 120 })));

    expect(onMoveTask).toHaveBeenCalledTimes(1);
    expect(onMoveTask).toHaveBeenCalledWith("child", "opportunity");
    act(() => root.unmount());
  });

  it("完成的子任务不再显示在主任务卡片内", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const parent = task("parent", "示例活动筹备组");
    const child = { ...task("child", "示例丙"), parentId: parent.id, status: "completed" as const, completedAt: now };

    act(() => {
      root.render(<ListBoard
        list={list}
        groups={[{ id: "opportunity", listId: list.id, name: "【2026示例】", sortOrder: 1000, createdAt: now, updatedAt: now, version: 1, deletedAt: null }]}
        tasks={[parent, child]}
        tags={[]}
        onSelect={() => undefined}
        onTaskContextMenu={() => undefined}
        onRenameGroup={() => undefined}
        onRenameUngrouped={() => undefined}
        onDeleteGroup={() => undefined}
        onAddTask={() => undefined}
        onMoveTask={() => undefined}
        onNestTask={() => undefined}
        onComplete={() => undefined}
      />);
    });

    expect(container.querySelector(".board-subtask-row")).toBeNull();
    expect(container.querySelector("article.board-card")?.textContent).not.toContain("示例丙");
    act(() => root.unmount());
  });
});
