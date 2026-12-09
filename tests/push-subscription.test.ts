// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribePush } from "../src/client/api";

const subscription = { toJSON: () => ({ endpoint: "https://push.example.test/device", keys: { p256dh: "test", auth: "test" } }) };
const publicKey = "AQID";
let permission: ReturnType<typeof vi.fn>;
let getSubscription: ReturnType<typeof vi.fn>;
let subscribe: ReturnType<typeof vi.fn>;
let worker: { ready: Promise<unknown> };

beforeEach(() => {
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PushManager", class {});
  permission = vi.fn().mockResolvedValue("granted");
  vi.stubGlobal("Notification", { requestPermission: permission });
  getSubscription = vi.fn().mockResolvedValue(null);
  subscribe = vi.fn().mockResolvedValue(subscription);
  worker = { ready: Promise.resolve({ pushManager: { getSubscription, subscribe } }) };
  vi.stubGlobal("navigator", { serviceWorker: worker, userAgent: "Chrome", platform: "Win32", maxTouchPoints: 0 });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "test-subscription" }), { status: 200 })));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("手机通知登记", () => {
  it("在等待 service worker 之前立即请求通知权限，保留按钮手势", async () => {
    const ready = worker.ready;
    let resolveReady!: (value: unknown) => void;
    worker.ready = new Promise(resolve => { resolveReady = resolve; });
    const registering = subscribePush(publicKey);
    expect(permission).toHaveBeenCalledTimes(1);
    resolveReady(await ready);
    await expect(registering).resolves.toBe("test-subscription");
    expect(subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: new Uint8Array([1, 2, 3]) });
  });
  it("复用已有的手机订阅，并重新登记到服务器", async () => {
    getSubscription.mockResolvedValue(subscription);
    await expect(subscribePush(publicKey)).resolves.toBe("test-subscription");
    expect(subscribe).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("拒绝权限时给出系统设置提示，不登记订阅", async () => {
    permission.mockResolvedValue("denied");
    await expect(subscribePush(publicKey)).rejects.toThrow("手机系统的通知设置");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("非安全地址给出 HTTPS 提示", async () => {
    vi.stubGlobal("isSecureContext", false);
    await expect(subscribePush(publicKey)).rejects.toThrow("HTTPS");
    expect(permission).not.toHaveBeenCalled();
  });
  it("iPhone 普通浏览器提示从主屏幕打开", async () => {
    vi.stubGlobal("navigator", { serviceWorker: worker, userAgent: "iPhone", standalone: false });
    await expect(subscribePush(publicKey)).rejects.toThrow("主屏幕");
    expect(permission).not.toHaveBeenCalled();
  });
  it("iPhone 主屏幕应用可以登记通知", async () => {
    vi.stubGlobal("navigator", { serviceWorker: worker, userAgent: "iPhone", standalone: true });
    await expect(subscribePush(publicKey)).resolves.toBe("test-subscription");
  });
  it("不支持的浏览器给出明确说明", async () => {
    vi.stubGlobal("navigator", { userAgent: "old-browser" });
    await expect(subscribePush(publicKey)).rejects.toThrow("不支持");
  });
  it("服务组件未就绪不会无限等待", async () => {
    vi.useFakeTimers();
    worker.ready = new Promise(() => {});
    const assertion = expect(subscribePush(publicKey)).rejects.toThrow("还未就绪");
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(fetch).not.toHaveBeenCalled();
  });
});
