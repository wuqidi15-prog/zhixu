import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import webPush from "web-push";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envPath = path.join(projectRoot, ".env");
if (fs.existsSync(envPath)) {
  console.log(".env 已存在，未覆盖。");
  process.exit(0);
}

const originArgument = process.argv.find((value) => value.startsWith("--origin="));
const origin = originArgument?.slice("--origin=".length) || "http://localhost:8787";
const keys = webPush.generateVAPIDKeys();
const lines = [
  "NODE_ENV=production",
  "PORT=8787",
  "HOST=127.0.0.1",
  "DATA_DIR=./data",
  "LOG_DIR=./logs",
  `APP_ORIGIN=${origin}`,
  `SESSION_SECRET=${crypto.randomBytes(48).toString("base64url")}`,
  `VAPID_PUBLIC_KEY=${keys.publicKey}`,
  `VAPID_PRIVATE_KEY=${keys.privateKey}`,
  // Apple rejects local placeholder identities. Prefer this deployment's HTTPS URL.
  `VAPID_SUBJECT=${origin.startsWith("https://") ? new URL(origin).origin : "mailto:local@my-checklist.invalid"}`,
  ""
];
fs.writeFileSync(envPath, lines.join("\n"), { encoding: "utf8", flag: "wx" });
console.log(`已生成 ${envPath}`);
