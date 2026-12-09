import { useEffect, useRef } from "react";
import type { Task } from "../shared/types";
import { reorderCalendarTasks } from "./calendar-utils";

/** FullCalendar handles moving dates; this adds an insertion target within a day. */
export function useCalendarReorder(tasks: Task[], onReorder: (updates: Task[]) => void) {
  const latest = useRef({ tasks, onReorder });
  latest.current = { tasks, onReorder };
  const drag = useRef<{ id: string; target?: string; after?: boolean; marker?: HTMLElement } | null>(null);
  const clear = () => {
    drag.current?.marker?.classList.remove("calendar-insert-before", "calendar-insert-after");
    drag.current = null;
  };
  function locate(event: MouseEvent) {
    const active = drag.current;
    if (!active) return;
    active.marker?.classList.remove("calendar-insert-before", "calendar-insert-after");
    active.target = undefined;
    const cell = document.elementsFromPoint(event.clientX, event.clientY)
      .map(el => el.closest<HTMLElement>(".fc-daygrid-day[data-date]")) .find(Boolean);
    if (!cell) return;
    const candidates = Array.from(cell.querySelectorAll<HTMLElement>("[data-calendar-task-id]"))
      .filter(el => el.dataset.calendarTaskId !== active.id && !el.closest(".fc-event-mirror") && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== "hidden");
    const target = candidates.find(el => event.clientY < el.getBoundingClientRect().bottom) ?? candidates.at(-1);
    if (!target) return;
    const after = event.clientY > target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2;
    const id = target.dataset.calendarTaskId!;
    if (!reorderCalendarTasks(latest.current.tasks, active.id, id, after).length) return;
    active.target = id; active.after = after; active.marker = target;
    target.classList.add(after ? "calendar-insert-after" : "calendar-insert-before");
  }
  useEffect(() => {
    document.addEventListener("mousemove", locate, true);
    const cancel = (event: KeyboardEvent) => { if (event.key === "Escape") clear(); };
    document.addEventListener("keydown", cancel, true);
    return () => { clear(); document.removeEventListener("mousemove", locate, true); document.removeEventListener("keydown", cancel, true); };
  }, []);
  return {
    start: (id: string) => { clear(); drag.current = { id }; },
    stop: (event: MouseEvent) => {
      locate(event);
      const active = drag.current;
      clear();
      if (!active?.target) return;
      const updates = reorderCalendarTasks(latest.current.tasks, active.id, active.target, Boolean(active.after));
      if (updates.length) latest.current.onReorder(updates);
    }
  };
}
