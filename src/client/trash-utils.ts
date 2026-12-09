import type { Task } from "../shared/types";
import { taskSchema } from "../shared/validation";
import { noteToPlainText } from "../shared/note";
import { taskDay } from "./calendar-utils";

export function trashTaskDate(task: Task): Date | null {
  const date = taskDay(task);
  return date && Number.isFinite(date.getTime()) ? date : null;
}

export function trashTaskNote(task: Task): string {
  return typeof task.note === "string" ? noteToPlainText(task.note) : "";
}

export function canRestoreTrashTask(task: Task): boolean {
  return taskSchema.safeParse(task).success;
}

// Old clients can contain tombstones without a full task. Keep them visible
// without pretending that we know their title, note or original list.
export function selectTrashTasks(tasks: Task[], search = "", now = Date.now()): Task[] {
  const needle = search.trim().toLocaleLowerCase();
  return tasks.filter(task => Boolean(task.deletedAt)
    && (!needle || `${task.title ?? ""}\n${trashTaskNote(task)}`.toLocaleLowerCase().includes(needle)))
    .sort((a, b) => {
      const distance = (task: Task) => {
        const date = trashTaskDate(task);
        return date ? Math.abs(date.getTime() - now) : Number.MAX_SAFE_INTEGER;
      };
      return distance(a) - distance(b)
        || String(b.updatedAt ?? b.deletedAt ?? "").localeCompare(String(a.updatedAt ?? a.deletedAt ?? ""))
        || a.id.localeCompare(b.id);
    });
}
