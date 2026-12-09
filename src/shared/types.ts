export type EntityType = "task" | "list" | "tag" | "filter" | "checklist" | "group";
export type Priority = 0 | 1 | 2 | 3;
export type TaskStatus = "active" | "completed";

export interface BaseEntity {
  id: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  deletedAt?: string | null;
}

export interface TaskList extends BaseEntity {
  name: string;
  color: string;
  icon?: string;
  sortOrder: number;
  archived: boolean;
  isInbox?: boolean;
}

export interface Tag extends BaseEntity {
  name: string;
  color: string;
  sortOrder: number;
}

export interface ChecklistItem extends BaseEntity {
  taskId: string;
  title: string;
  completed: boolean;
  sortOrder: number;
}

export interface TaskGroup extends BaseEntity {
  listId: string;
  name: string;
  sortOrder: number;
}

export interface RecurrenceRule {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  byWeekdays?: number[];
  dayOfMonth?: number;
  month?: number;
  anchor: string;
}

export interface Reminder {
  offsetMinutes: number;
}

export interface Task extends BaseEntity {
  title: string;
  note: string;
  listId: string;
  parentId?: string | null;
  tagIds: string[];
  status: TaskStatus;
  priority: Priority;
  pinned: boolean;
  allDay: boolean;
  date?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  timezone: string;
  completedAt?: string | null;
  groupId?: string | null;
  sortOrder: number;
  calendarSortOrder?: number;
  recurrence?: RecurrenceRule | null;
  reminder?: Reminder | null;
  seriesId?: string | null;
}

export interface SavedFilter extends BaseEntity {
  name: string;
  listIds: string[];
  tagIds: string[];
  priorities: Priority[];
  status: TaskStatus | "all";
  dateRange: "any" | "today" | "week" | "overdue" | "none";
  sortOrder: number;
}

export interface Attachment {
  id: string;
  taskId: string;
  originalName: string;
  contentType: string;
  size: number;
  sha256: string;
  createdAt: string;
  deletedAt?: string | null;
}

export interface AuditEvent {
  id: number;
  eventType: string;
  entityType: EntityType | "attachment" | "system";
  entityId: string;
  deviceId: string;
  occurredAt: string;
  changes: Record<string, unknown>;
}

export interface EntityEnvelope<T = BaseEntity> {
  entityType: EntityType;
  entity: T;
}

export interface SyncOperation {
  operationId: string;
  deviceId: string;
  entityType: EntityType;
  entityId: string;
  action: "upsert" | "restore" | "delete" | "purge";
  baseVersion: number;
  entity?: Record<string, unknown>;
  force?: boolean;
}

export interface SyncConflict {
  operationId: string;
  entityType: EntityType;
  entityId: string;
  localEntity?: Record<string, unknown>;
  baseEntity?: Record<string, unknown>;
  serverEntity?: Record<string, unknown>;
  serverVersion: number;
}

export interface SyncPushResult {
  applied: Array<{
    operationId: string;
    entityType: EntityType;
    entityId: string;
    version: number;
    entity?: Record<string, unknown>;
    purged?: boolean;
    changed?: boolean;
  }>;
  conflicts: SyncConflict[];
}

export interface ChangeRecord {
  cursor: number;
  entityType: EntityType;
  entityId: string;
  version: number;
  entity?: Record<string, unknown>;
  deletedAt?: string | null;
  purged?: boolean;
  changedAt: string;
}

export interface SyncPullResult {
  changes: ChangeRecord[];
  cursor: number;
  hasMore: boolean;
  /** Present only on the last page, for clients that request trash reconciliation. */
  trash?: TrashSnapshot;
}

export interface TrashSnapshot {
  retained: Array<{ entityId: string; version: number; entity: Record<string, unknown>; deletedAt: string }>;
  removed: Array<{ entityId: string; version: number }>;
}

export interface SessionInfo {
  authenticated: boolean;
  setupRequired: boolean;
  username?: string;
  csrfToken?: string;
  vapidPublicKey?: string;
  serverTime?: string;
}

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export const INBOX_ID = "00000000-0000-4000-8000-000000000001";

export function nowIso(): string {
  return new Date().toISOString();
}

export function createBaseEntity(id = crypto.randomUUID()): BaseEntity {
  const now = nowIso();
  return { id, createdAt: now, updatedAt: now, version: 0, deletedAt: null };
}
