import crypto from "node:crypto";
import webPush from "web-push";
import { fromZonedTime } from "date-fns-tz";
import { noteToPlainText } from "../shared/note.js";
import { incompleteCalendarTaskCountForToday } from "../shared/badge.js";
import type { Task } from "../shared/types.js";
import { APP_NAME } from "../shared/branding.js";
import { config } from "./config.js";
import { addAudit, db, listEntities } from "./db.js";
import { writeLog } from "./logger.js";
import { PushNotificationError, pushFailureDetails, pushFailureForUser } from "./push-errors.js";

if (config.vapidPublicKey && config.vapidPrivateKey) {
  webPush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
}

function reminderTime(task: Task): Date | null {
  let scheduled: Date | null = null;
  if (task.allDay && task.date) {
    scheduled = fromZonedTime(`${task.date} 09:00:00`, task.timezone || "Asia/Shanghai");
  } else if (task.startAt) {
    scheduled = new Date(task.startAt);
  }
  if (!scheduled || !task.reminder) return null;
  return new Date(scheduled.getTime() - task.reminder.offsetMinutes * 60_000);
}

export async function scanAndSendReminders(now = new Date()): Promise<void> {
  if (!config.vapidPublicKey || !config.vapidPrivateKey) return;
  const subscriptions = db.prepare(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions"
  ).all() as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>;
  if (!subscriptions.length) return;

  const allTasks = listEntities("task").map((row) => row.data as unknown as Task);
  const badgeCount = incompleteCalendarTaskCountForToday(allTasks, now);
  const tasks = allTasks
    .filter((task) => task.status === "active" && task.reminder);
  for (const task of tasks) {
    const remindAt = reminderTime(task);
    if (!remindAt) continue;
    const age = now.getTime() - remindAt.getTime();
    if (age < 0 || age > 24 * 60 * 60_000) continue;
    const deliveryKey = `${task.id}:${task.version}:${remindAt.toISOString()}`;
    if (db.prepare("SELECT 1 FROM notification_deliveries WHERE delivery_key = ?").get(deliveryKey)) continue;

    let delivered = 0;
    for (const subscription of subscriptions) {
      try {
        await webPush.sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth }
          },
          JSON.stringify({
            title: task.title,
            body: task.note ? noteToPlainText(task.note).slice(0, 100) : "任务提醒",
            url: `${config.appOrigin}/?task=${task.id}`,
            tag: `task-${task.id}`,
            badgeCount
          })
        );
        delivered += 1;
      } catch (error: unknown) {
        const statusCode = typeof error === "object" && error && "statusCode" in error
          ? Number((error as { statusCode: unknown }).statusCode)
          : 0;
        if (statusCode === 404 || statusCode === 410) {
          db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(subscription.id);
        }
      }
    }
    db.prepare(
      `INSERT INTO notification_deliveries(delivery_key, task_id, task_version, remind_at, status, sent_at, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      deliveryKey,
      task.id,
      task.version,
      remindAt.toISOString(),
      delivered ? "sent" : "failed",
      now.toISOString(),
      JSON.stringify({ delivered })
    );
    addAudit(delivered ? "reminder.sent" : "reminder.failed", "task", task.id, "system", { remindAt: remindAt.toISOString(), delivered });
  }
}

export async function sendTestNotification(subscriptionId: string): Promise<void> {
  if (!config.vapidPublicKey || !config.vapidPrivateKey) throw new PushNotificationError("服务器尚未配置通知密钥，请先配置服务器。", "PUSH_NOT_CONFIGURED", 503);
  const subscription = db.prepare(
    "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE id = ?"
  ).get(subscriptionId) as { endpoint: string; p256dh: string; auth: string } | undefined;
  if (!subscription) throw new PushNotificationError("找不到本机的通知登记，请先点击“开启通知”。", "PUSH_SUBSCRIPTION_MISSING", 409);
  try {
    await webPush.sendNotification(
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    JSON.stringify({
      title: APP_NAME,
      body: "通知已配置成功",
      url: "/",
      badgeCount: incompleteCalendarTaskCountForToday(
        listEntities("task").map((row) => row.data as unknown as Task)
      )
    }),
    { timeout: 8_000, TTL: 60, urgency: "high" }
    );
    writeLog("info", "push test accepted", { providerHost: new URL(subscription.endpoint).hostname });
  } catch (error) {
    writeLog("error", "push test failed", { providerHost: new URL(subscription.endpoint).hostname, ...pushFailureDetails(error) });
    throw pushFailureForUser(error);
  }
}

export function savePushSubscription(
  deviceId: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } }
): string {
  const now = new Date().toISOString();
  const existing = db.prepare("SELECT id FROM push_subscriptions WHERE endpoint = ?")
    .get(subscription.endpoint) as { id: string } | undefined;
  const id = existing?.id ?? crypto.randomUUID();
  db.prepare(
    `INSERT INTO push_subscriptions(id, endpoint, p256dh, auth, device_id, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       device_id = excluded.device_id,
       last_seen_at = excluded.last_seen_at`
  ).run(id, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, deviceId, now, now);
  return id;
}
