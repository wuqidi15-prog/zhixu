// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../src/shared/types";

const mocks = vi.hoisted(() => ({ subscribePush: vi.fn(), testPush: vi.fn(), backup: vi.fn() }));
vi.mock("../src/client/api", () => ({ ...mocks, createBackupNow: mocks.backup, logout: vi.fn() }));
vi.mock("../src/client/db", () => ({ clearLocalData: vi.fn() }));
vi.mock("../src/client/theme", () => ({ setThemePreference: vi.fn() }));
import { SettingsDialog } from "../src/client/settings-dialog";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
const session = { authenticated: true, setupRequired: false, username: "test", vapidPublicKey: "test-key" } as SessionInfo;
beforeEach(() => { vi.resetAllMocks(); localStorage.setItem("my-checklist-push-id", "test-id"); });
afterEach(() => { if (root) act(() => root.unmount()); document.body.replaceChildren(); localStorage.clear(); });
function render(publicKey: string | undefined = "test-key") {
  const container = document.createElement("div"); document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<SettingsDialog session={{ ...session, vapidPublicKey: publicKey }} onClose={() => {}} onLoggedOut={() => {}} />));
}
async function click(text: string) {
  const button = Array.from(document.querySelectorAll("button")).find(el => el.textContent === text)!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
}

describe("设置页通知反馈", () => {
  it("发送失败在按钮所在区域用 error 样式和 alert 明确提示", async () => {
    mocks.testPush.mockRejectedValue(new Error("推送身份验证失败")); render();
    await click("发送测试");
    const feedback = document.querySelector('[role="alert"]')!;
    expect(feedback.classList.contains("is-error")).toBe(true);
    expect(feedback.textContent).toContain("操作失败：推送身份验证失败");
    expect(feedback.closest(".settings-section")?.querySelector("h3")?.textContent).toBe("任务提醒");
    expect(document.querySelector("button[disabled]")).toBeNull();
  });
  it("成功使用 success 样式，不把已提交说成手机已收到", async () => {
    mocks.testPush.mockResolvedValue(undefined); render(); await click("发送测试");
    expect(document.querySelector(".settings-message.is-success")?.textContent).toContain("已提交");
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
  it("发送中的反馈立即显示，结束后替换为红色错误", async () => {
    let reject!: (error: Error) => void;
    mocks.testPush.mockReturnValue(new Promise((_resolve, no) => { reject = no; })); render();
    await click("发送测试");
    expect(document.querySelector(".settings-message.is-info")?.textContent).toContain("正在发送");
    await act(async () => reject(new Error("连接服务器超时")));
    expect(document.querySelector(".settings-message.is-error")?.textContent).toContain("超时");
    expect(document.querySelector(".settings-message.is-info")).toBeNull();
  });
  it("开启权限失败和备份失败也不能用普通紫色提示", async () => {
    mocks.subscribePush.mockRejectedValue(new Error("权限未开启")); mocks.backup.mockRejectedValue(new Error("备份失败"));
    render(); await click("开启通知"); await click("立即备份");
    expect(document.querySelectorAll(".settings-message.is-error")).toHaveLength(2);
  });
  it("缺少推送配置时就地报错且不发请求", async () => {
    render(""); await click("开启通知");
    expect(document.querySelector(".settings-message.is-error")?.textContent).toContain("尚未配置");
    expect(mocks.subscribePush).not.toHaveBeenCalled();
  });
});
