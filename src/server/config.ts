import path from "node:path";

function integer(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function sessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32) return process.env.SESSION_SECRET;
  if (process.env.NODE_ENV === "production") {
    throw new Error("生产环境必须配置至少 32 位的 SESSION_SECRET");
  }
  return "development-only-change-me";
}

export const config = {
  host: process.env.HOST ?? "127.0.0.1",
  port: integer(process.env.PORT, 8787),
  dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
  appOrigin: process.env.APP_ORIGIN ?? "http://localhost:8787",
  sessionSecret: sessionSecret(),
  sessionDays: 30,
  trashDays: 7,
  backupCount: 14,
  attachmentLimit: 20 * 1024 * 1024,
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY ?? "",
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY ?? "",
  vapidSubject: process.env.VAPID_SUBJECT ?? "mailto:local@example.com",
  production: process.env.NODE_ENV === "production"
};
