import type { BaseEntity, EntityType } from "../shared/types";
import { clientDb, entityKey, queueDelete, queueRestore, queueUpsert, type LocalEntity, type QueueUpsertOptions } from "./db";

export type UserMutation =
  | { action: "upsert" | "restore"; type: EntityType; entity: BaseEntity; options?: QueueUpsertOptions }
  | { action: "delete"; type: EntityType; id: string };
interface Change { type: EntityType; id: string; before?: LocalEntity; after: LocalEntity }
interface UndoEntry { label: string; changes: Change[] }
export interface UndoState { count: number; message: string; error: boolean; revision: number }

const metadata = new Set(["id", "createdAt", "updatedAt", "version"]);
const history: UndoEntry[] = [];
const listeners = new Set<() => void>();
const preparations = new Set<() => Promise<boolean>>();
const removedAttachmentIds = new Set<string>();
let state: UndoState = { count: 0, message: "", error: false, revision: 0 };
let barrierMessage = "";
let operations: Promise<unknown> = Promise.resolve();

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = operations.then(work);
  operations = result.catch(() => undefined);
  return result;
}

function notify(message: string, error = false): void {
  state = { count: history.length, message, error, revision: state.revision + 1 };
  listeners.forEach(listener => listener());
}
export const getUndoState = () => state;
export function subscribeUndo(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function registerUndoPreparation(prepare: () => Promise<boolean>): () => void {
  preparations.add(prepare);
  return () => { preparations.delete(prepare); };
}
export function clearUndoHistory(message = ""): void {
  history.length = 0;
  if (!message) removedAttachmentIds.clear();
  barrierMessage = message;
  notify(message);
}
export function markAttachmentDeletedForUndo(id: string): void {
  removedAttachmentIds.add(id);
  clearUndoHistory("已删除附件文件，此操作不支持 Ctrl+Z");
}

function equalField(field: string, a: unknown, b: unknown): boolean {
  // Server acknowledgements change metadata/deletion timestamps, not user intent.
  if (field === "deletedAt") return Boolean(a) === Boolean(b);
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(field => !metadata.has(field) && !equalField(field, before[field], after[field]));
}
function actionLabel(changes: Change[]): string {
  const change = changes[0];
  const nouns: Record<EntityType, string> = { task: "任务", list: "清单", group: "分组", tag: "标签", checklist: "检查项", filter: "过滤器" };
  const noun = nouns[change.type];
  if (!change.before) return `新增${noun}`;
  if (change.after.deletedAt) return `删除${noun}`;
  if (change.before.deletedAt) return `恢复${noun}`;
  if (change.before.data.status !== change.after.data.status) return change.after.data.status === "completed" ? "完成任务" : "恢复未完成";
  return `修改${noun}`;
}

/** One user gesture is one atomic local transaction, including multi-row sorting. */
export function performUserAction(mutations: UserMutation[], label?: string): Promise<void> {
  return serialize(async () => {
    const changes = await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, async () => {
      const snapshots = new Map<string, { type: EntityType; id: string; before?: LocalEntity }>();
      for (const mutation of mutations) {
        const id = mutation.action === "delete" ? mutation.id : mutation.entity.id;
        const key = entityKey(mutation.type, id);
        if (!snapshots.has(key)) snapshots.set(key, { type: mutation.type, id, before: await clientDb.entities.get(key) });
        if (mutation.action === "delete") await queueDelete(mutation.type, id);
        else if (mutation.action === "restore") await queueRestore(mutation.type, mutation.entity);
        else await queueUpsert(mutation.type, mutation.entity, mutation.options);
      }
      const result: Change[] = [];
      for (const [key, snapshot] of snapshots) {
        const after = await clientDb.entities.get(key);
        if (after && (!snapshot.before || changedFields(snapshot.before.data, after.data).length)) result.push({ ...snapshot, after });
      }
      return result;
    });
    if (!changes.length) return;
    // Completing a recurring task creates another entity on the server. Do not
    // pretend reverting only its checkbox also reverses that generated task.
    if (changes.some(change => change.type === "task" && change.after.data.recurrence && change.before && change.before.data.status !== change.after.data.status)) {
      clearUndoHistory("周期任务状态涉及下一次任务生成，暂不支持快捷撤销");
      return;
    }
    barrierMessage = "";
    const entry = { label: label ?? actionLabel(changes), changes };
    history.push(entry);
    if (history.length > 50) history.shift();
    notify(`已${entry.label}`);
  });
}

function references(row: LocalEntity): string[] {
  const data = row.data;
  const result: string[] = [];
  for (const [field, type] of [["listId", "list"], ["groupId", "group"], ["parentId", "task"], ["taskId", "task"]] as const) {
    if (typeof data[field] === "string") result.push(entityKey(type, data[field]));
  }
  for (const [field, type] of [["tagIds", "tag"], ["listIds", "list"]] as const) {
    if (Array.isArray(data[field])) for (const id of data[field]) if (typeof id === "string") result.push(entityKey(type, id));
  }
  return result;
}

function checkRelationships(rows: LocalEntity[], planned: Map<string, LocalEntity>): void {
  const current = new Map(rows.map(row => [row.key, row]));
  const final = new Map(current);
  planned.forEach((row, key) => final.set(key, row));
  for (const row of final.values()) {
    if (row.deletedAt) continue;
    const oldRefs = new Set(references(current.get(row.key) ?? row));
    for (const ref of references(row)) {
      const target = final.get(ref);
      // Don't repair pre-existing missing references; only protect relations
      // introduced or invalidated by this undo (e.g. a newly added child).
      if ((!target || target.deletedAt) && (planned.has(ref) || (planned.has(row.key) && (!oldRefs.has(ref) || current.get(row.key)?.deletedAt)))) {
        throw new Error("相关任务或分组已发生变化，无法安全撤销这一步");
      }
    }
  }
}

/** Inverse field patches preserve unrelated edits received from another device. */
export async function undoLastAction(): Promise<boolean> {
  try {
    for (const prepare of [...preparations]) if (!await prepare()) throw new Error("请先填写有效的任务标题，再撤销");
    return await serialize(async () => {
      const entry = history.at(-1);
      if (!entry) { notify(barrierMessage || "没有可撤销的操作", Boolean(barrierMessage)); return false; }
      await clientDb.transaction("rw", clientDb.entities, clientDb.outbox, clientDb.conflicts, async () => {
        const rows = await clientDb.entities.toArray();
        const currentRows = new Map(rows.map(row => [row.key, row]));
        const planned = new Map<string, LocalEntity>();
        for (const change of entry.changes) {
          const key = entityKey(change.type, change.id);
          const current = currentRows.get(key);
          if (!current || Boolean(current.deletedAt) !== Boolean(change.after.deletedAt)) throw new Error("项目已被删除或恢复，无法安全撤销这一步");
          const pending = await clientDb.outbox.where("entityKey").equals(key).first();
          if (pending?.error === "conflict" || await clientDb.conflicts.where("entityType").equals(change.type).and(c => c.entityId === change.id).count()) {
            throw new Error("请先处理多端同步冲突，再撤销");
          }
          const fields = change.before ? changedFields(change.before.data, change.after.data)
            : [...new Set([...Object.keys(change.after.data), ...Object.keys(current.data)])].filter(field => !metadata.has(field));
          if (fields.some(field => !equalField(field, current.data[field], change.after.data[field]))) {
            throw new Error("这一步涉及的内容已有新修改，已停止撤销以保护数据");
          }
          const data = { ...current.data };
          if (!change.before) data.deletedAt = new Date().toISOString();
          else for (const field of fields) {
            if (field in change.before.data) data[field] = change.before.data[field];
            else delete data[field];
          }
          if (typeof data.note === "string" && [...removedAttachmentIds].some(id => (data.note as string).includes(id) && !String(current.data.note ?? "").includes(id))) {
            throw new Error("附件文件已删除，无法通过撤销恢复这张图片");
          }
          planned.set(key, { ...current, data, deletedAt: data.deletedAt as string | null | undefined });
        }
        checkRelationships(rows, planned);
        for (const [key, next] of planned) {
          const current = currentRows.get(key)!;
          if (next.deletedAt) await queueDelete(next.entityType, next.entityId);
          else if (current.deletedAt) await queueRestore(next.entityType, next.data as unknown as BaseEntity);
          else await queueUpsert(next.entityType, next.data as unknown as BaseEntity, { baseEntity: current.data, baseVersion: current.serverVersion });
          // A later server conflict must not turn an undo into a forced
          // last-write-wins overwrite of newer phone edits.
          const pending = await clientDb.outbox.where("entityKey").equals(key).first();
          if (pending) await clientDb.outbox.update(pending.operationId, { undoGuard: true });
        }
      });
      history.pop();
      notify(`已撤销：${entry.label}`);
      return true;
    });
  } catch (error) {
    notify(error instanceof Error ? error.message : "撤销失败，数据未改变", true);
    return false;
  }
}

export function isAppUndoShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return false;
  return !event.composedPath().some(target => target instanceof HTMLElement && (
    target.isContentEditable || target.matches("input, textarea, select, [role=textbox], [contenteditable]:not([contenteditable=false])")
  ));
}
