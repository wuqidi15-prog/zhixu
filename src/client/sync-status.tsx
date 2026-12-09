import { format, isSameDay, isSameYear, isValid } from "date-fns";

type SyncState = "offline" | "syncing" | "synced";

export function SyncStatus({ lastSuccess, pending, hasConflict, offline, state }: {
  lastSuccess?: string;
  pending: number;
  hasConflict: boolean;
  offline: boolean;
  state: SyncState;
}) {
  const date = new Date(lastSuccess ?? "");
  const now = new Date();
  const stamp = isValid(date) ? format(date, isSameDay(date, now) ? "HH:mm"
    : isSameYear(date, now) ? "M/d HH:mm" : "yyyy/M/d HH:mm") : null;
  const last = stamp ? `上次同步 ${stamp}` : "尚未成功同步";
  const failed = !offline && state === "offline";
  const status = offline ? "离线可用" : failed ? "同步失败" : state === "syncing" ? "同步中" : "";
  const queue = pending ? `${hasConflict ? "待同步" : "待上传"} ${pending} 条` : "";
  const detail = [status, queue].filter(Boolean).join(" · ");
  const color = failed ? "error" : pending ? "pending" : offline || (!stamp && !detail) ? "offline" : state;
  return <span className={`sync-pill ${color}`} title={isValid(date) ? `本机上次成功同步：${format(date, "yyyy-MM-dd HH:mm:ss")}` : last}>
    <span>{last}</span>
    {detail && <><span className="sync-separator"> · </span><span>{detail}</span></>}
  </span>;
}
