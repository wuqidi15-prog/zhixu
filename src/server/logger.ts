import fs from "node:fs";
import path from "node:path";

const logDirectory = path.resolve(process.env.LOG_DIR ?? "./logs");
fs.mkdirSync(logDirectory, { recursive: true });

let cleaned = false;

function cleanupOldLogs(now: Date): void {
  if (cleaned) return;
  cleaned = true;
  const cutoff = now.getTime() - 14 * 86_400_000;
  for (const name of fs.readdirSync(logDirectory)) {
    if (!/^app-\d{4}-\d{2}-\d{2}\.log$/.test(name)) continue;
    const file = path.join(logDirectory, name);
    if (fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
  }
}

export function writeLog(
  level: "info" | "warn" | "error",
  message: string,
  metadata: Record<string, unknown> = {}
): void {
  const now = new Date();
  cleanupOldLogs(now);
  const file = path.join(logDirectory, `app-${now.toISOString().slice(0, 10)}.log`);
  const safeMetadata = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => !["password", "cookie", "token", "note", "authorization"].includes(key.toLowerCase()))
  );
  fs.appendFileSync(file, `${JSON.stringify({ time: now.toISOString(), level, message, ...safeMetadata })}\n`, "utf8");
}
