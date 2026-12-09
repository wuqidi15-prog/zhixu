import { useState } from "react";
import { ArchiveRestore, Bell, Download, X } from "lucide-react";
import type { SessionInfo } from "../shared/types";
import { chinaHolidayCalendarUpdateYear, LATEST_CHINA_HOLIDAY_CALENDAR_YEAR } from "../shared/china-holiday-calendar";
import { createBackupNow, logout, subscribePush, testPush } from "./api";
import { clearLocalData } from "./db";
import { APP_NAME } from "../shared/branding";
import { setThemePreference, type ThemePreference } from "./theme";

type SettingsMessage = { text: string; kind: "error" | "success" | "info" };

function SettingsFeedback({ message }: { message: SettingsMessage | null }) {
  if (!message) return null;
  return <p className={`settings-message is-${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>
    {message.kind === "error" && <strong>操作失败：</strong>}{message.text}
  </p>;
}

export function SettingsDialog({ session, onClose, onLoggedOut }: { session: SessionInfo; onClose: () => void; onLoggedOut: () => void }) {
  const [message, setMessage] = useState<SettingsMessage | null>(null);
  const [notificationMessage, setNotificationMessage] = useState<SettingsMessage | null>(null);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [subscriptionId, setSubscriptionId] = useState(localStorage.getItem("my-checklist-push-id") ?? "");
  const [theme, setTheme] = useState<ThemePreference>((localStorage.getItem("my-checklist-theme") as ThemePreference | null) ?? "system");
  const holidayUpdateYear = chinaHolidayCalendarUpdateYear();

  function applyTheme(value: ThemePreference) {
    setTheme(value);
    setThemePreference(value);
  }

  async function enablePush() {
    if (notificationBusy) return;
    if (!session.vapidPublicKey) return setNotificationMessage({ kind: "error", text: "服务器尚未配置通知，或当前处于离线状态；请连接服务器后重试" });
    setNotificationBusy(true);
    setNotificationMessage({ kind: "info", text: "正在登记本机通知，请在弹出的权限窗口中选择允许…" });
    try {
      const id = await subscribePush(session.vapidPublicKey);
      localStorage.setItem("my-checklist-push-id", id);
      setSubscriptionId(id);
      setNotificationMessage({ kind: "success", text: "本机通知已登记。请发送测试，再到任务的“日期与提醒”中选择“提前 5 分钟”" });
    } catch (error) {
      setNotificationMessage({ kind: "error", text: error instanceof Error ? error.message : "通知开启失败" });
    } finally {
      setNotificationBusy(false);
    }
  }

  async function sendNotificationTest() {
    if (notificationBusy) return;
    setNotificationBusy(true);
    setNotificationMessage({ kind: "info", text: "正在发送测试通知…" });
    try {
      await testPush(subscriptionId);
      setNotificationMessage({ kind: "success", text: "测试通知已提交，请检查手机锁屏或通知中心。未收到时请检查系统通知权限、横幅与专注模式" });
    } catch (error) {
      setNotificationMessage({ kind: "error", text: error instanceof Error ? error.message : "测试通知发送失败" });
    } finally {
      setNotificationBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section className="modal-card settings-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <header><div><p className="eyebrow">LOCAL CONTROL</p><h2>设置与数据</h2></div><button onClick={onClose}><X /></button></header>
        <div className="settings-section">
          <h3>外观</h3>
          <div className="segmented">
            {(["system", "light", "dark"] as ThemePreference[]).map((value) => <button className={theme === value ? "active" : ""} key={value} onClick={() => applyTheme(value)}>{value === "system" ? "跟随系统" : value === "light" ? "浅色" : "深色"}</button>)}
          </div>
        </div>
        <div className="settings-section">
          <h3>任务提醒</h3>
          <p>iPhone 需先将“{APP_NAME}”添加到主屏幕，再点击开启通知。</p>
          <p>开启后，在任务的“日期与提醒”中选择“提前 5 分钟”：例如 9:00 的任务，会在 8:55 左右推送。手机无需一直打开应用；服务器需开机联网，任务需提前同步。全天任务按上午 9:00 计算。</p>
          <div className="button-row">
            <button disabled={notificationBusy} onClick={enablePush}><Bell size={17} />{notificationBusy ? "处理中…" : "开启通知"}</button>
            {subscriptionId && <button disabled={notificationBusy} onClick={sendNotificationTest}>发送测试</button>}
          </div>
          <SettingsFeedback message={notificationMessage} />
        </div>
        <div className="settings-section">
          <h3>节假日日历</h3>
          <p className={holidayUpdateYear ? "settings-maintenance-warning" : undefined}>
            {holidayUpdateYear
              ? `需要录入 ${holidayUpdateYear} 年国务院节假日安排，避免“休/班”角标缺失。`
              : `法定节假日数据已维护至 ${LATEST_CHINA_HOLIDAY_CALENDAR_YEAR} 年。`}
          </p>
        </div>
        <div className="settings-section">
          <h3>导出与备份</h3>
          <div className="button-row">
            <a className="button-link" href="/api/v1/exports/json"><Download size={17} />JSON</a>
            <a className="button-link" href="/api/v1/exports/csv"><Download size={17} />CSV 压缩包</a>
            <button onClick={() => void createBackupNow().then((backup) => setMessage({ kind: "success", text: `已创建 ${backup.name}` })).catch((error) => setMessage({ kind: "error", text: error instanceof Error ? error.message : "备份失败" }))}><ArchiveRestore size={17} />立即备份</button>
          </div>
        </div>
        <SettingsFeedback message={message} />
        <footer>
          <span>已登录：{session.username}</span>
          <button className="danger-button" onClick={async () => { await logout(); await clearLocalData(); onLoggedOut(); }}>退出登录</button>
        </footer>
      </section>
    </div>
  );
}
