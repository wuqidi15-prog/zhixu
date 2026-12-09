import { z } from "zod";

export const entityTypeSchema = z.enum(["task", "list", "tag", "filter", "checklist", "group"]);

const baseEntitySchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int().nonnegative(),
  deletedAt: z.string().datetime().nullable().optional()
});

export const listSchema = baseEntitySchema.extend({
  name: z.string().trim().min(1).max(80),
  color: z.string().max(32),
  icon: z.string().max(32).optional(),
  sortOrder: z.number(),
  archived: z.boolean(),
  isInbox: z.boolean().optional()
});

export const tagSchema = baseEntitySchema.extend({
  name: z.string().trim().min(1).max(80),
  color: z.string().max(32),
  sortOrder: z.number()
});

export const recurrenceSchema = z.object({
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(365),
  byWeekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  month: z.number().int().min(1).max(12).optional(),
  anchor: z.string()
});

export const taskSchema = baseEntitySchema.extend({
  title: z.string().trim().min(1).max(500),
  note: z.string().max(100_000),
  listId: z.string().uuid(),
  parentId: z.string().uuid().nullable().optional(),
  tagIds: z.array(z.string().uuid()).max(100),
  status: z.enum(["active", "completed"]),
  priority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  pinned: z.boolean(),
  allDay: z.boolean(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  startAt: z.string().datetime().nullable().optional(),
  endAt: z.string().datetime().nullable().optional(),
  timezone: z.string().min(1).max(100),
  completedAt: z.string().datetime().nullable().optional(),
  groupId: z.string().uuid().nullable().optional(),
  sortOrder: z.number(),
  calendarSortOrder: z.number().finite().optional(),
  recurrence: recurrenceSchema.nullable().optional(),
  reminder: z.object({ offsetMinutes: z.number().int().min(0).max(525_600) }).nullable().optional(),
  seriesId: z.string().uuid().nullable().optional()
});

export const checklistSchema = baseEntitySchema.extend({
  taskId: z.string().uuid(),
  title: z.string().trim().min(1).max(500),
  completed: z.boolean(),
  sortOrder: z.number()
});

export const groupSchema = baseEntitySchema.extend({
  listId: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number()
});

export const filterSchema = baseEntitySchema.extend({
  name: z.string().trim().min(1).max(80),
  listIds: z.array(z.string().uuid()).max(100),
  tagIds: z.array(z.string().uuid()).max(100),
  priorities: z.array(z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])).max(4),
  status: z.enum(["active", "completed", "all"]),
  dateRange: z.enum(["any", "today", "week", "overdue", "none"]),
  sortOrder: z.number()
});

export const entitySchemas = {
  task: taskSchema,
  list: listSchema,
  tag: tagSchema,
  filter: filterSchema,
  checklist: checklistSchema,
  group: groupSchema
} as const;

export const syncOperationSchema = z.object({
  operationId: z.string().uuid(),
  deviceId: z.string().min(1).max(100),
  entityType: entityTypeSchema,
  entityId: z.string().uuid(),
  action: z.enum(["upsert", "restore", "delete", "purge"]),
  baseVersion: z.number().int().nonnegative(),
  entity: z.record(z.string(), z.unknown()).optional(),
  force: z.boolean().optional()
});
