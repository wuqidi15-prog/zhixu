import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { Task } from "../shared/types";
import { boardCardDropIntent, boardReorderTargetAtY } from "./board-task-utils";

export type BoardDropTarget =
  | { kind: "nest"; taskId: string }
  | { kind: "reorder" | "subtask"; taskId: string; placement: "before" | "after" }
  | { kind: "group"; groupId: string | null };

// Pixels per second, not per pointer event: stationary edge holds also scroll.
export function boardEdgeScrollVelocity(position: number, start: number, end: number): number {
  if (position < start || position > end || end <= start) return 0;
  const edge = Math.min(48, (end - start) / 3);
  if (position < start + edge) return -420 * ((start + edge - position) / edge) ** 2;
  if (position > end - edge) return 420 * ((position - end + edge) / edge) ** 2;
  return 0;
}

type Point = { clientX: number; clientY: number; target: EventTarget | null };
type Gesture = {
  taskId: string; pointerId: number; pointerType: string;
  startX: number; startY: number; offsetX: number; offsetY: number; width: number;
  active: boolean; point: Point; capture: HTMLElement;
};

export function useBoardDrag(options: {
  boardRef: RefObject<HTMLElement | null>;
  tasks: Task[];
  onDrop: (sourceId: string, target: BoardDropTarget) => void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const previousFrame = useRef<number | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const suppressUntil = useRef(0);
  const targetKey = useRef("");
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<BoardDropTarget | null>(null);
  const [dragVisual, setDragVisual] = useState<{ task: Task; width: number; x: number; y: number } | null>(null);

  function preview(target: BoardDropTarget | null) {
    const key = JSON.stringify(target);
    if (key === targetKey.current) return;
    targetKey.current = key;
    setDropTarget(target);
  }

  function targetAt(point: Point, sourceId: string): BoardDropTarget | null {
    const { boardRef, tasks } = latest.current;
    const board = boardRef.current;
    if (!board) return null;
    const hit = typeof document.elementFromPoint === "function"
      ? document.elementFromPoint(point.clientX, point.clientY)
      : point.target instanceof Element ? point.target : null;
    if (!hit || !board.contains(hit)) return null;
    const source = tasks.find(task => task.id === sourceId && !task.deletedAt);
    if (!source) return null;
    const row = hit.closest<HTMLElement>("[data-board-subtask-id]");
    const subtask = row && tasks.find(task => task.id === row.dataset.boardSubtaskId && !task.deletedAt);
    if (source.parentId && subtask?.parentId === source.parentId) {
      if (subtask.id === source.id) return null;
      const rect = row!.getBoundingClientRect();
      return { kind: "subtask", taskId: subtask.id, placement: point.clientY < rect.top + rect.height / 2 ? "before" : "after" };
    }
    const card = hit.closest<HTMLElement>("[data-board-task-id]");
    const task = card && tasks.find(task => task.id === card.dataset.boardTaskId && !task.deletedAt);
    if (card && task) {
      if (task.id === source.id || task.id === source.parentId) return null;
      const rect = card.getBoundingClientRect();
      const intent = boardCardDropIntent(rect.top, rect.bottom, point.clientY);
      if (intent?.kind === "nest") return { kind: "nest", taskId: task.id };
      if (intent?.kind === "reorder" && !source.parentId && !task.parentId) {
        return { kind: "reorder", taskId: task.id, placement: intent.placement };
      }
      return null;
    }
    const column = hit.closest<HTMLElement>("[data-board-group-id]");
    if (!column) return null;
    if (!source.parentId) {
      const slot = boardReorderTargetAtY(Array.from(column.querySelectorAll<HTMLElement>(":scope > .board-card-list > [data-board-task-id]"))
        .filter(card => card.dataset.boardTaskId !== sourceId)
        .map(card => { const rect = card.getBoundingClientRect(); return { taskId: card.dataset.boardTaskId!, top: rect.top, bottom: rect.bottom }; }), point.clientY);
      if (slot) return { kind: "reorder", ...slot };
    }
    return { kind: "group", groupId: column.dataset.boardGroupId === "__ungrouped__" ? null : column.dataset.boardGroupId! };
  }

  function tick(time: number) {
    frame.current = null;
    const drag = gesture.current;
    const board = latest.current.boardRef.current;
    if (!drag?.active || !board) return;
    const seconds = Math.min(32, previousFrame.current === null ? 16 : time - previousFrame.current) / 1000;
    previousFrame.current = time;
    const { clientX: x, clientY: y } = drag.point;
    const rect = board.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
    if (x >= left && x <= right && y >= top && y <= bottom) {
      const nextLeft = Math.max(0, Math.min(board.scrollWidth - board.clientWidth, board.scrollLeft + boardEdgeScrollVelocity(x, left, right) * seconds));
      const nextTop = Math.max(0, Math.min(board.scrollHeight - board.clientHeight, board.scrollTop + boardEdgeScrollVelocity(y, top, bottom) * seconds));
      if (nextLeft !== board.scrollLeft) board.scrollLeft = nextLeft;
      if (nextTop !== board.scrollTop) board.scrollTop = nextTop;
    }
    if (ghostRef.current) {
      ghostRef.current.style.left = `${x - drag.offsetX}px`;
      ghostRef.current.style.top = `${y - drag.offsetY}px`;
    }
    preview(targetAt(drag.point, drag.taskId));
    frame.current = window.requestAnimationFrame(tick);
  }

  function clearGesture() {
    const drag = gesture.current;
    gesture.current = null;
    if (drag?.active) suppressUntil.current = Date.now() + 700;
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = null;
    previousFrame.current = null;
    if (drag?.capture.hasPointerCapture?.(drag.pointerId)) drag.capture.releasePointerCapture(drag.pointerId);
    setDraggingTaskId(null);
    setDragVisual(null);
    preview(null);
  }

  function beginDrag(event: PointerEvent<HTMLElement>, taskId: string) {
    const handle = (event.target as Element).closest<HTMLElement>(".board-drag-handle");
    if (event.button !== 0 || event.isPrimary === false || gesture.current) return;
    if (event.pointerType && event.pointerType !== "mouse" && !handle) return;
    if (!handle && (event.target as Element).closest("button, input, select, textarea, a")) return;
    // Touch scrolling is controlled by the handle's touch-action. Cancelling a
    // touch pointerdown also suppresses compatibility events in some browsers.
    if (!event.pointerType || event.pointerType === "mouse") event.preventDefault();
    suppressUntil.current = 0;
    const rect = event.currentTarget.getBoundingClientRect();
    const width = Math.min(rect.width || 292, 320, window.innerWidth - 24);
    const capture = handle ?? event.currentTarget;
    gesture.current = {
      taskId, pointerId: event.pointerId, pointerType: event.pointerType,
      startX: event.clientX, startY: event.clientY,
      offsetX: Math.min(event.clientX - rect.left, width - 12), offsetY: Math.min(event.clientY - rect.top, 45),
      width, active: false, point: event, capture
    };
    capture.setPointerCapture?.(event.pointerId);
  }

  // Listeners are attached once; refs keep callbacks and data current. Moving the
  // ghost never re-renders every card on each pointer event.
  const handlers = useRef({ tick, targetAt, clearGesture });
  handlers.current = { tick, targetAt, clearGesture };
  useEffect(() => {
    const down = (event: globalThis.PointerEvent) => {
      suppressUntil.current = 0;
      if (gesture.current && gesture.current.pointerId !== event.pointerId) handlers.current.clearGesture();
    };
    const move = (event: globalThis.PointerEvent) => {
      const drag = gesture.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.point = event;
      if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < (drag.pointerType === "touch" ? 8 : 5)) return;
      if (!drag.active) {
        const task = latest.current.tasks.find(task => task.id === drag.taskId && !task.deletedAt);
        if (!task) { handlers.current.clearGesture(); return; }
        drag.active = true;
        setDraggingTaskId(drag.taskId);
        setDragVisual({ task, width: drag.width, x: event.clientX - drag.offsetX, y: event.clientY - drag.offsetY });
      }
      event.preventDefault();
      // Resolve once immediately so quick flicks also have a preview.
      if (frame.current === null) {
        preview(handlers.current.targetAt(event, drag.taskId));
        frame.current = window.requestAnimationFrame(time => handlers.current.tick(time));
      }
    };
    const up = (event: globalThis.PointerEvent) => {
      const drag = gesture.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const target = drag.active ? handlers.current.targetAt(event, drag.taskId) : null;
      const active = drag.active;
      handlers.current.clearGesture();
      if (!active) return;
      suppressUntil.current = Date.now() + 700;
      if (target) latest.current.onDrop(drag.taskId, target);
    };
    const cancel = (event: globalThis.PointerEvent) => {
      if (gesture.current?.pointerId === event.pointerId) handlers.current.clearGesture();
    };
    const touchMove = (event: TouchEvent) => {
      // Pointer cancellation alone does not stop all native touch recognizers:
      // a fast handle drag can otherwise consume the next tap as a fling-stop.
      // Never block ordinary card-body scrolling or a not-yet-active gesture.
      if (gesture.current?.active && gesture.current.pointerType === "touch" && event.cancelable) event.preventDefault();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && gesture.current) { event.preventDefault(); handlers.current.clearGesture(); }
    };
    const blur = () => handlers.current.clearGesture();
    const visibility = () => { if (document.hidden) handlers.current.clearGesture(); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up, { passive: false });
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", touchMove, { passive: false });
    window.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", touchMove);
      window.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      const drag = gesture.current;
      gesture.current = null;
      if (drag?.capture.hasPointerCapture?.(drag.pointerId)) drag.capture.releasePointerCapture(drag.pointerId);
    };
  }, []);

  function suppressClick(event: MouseEvent) {
    if (Date.now() > suppressUntil.current || event.detail === 0) return;
    suppressUntil.current = 0;
    event.preventDefault();
    event.stopPropagation();
  }
  return { draggingTaskId, dropTarget, dragVisual, ghostRef, beginDrag, suppressClick };
}
