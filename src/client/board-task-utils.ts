import type { Priority, Task } from "../shared/types";
import { INBOX_ID, createBaseEntity } from "../shared/types";

export function visiblePriority(priority: Priority): 0 | 1 | 3 {
  return priority === 3 ? 3 : priority === 0 ? 0 : 1;
}

export function makeTask(title: string, listId = INBOX_ID, date?: string): Task {
  const base = createBaseEntity();
  return {
    ...base,
    title,
    note: "",
    listId,
    parentId: null,
    tagIds: [],
    status: "active",
    priority: 0,
    pinned: false,
    allDay: true,
    date: date ?? null,
    startAt: null,
    endAt: null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
    completedAt: null,
    groupId: null,
    sortOrder: Date.now(),
    recurrence: null,
    reminder: null,
    seriesId: null
  };
}

export function makeSubtask(parent: Task, tasks: Task[]): Task {
  const lastChildOrder = tasks
    .filter((task) => task.parentId === parent.id && !task.deletedAt)
    .reduce((highest, task) => Math.max(highest, task.sortOrder), 0);
  return {
    ...makeTask("无标题", parent.listId),
    parentId: parent.id,
    groupId: parent.groupId ?? null,
    sortOrder: lastChildOrder + 1000
  };
}

export function tasksToUngroupAfterGroupDelete(tasks: Task[], groupId: string): Task[] {
  return tasks.filter((task) => task.groupId === groupId && !task.deletedAt).map((task) => ({ ...task, groupId: null }));
}

export function tasksToNamedGroup(tasks: Task[], listId: string, groupId: string): Task[] {
  return tasks.filter((task) => task.listId === listId && !task.groupId && !task.deletedAt).map((task) => ({ ...task, groupId }));
}

export function reorderSiblingSubtasks(tasks: Task[], sourceId: string, targetId: string, placement: "before" | "after"): Task[] {
  const source = tasks.find((task) => task.id === sourceId && !task.deletedAt);
  const target = tasks.find((task) => task.id === targetId && !task.deletedAt);
  if (!source?.parentId || !target || source.parentId !== target.parentId || source.id === target.id) return [];
  const siblings = tasks.filter((task) => task.parentId === source.parentId && !task.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder);
  const sourceIndex = siblings.findIndex((task) => task.id === source.id);
  if (sourceIndex < 0) return [];
  const [moved] = siblings.splice(sourceIndex, 1);
  const targetIndex = siblings.findIndex((task) => task.id === target.id);
  if (targetIndex < 0) return [];
  siblings.splice(targetIndex + (placement === "after" ? 1 : 0), 0, moved);
  return siblings.map((task, index) => ({ ...task, sortOrder: (index + 1) * 1000 }));
}

function descendantPlacementUpdates(tasks: Task[], parent: Task, groupId: string | null): Task[] {
  const childrenByParent = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parentId) continue;
    const children = childrenByParent.get(task.parentId) ?? [];
    children.push(task);
    childrenByParent.set(task.parentId, children);
  }
  const visited = new Set([parent.id]);
  const pending = [parent.id];
  const updates: Task[] = [];
  for (let index = 0; index < pending.length; index += 1) {
    for (const child of childrenByParent.get(pending[index]) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      pending.push(child.id);
      // Traverse the whole branch, but never rewrite recycled tasks or child order.
      if (!child.deletedAt && (child.listId !== parent.listId || (child.groupId ?? null) !== groupId)) {
        updates.push({ ...child, listId: parent.listId, groupId });
      }
    }
  }
  return updates;
}

export function moveBoardTaskUpdates(tasks: Task[], taskId: string, groupId: string | null): Task[] {
  const task = tasks.find((item) => item.id === taskId && !item.deletedAt);
  if (!task) return [];
  const updates = descendantPlacementUpdates(tasks, task, groupId);
  if ((task.groupId ?? null) === groupId && !task.parentId) return updates;
  return [{ ...task, parentId: null, groupId, sortOrder: Date.now() }, ...updates];
}

export function reorderBoardTasks(tasks: Task[], sourceId: string, targetId: string, placement: "before" | "after"): Task[] {
  const source = tasks.find((task) => task.id === sourceId && !task.deletedAt && !task.parentId);
  const target = tasks.find((task) => task.id === targetId && !task.deletedAt && !task.parentId);
  if (!source || !target || source.id === target.id || source.listId !== target.listId) return [];
  const targetGroupId = target.groupId ?? null;
  const ordered = tasks
    .filter((task) => !task.deletedAt && !task.parentId && task.listId === target.listId && (task.groupId ?? null) === targetGroupId && task.id !== source.id)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const targetIndex = ordered.findIndex((task) => task.id === target.id);
  if (targetIndex < 0) return [];
  ordered.splice(targetIndex + (placement === "after" ? 1 : 0), 0, { ...source, parentId: null, groupId: targetGroupId });
  return [
    ...ordered.map((task, index) => ({ ...task, sortOrder: (index + 1) * 1000 })),
    ...descendantPlacementUpdates(tasks, source, targetGroupId)
  ];
}

export function nestBoardTaskUpdates(tasks: Task[], taskId: string, parentId: string): Task[] {
  const task = tasks.find((item) => item.id === taskId && !item.deletedAt);
  const parent = tasks.find((item) => item.id === parentId && !item.deletedAt && !item.parentId);
  if (!task || !parent || task.id === parent.id || task.parentId === parent.id) return [];
  const existingTargetChildren = tasks.filter((item) => item.parentId === parent.id && !item.deletedAt && item.id !== task.id).sort((a, b) => a.sortOrder - b.sortOrder);
  const sourceChildren = tasks.filter((item) => item.parentId === task.id && !item.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder);
  const lastChildOrder = existingTargetChildren.reduce((highest, item) => Math.max(highest, item.sortOrder), 0);
  const sharedPlacement = { parentId: parent.id, listId: parent.listId, groupId: parent.groupId ?? null };
  return [
    { ...task, ...sharedPlacement, sortOrder: lastChildOrder + 1000 },
    ...sourceChildren.map((child, index) => ({ ...child, ...sharedPlacement, sortOrder: lastChildOrder + (index + 2) * 1000 }))
  ];
}

export function defaultCollapsedBoardTaskIds(tasks: Task[]): string[] {
  const parentIds = new Set(tasks.filter((task) => task.parentId && task.status === "active" && !task.deletedAt).map((task) => task.parentId as string));
  return tasks.filter((task) => !task.parentId && task.status === "active" && !task.deletedAt && parentIds.has(task.id)).map((task) => task.id);
}

export function boardReorderTargetAtY(cards: Array<{ taskId: string; top: number; bottom: number }>, pointerY: number): { taskId: string; placement: "before" | "after" } | null {
  const ordered = cards.filter((card) => card.bottom > card.top).sort((a, b) => a.top - b.top);
  if (!ordered.length) return null;
  for (const card of ordered) {
    if (pointerY <= card.top + (card.bottom - card.top) / 2) return { taskId: card.taskId, placement: "before" };
  }
  return { taskId: ordered.at(-1)!.taskId, placement: "after" };
}

export function boardCardDropIntent(top: number, bottom: number, pointerY: number, canNest = true): { kind: "nest" } | { kind: "reorder"; placement: "before" | "after" } | null {
  const height = bottom - top;
  if (height <= 0) return null;
  if (!canNest) return { kind: "reorder", placement: pointerY < top + height / 2 ? "before" : "after" };
  if (pointerY <= top + height * .25) return { kind: "reorder", placement: "before" };
  if (pointerY >= bottom - height * .25) return { kind: "reorder", placement: "after" };
  return { kind: "nest" };
}
