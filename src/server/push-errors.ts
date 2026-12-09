// Only expose documented provider reason codes, never endpoints, keys or raw bodies.
const providerReasons = new Set([
  "BadTtl", "BadUrgency", "BadWebPushRequest", "BadWebPushTopic", "VapidPkHashMismatch",
  "IdleTimeout", "BadAuthorizationHeader", "BadJwtToken", "BadVapidPublicKey", "BadPath",
  "MethodNotAllowed", "PayloadTooLarge", "TooManyRequests", "InternalServerError",
  "ServiceUnavailable", "Shutdown", "Unregistered"
]);

export class PushNotificationError extends Error {
  constructor(message: string, readonly code: string, readonly statusCode = 502) {
    super(message);
    this.name = "PushNotificationError";
  }
}

export function pushFailureDetails(error: unknown): { providerStatus: number; reason: string } {
  const source = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const status = Number(source.statusCode);
  const providerStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status : 0;
  let reason = "UnknownPushError";
  try {
    const body = typeof source.body === "string" ? JSON.parse(source.body) as { reason?: unknown } : null;
    if (typeof body?.reason === "string" && providerReasons.has(body.reason)) reason = body.reason;
  } catch { /* A proxy may return HTML; do not reflect it into the UI or logs. */ }
  if (reason === "UnknownPushError" && ["ETIMEDOUT", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(String(source.code))) {
    reason = String(source.code);
  }
  if (reason === "UnknownPushError" && error instanceof Error && error.message === "Socket timeout") reason = "ETIMEDOUT";
  return { providerStatus, reason };
}

export function pushFailureForUser(error: unknown): PushNotificationError {
  const { providerStatus, reason } = pushFailureDetails(error);
  const diagnostic = providerStatus ? `HTTP ${providerStatus} / ${reason}` : reason;
  if (providerStatus === 404 || providerStatus === 410) {
    return new PushNotificationError("手机通知订阅已失效，需要重新登记通知；日程数据不受影响。", "PUSH_SUBSCRIPTION_EXPIRED", 409);
  }
  if (providerStatus === 401 || providerStatus === 403) {
    return new PushNotificationError(`推送服务拒绝了服务器的身份验证（${diagnostic}）。需要检查服务器推送配置，不是手机通知权限的问题。`, "PUSH_AUTH_FAILED");
  }
  if (providerStatus === 429) {
    return new PushNotificationError("测试发送过于频繁，请稍后再试，不要连续点击。", "PUSH_RATE_LIMITED", 429);
  }
  if (!providerStatus) {
    return new PushNotificationError(`服务器连接推送服务失败（${reason}），请检查服务器网络后重试。`, "PUSH_UNREACHABLE");
  }
  return new PushNotificationError(`推送服务没有接受测试通知（${diagnostic}），请检查服务器日志。`, "PUSH_REJECTED");
}
