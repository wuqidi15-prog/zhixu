// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clientDb } from "../src/client/db";
import { getSession, HttpApiError, isSessionApiError, syncNow } from "../src/client/api";

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await clientDb.entities.clear();
  await clientDb.outbox.clear();
  await clientDb.conflicts.clear();
  await clientDb.meta.clear();
  localStorage.clear();
  sessionStorage.clear();
});

describe("session request timeout", () => {
  it("falls back instead of hanging when the private server cannot be reached", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    })));

    const assertion = expect(getSession()).rejects.toThrow("连接服务器超时");
    await vi.advanceTimersByTimeAsync(4_000);
    await assertion;
  });

  it("aborts a stalled synchronization request and releases the sync lock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    let markStarted!: () => void;
    const requestStarted = new Promise<void>(resolve => { markStarted = resolve; });
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      markStarted();
    })));

    const assertion = expect(syncNow()).rejects.toThrow("连接服务器超时");
    // The request timeout starts after the IndexedDB cursor read finishes.
    await requestStarted;
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({
      changes: [],
      cursor: 0,
      hasMore: false
    }), { status: 200, headers: { "Content-Type": "application/json" } }))));
    await expect(syncNow()).resolves.toBeUndefined();
  });

  it("recognizes expired sessions so the app can reopen the login screen", () => {
    expect(isSessionApiError(new HttpApiError("请先登录", 401, "AUTH_REQUIRED"))).toBe(true);
    expect(isSessionApiError(new HttpApiError("安全令牌无效", 403, "CSRF_INVALID"))).toBe(true);
    expect(isSessionApiError(new HttpApiError("服务器错误", 500))).toBe(false);
  });
});
