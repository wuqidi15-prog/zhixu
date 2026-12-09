import { describe, expect, it } from "vitest";
import { pushFailureDetails, pushFailureForUser } from "../src/server/push-errors";

describe("推送服务错误提示", () => {
  it("说明苹果身份验证失败，而不是让用户反复开权限", () => {
    const error = { statusCode: 403, body: JSON.stringify({ reason: "BadJwtToken" }) };
    expect(pushFailureDetails(error)).toEqual({ providerStatus: 403, reason: "BadJwtToken" });
    expect(pushFailureForUser(error)).toMatchObject({ code: "PUSH_AUTH_FAILED", statusCode: 502 });
    expect(pushFailureForUser(error).message).toContain("不是手机通知权限的问题");
  });
  it.each([404, 410])("订阅失效 %s 时提示重新登记", (statusCode) => {
    expect(pushFailureForUser({ statusCode })).toMatchObject({ code: "PUSH_SUBSCRIPTION_EXPIRED", statusCode: 409 });
  });
  it("不反射可能含有订阅地址和密钥的错误响应", () => {
    const error = { statusCode: 500, body: '{"reason":"https://example.test/private-subscription"}' };
    expect(pushFailureDetails(error).reason).toBe("UnknownPushError");
    expect(pushFailureForUser(error).message).not.toContain("private-subscription");
    expect(pushFailureDetails({ statusCode: 502, body: "<html>private token</html>" }).reason).toBe("UnknownPushError");
  });
  it("限流与连接超时有各自提示", () => {
    expect(pushFailureForUser({ statusCode: 429 }).code).toBe("PUSH_RATE_LIMITED");
    expect(pushFailureForUser(new Error("Socket timeout")).message).toContain("ETIMEDOUT");
    expect(pushFailureForUser({ code: "ENOTFOUND" }).code).toBe("PUSH_UNREACHABLE");
  });
});
