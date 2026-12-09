import type { SyncConflict } from "../shared/types";
import type { OutboxRecord } from "./db";

export type ConflictWinner = "local" | "server" | "manual";

export interface ConflictResolutionPlan {
  winner: ConflictWinner;
  localChangedAt?: string;
  serverChangedAt?: string;
  retryAction?: OutboxRecord["action"];
  mergedEntity?: Record<string, unknown>;
  conflictingFields?: string[];
}

const MERGE_METADATA_FIELDS = new Set(["id", "createdAt", "updatedAt", "version", "deletedAt"]);

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assignValue(target: Record<string, unknown>, source: Record<string, unknown>, key: string): void {
  if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = source[key];
  else delete target[key];
}

function validTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return undefined;
  return value;
}

function localChangedAt(operation: OutboxRecord): string | undefined {
  return validTimestamp(operation.entity?.updatedAt) ?? validTimestamp(operation.createdAt);
}

function serverChangedAt(conflict: SyncConflict): string | undefined {
  return validTimestamp(conflict.serverEntity?.updatedAt)
    ?? validTimestamp(conflict.serverEntity?.deletedAt);
}

/**
 * Resolve ordinary edit/delete conflicts by last modification time.
 * Equal timestamps deliberately prefer the server so two devices converge
 * instead of repeatedly forcing equivalent revisions back and forth.
 */
export function planNewestConflictResolution(
  conflict: SyncConflict,
  operation?: OutboxRecord
): ConflictResolutionPlan {
  if (!operation || operation.action === "purge") return { winner: "manual" };
  if (operation.undoGuard) return { winner: "manual" };

  // There is no comparable timestamp after a purge. Never silently discard an
  // unsent edit/restore, and never automatically resurrect a permanent delete.
  if (!conflict.serverEntity) return { winner: operation.action === "delete" ? "server" : "manual" };

  const localTimestamp = localChangedAt(operation);
  const serverTimestamp = serverChangedAt(conflict);
  if (!localTimestamp || !serverTimestamp) return { winner: "manual" };

  if (Date.parse(localTimestamp) <= Date.parse(serverTimestamp)) {
    return {
      winner: "server",
      localChangedAt: localTimestamp,
      serverChangedAt: serverTimestamp
    };
  }

  const serverWasDeleted = typeof conflict.serverEntity.deletedAt === "string";
  return {
    winner: "local",
    localChangedAt: localTimestamp,
    serverChangedAt: serverTimestamp,
    retryAction: serverWasDeleted && operation.action === "upsert"
      ? "restore"
      : operation.action
  };
}

/**
 * Merge an ordinary entity edit against the exact server revision it started
 * from. Independent fields survive on both devices; only simultaneous edits to
 * the same field use last-write-wins.
 */
export function planFieldLevelConflictResolution(
  conflict: SyncConflict,
  operation?: OutboxRecord
): ConflictResolutionPlan {
  if (!operation || !["upsert", "restore"].includes(operation.action)) {
    return planNewestConflictResolution(conflict, operation);
  }
  if (operation.undoGuard) return { winner: "manual" };
  if (!conflict.serverEntity) return { winner: "manual" };
  if (typeof conflict.serverEntity.deletedAt === "string") {
    return planNewestConflictResolution(conflict, operation);
  }
  if (!operation.entity) return { winner: "manual" };

  // The server history is authoritative for the exact baseVersion. The local
  // snapshot is only a fallback for older servers or a not-yet-synced record.
  const base = conflict.baseEntity ?? operation.baseEntity;
  if (!base) return { winner: "manual" };
  const localTimestamp = localChangedAt(operation);
  const serverTimestamp = serverChangedAt(conflict);
  if (!localTimestamp || !serverTimestamp) return { winner: "manual" };

  const local = operation.entity;
  const server = conflict.serverEntity;
  const merged: Record<string, unknown> = { ...server };
  const conflictingFields: string[] = [];
  let localContributed = false;
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(server)]);

  for (const key of keys) {
    if (MERGE_METADATA_FIELDS.has(key)) continue;
    const localChanged = !sameValue(local[key], base[key]);
    const serverChanged = !sameValue(server[key], base[key]);
    if (!localChanged) continue;

    if (!serverChanged || sameValue(local[key], server[key])) {
      if (!sameValue(local[key], server[key])) localContributed = true;
      assignValue(merged, local, key);
      continue;
    }

    conflictingFields.push(key);
    if (Date.parse(localTimestamp) > Date.parse(serverTimestamp)) {
      assignValue(merged, local, key);
      localContributed = true;
    }
  }

  if (!localContributed) {
    return {
      winner: "server",
      localChangedAt: localTimestamp,
      serverChangedAt: serverTimestamp,
      conflictingFields
    };
  }

  merged.id = server.id ?? local.id;
  merged.createdAt = server.createdAt ?? base.createdAt ?? local.createdAt;
  merged.updatedAt = Date.parse(localTimestamp) > Date.parse(serverTimestamp) ? localTimestamp : serverTimestamp;
  merged.version = conflict.serverVersion;
  merged.deletedAt = null;
  return {
    winner: "local",
    localChangedAt: localTimestamp,
    serverChangedAt: serverTimestamp,
    retryAction: operation.action,
    mergedEntity: merged,
    conflictingFields
  };
}
