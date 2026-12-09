import type { SyncOperation, SyncPushResult, Task } from "../shared/types.js";
import { entitySchemas } from "../shared/validation.js";
import { addAudit, appendChange, db, getEntity, getEntityVersion, purgeEntity, transaction, type StoredEntity } from "./db.js";
import { createNextRecurringTask } from "./recurrence.js";

function sanitizedChanges(before: Record<string, unknown> | null, after: Record<string, unknown>): Record<string, unknown> {
  const changedFields = Object.keys(after).filter((key) => {
    if (key === "updatedAt" || key === "version") return false;
    return JSON.stringify(before?.[key]) !== JSON.stringify(after[key]);
  });
  return { fields: changedFields };
}

function hasEntityContentChanged(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const field of fields) {
    if (field === "updatedAt" || field === "version") continue;
    if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) return true;
  }
  return false;
}

function recordEntity(entity: StoredEntity): void {
  db.prepare(
    `INSERT INTO entities(entity_type, entity_id, version, data_json, deleted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       version = excluded.version,
       data_json = excluded.data_json,
       deleted_at = excluded.deleted_at,
       updated_at = excluded.updated_at`
  ).run(
    entity.entityType,
    entity.entityId,
    entity.version,
    JSON.stringify(entity.data),
    entity.deletedAt,
    entity.updatedAt
  );
  appendChange(entity);
}

function maybeGenerateRecurring(before: StoredEntity | null, stored: StoredEntity, deviceId: string): void {
  if (stored.entityType !== "task" || stored.deletedAt) return;
  const task = stored.data as unknown as Task;
  const previous = before?.data as unknown as Task | undefined;
  if (!task.recurrence || task.status !== "completed" || previous?.status === "completed") return;
  const nextTask = createNextRecurringTask(task);
  const nextStored: StoredEntity = {
    entityType: "task",
    entityId: nextTask.id,
    version: 1,
    data: nextTask as unknown as Record<string, unknown>,
    deletedAt: null,
    updatedAt: nextTask.updatedAt
  };
  recordEntity(nextStored);
  addAudit("recurrence.generate", "task", nextTask.id, deviceId, {
    sourceTaskId: task.id,
    scheduled: nextTask.date ?? nextTask.startAt
  });
}

export function applySyncOperations(operations: SyncOperation[]): SyncPushResult {
  return transaction(() => {
    const applied: SyncPushResult["applied"] = [];
    const conflicts: SyncPushResult["conflicts"] = [];

    for (const operation of operations) {
      const cached = db.prepare("SELECT result_json FROM operations WHERE operation_id = ?")
        .get(operation.operationId) as { result_json: string } | undefined;
      if (cached) {
        const result = JSON.parse(cached.result_json) as SyncPushResult["applied"][number];
        applied.push(result);
        continue;
      }

      const current = getEntity(operation.entityType, operation.entityId);
      // IDs keep a monotonic revision even after a purge. An explicitly
      // restored task must not be wiped by replaying an older purge event.
      const lastRevision = !current ? db.prepare("SELECT version FROM change_log WHERE entity_type = ? AND entity_id = ? ORDER BY cursor DESC LIMIT 1")
        .get(operation.entityType, operation.entityId) as { version: number } | undefined : undefined;
      const currentVersion = current?.version ?? Number(lastRevision?.version ?? 0);
      // A stale editor may autosave after another device deletes the entity.
      // Only the explicit restore action may cross a tombstone, even with force.
      if ((current?.deletedAt || (!current && lastRevision)) && operation.action === "upsert") {
        conflicts.push({
          operationId: operation.operationId,
          entityType: operation.entityType,
          entityId: operation.entityId,
          localEntity: operation.entity,
          baseEntity: getEntityVersion(operation.entityType, operation.entityId, operation.baseVersion),
          serverEntity: current?.data,
          serverVersion: currentVersion
        });
        continue;
      }
      if (!operation.force && currentVersion !== operation.baseVersion) {
        conflicts.push({
          operationId: operation.operationId,
          entityType: operation.entityType,
          entityId: operation.entityId,
          localEntity: operation.entity,
          baseEntity: getEntityVersion(operation.entityType, operation.entityId, operation.baseVersion),
          serverEntity: current?.data,
          serverVersion: currentVersion
        });
        continue;
      }

      const now = new Date().toISOString();
      const nextVersion = currentVersion + 1;

      if (operation.action === "purge") {
        if (current && !current.deletedAt && !operation.force) {
          conflicts.push({
            operationId: operation.operationId,
            entityType: operation.entityType,
            entityId: operation.entityId,
            localEntity: operation.entity,
            baseEntity: getEntityVersion(operation.entityType, operation.entityId, operation.baseVersion),
            serverEntity: current.data,
            serverVersion: currentVersion
          });
          continue;
        }
        purgeEntity(operation.entityType, operation.entityId, nextVersion, now);
        addAudit("purge", operation.entityType, operation.entityId, operation.deviceId, { permanent: true });
        const result: SyncPushResult["applied"][number] = {
          operationId: operation.operationId,
          entityType: operation.entityType,
          entityId: operation.entityId,
          version: nextVersion,
          purged: true
        };
        db.prepare("INSERT INTO operations(operation_id, result_json, created_at) VALUES (?, ?, ?)")
          .run(operation.operationId, JSON.stringify(result), now);
        applied.push(result);
        continue;
      }

      let nextData: Record<string, unknown>;
      let deletedAt: string | null = null;
      let eventType = current ? "edit" : "create";

      if (operation.action === "delete") {
        if (!current) {
          // An offline create followed by delete may reach us as a single
          // delete. Preserve its validated content so other devices can restore it.
          const content = operation.entity
            ? entitySchemas[operation.entityType].parse({ ...operation.entity, id: operation.entityId })
            : {};
          nextData = { ...content, id: operation.entityId, createdAt: operation.entity?.createdAt ?? now, updatedAt: now, version: nextVersion, deletedAt: now };
        } else {
          // Preserve edits made offline immediately before the delete, provided
          // they are still based on this exact server revision.
          const content = operation.entity && operation.baseVersion === currentVersion
            ? entitySchemas[operation.entityType].parse({ ...operation.entity, id: operation.entityId })
            : current.data;
          nextData = { ...content, updatedAt: now, version: nextVersion, deletedAt: now };
        }
        deletedAt = now;
        eventType = "delete";
      } else {
        if (!operation.entity) throw new Error("更新操作缺少实体内容");
        const candidate = {
          ...operation.entity,
          id: operation.entityId,
          createdAt: current?.data.createdAt ?? operation.entity.createdAt ?? now,
          updatedAt: now,
          version: nextVersion,
          deletedAt: null
        };
        nextData = entitySchemas[operation.entityType].parse(candidate) as unknown as Record<string, unknown>;
        if (current && !current.deletedAt && !hasEntityContentChanged(current.data, nextData)) {
          const result: SyncPushResult["applied"][number] = {
            operationId: operation.operationId,
            entityType: operation.entityType,
            entityId: operation.entityId,
            version: currentVersion,
            entity: current.data,
            changed: false
          };
          db.prepare("INSERT INTO operations(operation_id, result_json, created_at) VALUES (?, ?, ?)")
            .run(operation.operationId, JSON.stringify(result), now);
          applied.push(result);
          continue;
        }
        if (operation.action === "restore") eventType = "restore";
        if (operation.entityType === "task") {
          const oldTask = current?.data as unknown as Task | undefined;
          const newTask = nextData as unknown as Task;
          if (!current?.deletedAt && oldTask?.status !== newTask.status) eventType = newTask.status === "completed" ? "complete" : "restore";
          else if (oldTask && (oldTask.date !== newTask.date || oldTask.startAt !== newTask.startAt)) eventType = "postpone";
          else if (oldTask?.listId !== newTask.listId) eventType = "move";
        }
      }

      const stored: StoredEntity = {
        entityType: operation.entityType,
        entityId: operation.entityId,
        version: nextVersion,
        data: nextData,
        deletedAt,
        updatedAt: now
      };
      recordEntity(stored);
      addAudit(eventType, operation.entityType, operation.entityId, operation.deviceId, sanitizedChanges(current?.data ?? null, nextData));
      maybeGenerateRecurring(current, stored, operation.deviceId);

      const result = {
        operationId: operation.operationId,
        entityType: operation.entityType,
        entityId: operation.entityId,
        version: nextVersion,
        entity: deletedAt ? undefined : nextData,
        changed: true
      };
      db.prepare("INSERT INTO operations(operation_id, result_json, created_at) VALUES (?, ?, ?)")
        .run(operation.operationId, JSON.stringify(result), now);
      applied.push(result);
    }

    return { applied, conflicts };
  });
}
