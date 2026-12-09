import type { FastifyReply } from "fastify";
import archiver from "archiver";
import { db, listEntities } from "./db.js";

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `"${text.replaceAll("\"", "\"\"")}"`;
}

function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "\uFEFF";
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return `\uFEFF${keys.map(csvCell).join(",")}\r\n${rows.map((row) => keys.map((key) => csvCell(row[key])).join(",")).join("\r\n")}`;
}

export function exportSnapshot(): Record<string, unknown> {
  const grouped = Object.fromEntries(
    ["task", "list", "tag", "filter", "checklist"].map((type) => [
      `${type}s`,
      listEntities(type as Parameters<typeof listEntities>[0], true).map((row) => row.data)
    ])
  );
  const attachments = db.prepare(
    "SELECT id, task_id AS taskId, original_name AS originalName, content_type AS contentType, size, sha256, created_at AS createdAt, deleted_at AS deletedAt FROM attachments"
  ).all();
  const events = (db.prepare(
    "SELECT id, event_type AS eventType, entity_type AS entityType, entity_id AS entityId, device_id AS deviceId, occurred_at AS occurredAt, changes_json AS changes FROM audit_events ORDER BY id"
  ).all() as Array<Record<string, unknown>>).map((event) => ({
    ...event,
    changes: JSON.parse(String(event.changes))
  }));
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    ...grouped,
    attachments,
    events
  };
}

export function sendCsvArchive(reply: FastifyReply): void {
  const snapshot = exportSnapshot();
  const archive = archiver("zip", { zlib: { level: 6 } });
  const filename = `my-checklist-${new Date().toISOString().slice(0, 10)}.zip`;
  reply.header("Content-Type", "application/zip");
  reply.header("Content-Disposition", `attachment; filename="${filename}"`);
  archive.on("error", (error) => reply.raw.destroy(error));
  archive.pipe(reply.raw);
  for (const [key, value] of Object.entries(snapshot)) {
    if (!Array.isArray(value)) continue;
    archive.append(rowsToCsv(value as Record<string, unknown>[]), { name: `${key}.csv` });
  }
  void archive.finalize();
}
