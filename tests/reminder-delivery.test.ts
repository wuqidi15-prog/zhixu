import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../src/shared/types";

// No real database, push endpoint, or VAPID keys are used by these tests.
const mocks = vi.hoisted(() => ({
  send: vi.fn(), tasks: [] as Task[], deliveries: new Map<string, unknown>(), audit: vi.fn(),
  subscriptions: [{ id: "phone", endpoint: "https://push.example.test/phone", p256dh: "test", auth: "test" }]
}));
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification: mocks.send } }));
vi.mock("../src/server/logger.js", () => ({ writeLog: vi.fn() }));
vi.mock("../src/server/config.js", () => ({ config: { vapidPublicKey: "test", vapidPrivateKey: "test", vapidSubject: "mailto:test@example.test", appOrigin: "https://app.example.test" } }));
vi.mock("../src/server/db.js", () => ({
  addAudit: mocks.audit,
  listEntities: () => mocks.tasks.filter(task => !task.deletedAt).map(data => ({ data })),
  db: { prepare: (sql: string) => {
    if (sql.startsWith("SELECT id, endpoint")) return { all: () => mocks.subscriptions };
    if (sql.startsWith("SELECT endpoint, p256dh")) return { get: (id: string) => mocks.subscriptions.find(item => item.id === id) };
    if (sql.startsWith("SELECT 1 FROM notification_deliveries")) return { get: (key: string) => mocks.deliveries.get(key) };
    if (sql.includes("INSERT INTO notification_deliveries")) return { run: (key: string, ...values: unknown[]) => mocks.deliveries.set(key, values) };
    throw new Error(`Unexpected SQL: ${sql}`);
  } }
}));
import { scanAndSendReminders, sendTestNotification } from "../src/server/notifications";

function timedTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "nine-am", title: "9点的测试事项", note: "", listId: "list", parentId: null, groupId: null, tagIds: [],
    status: "active", priority: 0, pinned: false, allDay: false, date: null,
    startAt: "2026-09-27T09:00:00+08:00", endAt: "2026-09-27T10:00:00+08:00", timezone: "Asia/Shanghai",
    completedAt: null, sortOrder: 0, reminder: { offsetMinutes: 5 }, recurrence: null, seriesId: null,
    createdAt: "2026-09-26T00:00:00Z", updatedAt: "2026-09-26T00:00:00Z", version: 1, deletedAt: null,
    ...overrides
  };
}
beforeEach(() => { mocks.tasks.length = 0; mocks.deliveries.clear(); mocks.send.mockReset().mockResolvedValue({ statusCode: 201 }); mocks.audit.mockClear(); });

describe("提前五分钟的服务器提醒", () => {
  it("9:00事项在8:55发送，之前不发；后续扫描不重复", async () => {
    mocks.tasks.push(timedTask());
    await scanAndSendReminders(new Date("2026-09-27T08:54:59+08:00"));
    expect(mocks.send).not.toHaveBeenCalled();
    await scanAndSendReminders(new Date("2026-09-27T08:55:00+08:00"));
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.send.mock.calls[0][1])).toMatchObject({ title: "9点的测试事项", url: "https://app.example.test/?task=nine-am" });
    await scanAndSendReminders(new Date("2026-09-27T08:56:00+08:00"));
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it.each([{ status: "completed" }, { deletedAt: "2026-09-26T01:00:00Z" }, { reminder: null }])("跳过已完成、已删除和不提醒的任务 %j", async (override) => {
    mocks.tasks.push(timedTask(override as Partial<Task>));
    await scanAndSendReminders(new Date("2026-09-27T08:55:00+08:00"));
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("跨午夜的提前提醒按准确日期计算", async () => {
    mocks.tasks.push(timedTask({ startAt: "2026-09-27T00:02:00+08:00" }));
    await scanAndSendReminders(new Date("2026-09-26T23:57:00+08:00"));
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
  it("全天任务以其所在时区上午9点为基准", async () => {
    mocks.tasks.push(timedTask({ allDay: true, date: "2026-09-27", startAt: null, endAt: null }));
    await scanAndSendReminders(new Date("2026-09-27T08:55:00+08:00"));
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});

describe("测试通知的错误传递", () => {
  it("苹果拒绝身份验证时保留具体错误码，不谎报发送成功", async () => {
    mocks.send.mockRejectedValue({ statusCode: 403, body: '{"reason":"BadJwtToken"}' });
    await expect(sendTestNotification("phone")).rejects.toMatchObject({ code: "PUSH_AUTH_FAILED", statusCode: 502 });
  });
  it("未找到订阅时不调用推送接口", async () => {
    await expect(sendTestNotification("missing")).rejects.toMatchObject({ code: "PUSH_SUBSCRIPTION_MISSING" });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("测试通知有八秒超时且只短暂保留，不会积压很久后突然出现", async () => {
    await sendTestNotification("phone");
    expect(JSON.parse(mocks.send.mock.calls[0][1])).toMatchObject({ title: "知序" });
    expect(mocks.send).toHaveBeenCalledWith(expect.any(Object), expect.any(String), { timeout: 8000, TTL: 60, urgency: "high" });
  });
});
