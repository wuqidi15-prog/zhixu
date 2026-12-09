import { Fragment, forwardRef, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useLiveQuery } from "dexie-react-hooks";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin from "@fullcalendar/interaction";
import type { DateSelectArg, EventContentArg, EventDropArg } from "@fullcalendar/core";
import type { DateClickArg } from "@fullcalendar/interaction";
import zhCnLocale from "@fullcalendar/core/locales/zh-cn";
import {
  ArchiveRestore,
  Bell,
  Bold,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock3,
  CornerDownRight,
  Eraser,
  Flag,
  GripVertical,
  Heading2,
  Highlighter,
  ImagePlus,
  IndentIncrease,
  IndentDecrease,
  Inbox,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  MoreHorizontal,
  Moon,
  Pencil,
  Pin,
  Plus,
  Repeat2,
  RemoveFormatting,
  RefreshCw,
  Search,
  Settings,
  Square,
  SquareCheckBig,
  Strikethrough,
  SunMedium,
  Sunrise,
  Tag as TagIcon,
  Trash2,
  Underline,
  Undo2,
  X
} from "lucide-react";
import {
  addMonths,
  addDays,
  format,
  isAfter,
  isBefore,
  isSameDay,
  isSameMonth,
  parseISO,
  startOfDay,
  startOfMonth
} from "date-fns";
import type {
  Attachment,
  EntityType,
  Priority,
  Tag,
  Task,
  TaskGroup,
  TaskList
} from "../shared/types";
import { INBOX_ID, createBaseEntity } from "../shared/types";
import { APP_NAME, BRAND_TAGLINE } from "../shared/branding";
import { RICH_NOTE_PREFIX, noteToPlainText, splitMarkdownBoldText } from "../shared/note";
import { canRestoreTrashTask, selectTrashTasks, trashTaskDate, trashTaskNote } from "./trash-utils";
import { incompleteCalendarTaskCountForToday } from "../shared/badge";
import { describeChinaCalendarDay, getChinaCalendarDayInfo, type ChinaCalendarDayInfo } from "../shared/china-holiday-calendar";
import {
  convertTypedOrderedListAtSelection,
  handleChecklistEnterAtSelection,
  handleListBackspaceAtSelection,
  indentRichNoteAtSelection,
  insertListOnContinuationLineAtSelection,
  insertOrderedListBeforeFollowingAtSelection,
  cleanupIndentTransaction,
  richNoteListStateAtSelection,
  toggleChecklistAtSelection,
  toggleListAtSelection,
  type RichNoteListState
} from "./rich-note-input";
import {
  LAST_SUCCESSFUL_SYNC_META_ID,
  deleteAttachment,
  getAttachments,
  prepareOfficeAttachment,
  getSession,
  isSessionApiError,
  login,
  resolveConflict,
  setupAccount,
  subscribeSyncEvents,
  syncNow,
  uploadAttachment
} from "./api";
import { SyncStatus } from "./sync-status";
import { normalizeNoteClipboardHtml } from "./rich-note-clipboard";
import { NOTE_HIGHLIGHTS, noteHighlightColor, type NoteHighlightColor } from "./note-highlight";
import { attachmentSizeLabel, clipboardImageFile, documentAttachmentKind, isPreviewImage, isPreviewImageType, pdfPreviewHref, TASK_ATTACHMENT_ACCEPT, taskAttachmentError } from "./attachment-utils";
import { inlineFileAttachmentIds, insertInlineFileAtRange, sanitizeInlineFileCard } from "./inline-file-card";
import {
  defaultCollapsedBoardTaskIds,
  makeSubtask,
  makeTask,
  moveBoardTaskUpdates,
  nestBoardTaskUpdates,
  reorderBoardTasks,
  reorderSiblingSubtasks,
  tasksToNamedGroup,
  tasksToUngroupAfterGroupDelete,
  visiblePriority
} from "./board-task-utils";
import { useBoardDrag } from "./use-board-drag";
import { useCalendarReorder } from "./use-calendar-reorder";
import {
  addMinutesToClock,
  calendarScheduleLabel,
  calendarTasksForDisplay,
  calendarWheelCarryPixels,
  compareCalendarTasks,
  localDateTime,
  monthCalendarDays,
  mobileMonthSwipeOffset,
  mobilePullToSyncDistance,
  roundedCurrentTime,
  showMobileCalendarMarkers,
  taskDay,
  todayKey,
  toIso,
  updateAppBadge
} from "./calendar-utils";
import { displayListColor, displayTagColor } from "./display-colors";
import { SettingsDialog } from "./settings-dialog";
import { reminderOptions } from "./reminder-options";
import { setThemePreference, ThemeQuickToggle, type ThemePreference } from "./theme";

import {
  clientDb,
  forgetOfflineSession,
  listLocalEntities,
  queuePurge,
  rememberOfflineSession
} from "./db";
import { clearUndoHistory, markAttachmentDeletedForUndo, performUserAction, registerUndoPreparation, type UserMutation } from "./action-history";
import { UndoControls } from "./undo-controls";
import { createOfflineClientSession, type ClientSessionInfo } from "./offline-session";

type View =
  | { kind: "smart"; id: "inbox" | "completed" | "trash" }
  | { kind: "list"; id: string }
  | { kind: "tag"; id: string }
  | { kind: "calendar"; id: "calendar" };

const priorityLabels = ["无", "低", "低", "高"] as const;
const priorityOptions = [
  { value: 0, label: "无" },
  { value: 1, label: "低" },
  { value: 3, label: "高" }
] satisfies Array<{ value: Priority; label: string }>;
const priorityColors = ["#a0a5b0", "#a0a5b0", "#a0a5b0", "#dc5b5b"];
const DESKTOP_SERVER_RETRY_INTERVAL_MS = 2_000;

async function saveEntity<T extends { id: string; version: number; createdAt: string; updatedAt: string }>(
  type: EntityType,
  entity: T,
  baseEntity?: Record<string, unknown>
): Promise<void> {
  await performUserAction([{ action: "upsert", type, entity, options: { baseEntity } }]);
  void syncNow().catch(() => undefined);
}

async function queueDelete(type: EntityType, id: string): Promise<void> {
  await performUserAction([{ action: "delete", type, id }]);
}

async function queueRestore(type: EntityType, entity: Task): Promise<void> {
  await performUserAction([{ action: "restore", type, entity }]);
}

async function saveAction(label: string, mutations: UserMutation[]): Promise<void> {
  await performUserAction(mutations, label);
  void syncNow().catch(() => undefined);
}

function saveTaskBatch(label: string, tasks: Task[]): Promise<void> {
  return saveAction(label, tasks.map(entity => ({ action: "upsert", type: "task", entity })));
}

function AuthScreen({ session, onReady }: { session: ClientSessionInfo; onReady: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (session.setupRequired) await setupAccount(username, password);
      else await login(username, password);
      onReady();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  if (session.offlineAccessBlocked) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-mark"><img src="/icon-192.png?v=20261004-purple1" alt="" /></div>
          <p className="eyebrow">PRIVATE · DESKTOP</p>
          <h1>正在等待本地服务</h1>
          <p className="auth-copy">
            电脑端不会使用离线数据。请启动“{APP_NAME}”服务，连接成功后页面会自动继续。
          </p>
          <button className="primary-button" type="button" onClick={onReady}>立即重新检查</button>
          <p className="privacy-note">手机端仍可使用本机缓存的离线数据。</p>
        </section>
      </main>
    );
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark"><img src="/icon-192.png?v=20261004-purple1" alt="" /></div>
        <p className="eyebrow">PRIVATE · OFFLINE FIRST</p>
        <h1>{APP_NAME}</h1>
        <p className="brand-tagline auth-tagline">{BRAND_TAGLINE}</p>
        <p className="auth-copy">
          {session.setupRequired
            ? "第一次使用，请在这台电脑上创建唯一账户。密码至少 8 位。"
            : "登录你的私有任务空间。"}
        </p>
        <form onSubmit={submit}>
          <label>用户名<input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} /></label>
          <label>密码<input type="password" minLength={8} autoComplete={session.setupRequired ? "new-password" : "current-password"} value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <p className="form-error">{error}</p>}
          <button className="primary-button" disabled={busy}>{busy ? "请稍候…" : session.setupRequired ? "创建并进入" : "登录"}</button>
        </form>
        <p className="privacy-note">数据保存在你的电脑中，仅通过你的 Tailscale 私网访问。</p>
      </section>
    </main>
  );
}

function Sidebar({
  view,
  setView,
  lists,
  tags,
  onAddList,
  onAddTag,
  onManageList,
  onManageTag,
  onSettings
}: {
  view: View;
  setView: (view: View) => void;
  lists: TaskList[];
  tags: Tag[];
  onAddList: () => void;
  onAddTag: () => void;
  onManageList: (list: TaskList) => void;
  onManageTag: (tag: Tag) => void;
  onSettings: () => void;
}) {
  const smart = [
    ["completed", CheckCircle2, "已完成"],
    ["trash", Trash2, "回收站"]
  ] as const;
  return (
    <aside className="sidebar">
      <div className="brand-row">
        <div className="brand-mark small"><img src="/icon-192.png?v=20261004-purple1" alt="" /></div>
        <div className="brand-copy">
          <strong>{APP_NAME}</strong>
          <span className="brand-tagline">{BRAND_TAGLINE}</span>
        </div>
      </div>
      <nav>
        <button className={view.kind === "calendar" ? "active" : ""} onClick={() => setView({ kind: "calendar", id: "calendar" })}>
          <CalendarDays size={18} /><span>日历</span>
        </button>
        {smart.map(([id, Icon, label]) => (
          <button key={id} className={view.kind === "smart" && view.id === id ? "active" : ""} onClick={() => setView({ kind: "smart", id })}>
            <Icon size={18} /><span>{label}</span>
          </button>
        ))}
      </nav>
      <SidebarGroup title="清单" onAdd={onAddList}>
        {lists.filter((list) => !list.isInbox && !list.archived && !list.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder).map((list) => (
          <div className="sidebar-item" key={list.id}>
            <button className={view.kind === "list" && view.id === list.id ? "active" : ""} onClick={() => setView({ kind: "list", id: list.id })}>
              <span className="color-dot" style={{ background: displayListColor(list) }} /><span>{list.name}</span>
            </button>
            <button className="item-menu" aria-label={`管理清单 ${list.name}`} onClick={() => onManageList(list)}><MoreHorizontal size={15} /></button>
          </div>
        ))}
      </SidebarGroup>
      <SidebarGroup title="标签" onAdd={onAddTag}>
        {tags.filter((tag) => !tag.deletedAt).sort((a, b) => a.sortOrder - b.sortOrder).map((tag) => (
          <div className="sidebar-item" key={tag.id}>
            <button className={view.kind === "tag" && view.id === tag.id ? "active" : ""} onClick={() => setView({ kind: "tag", id: tag.id })}>
              <TagIcon size={15} style={{ color: displayTagColor(tag) }} /><span>{tag.name}</span>
            </button>
            <button className="item-menu" aria-label={`管理标签 ${tag.name}`} onClick={() => onManageTag(tag)}><MoreHorizontal size={15} /></button>
          </div>
        ))}
      </SidebarGroup>
      <button className="settings-link" onClick={onSettings}><Settings size={18} /><span>设置与数据</span></button>
    </aside>
  );
}

function SidebarGroup({ title, onAdd, children }: { title: string; onAdd: () => void; children: React.ReactNode }) {
  return (
    <section className="sidebar-group">
      <header><span>{title}</span><button aria-label={`添加${title}`} onClick={onAdd}><Plus size={15} /></button></header>
      <div>{children}</div>
    </section>
  );
}

function TaskRow({
  task,
  selected,
  onSelect,
  onContextMenu,
  onComplete,
  onMoveOrder,
  isTrash = false
}: {
  task: Task;
  selected: boolean;
  onSelect: () => void;
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onComplete: () => void;
  onMoveOrder: (sourceId: string, targetId: string) => void;
  isTrash?: boolean;
}) {
  const date = taskDay(task);
  return (
    <article
      className={`task-row ${selected ? "selected" : ""} ${task.status === "completed" ? "completed" : ""}`}
      draggable
      onDragStart={(event) => event.dataTransfer.setData("text/task-id", task.id)}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const source = event.dataTransfer.getData("text/task-id");
        if (source && source !== task.id) onMoveOrder(source, task.id);
      }}
      onClick={onSelect}
      onContextMenu={onContextMenu}
    >
      <button className="check-button" aria-label={task.status === "completed" ? "恢复任务" : "完成任务"} onClick={(event) => { event.stopPropagation(); onComplete(); }}>
        {isTrash ? <ArchiveRestore size={21} /> : task.status === "completed" ? <CheckCircle2 size={22} /> : <Circle size={22} style={{ color: priorityColors[task.priority] }} />}
      </button>
      <div className="task-main">
        <div className="task-title-line">{task.pinned && <Pin size={13} />}<span>{task.title}</span></div>
        <div className="task-meta">
          {date && <span className={isBefore(date, startOfDay(new Date())) && task.status === "active" ? "danger" : ""}>{task.allDay ? format(date, "M月d日") : format(date, "M月d日 HH:mm")}</span>}
          {task.note && <span>有备注</span>}
          {task.recurrence && <span>重复</span>}
        </div>
      </div>
      <ChevronRight size={16} className="row-chevron" />
    </article>
  );
}

function VirtualTaskList({
  tasks,
  selectedId,
  isTrash,
  onSelect,
  onTaskContextMenu,
  onComplete,
  onMoveOrder
}: {
  tasks: Task[];
  selectedId: string | null;
  isTrash: boolean;
  onSelect: (id: string) => void;
  onTaskContextMenu: (event: React.MouseEvent<HTMLElement>, task: Task) => void;
  onComplete: (task: Task) => void;
  onMoveOrder: (sourceId: string, targetId: string) => void;
}) {
  const containerRef = useRef<HTMLElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const itemHeight = 65;
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => setHeight(entries[0]?.contentRect.height ?? 600));
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);
  const virtualized = tasks.length > 150;
  const start = virtualized ? Math.max(0, Math.floor(scrollTop / itemHeight) - 8) : 0;
  const end = virtualized ? Math.min(tasks.length, Math.ceil((scrollTop + height) / itemHeight) + 8) : tasks.length;
  const visible = tasks.slice(start, end);
  return (
    <section className="task-list" ref={containerRef} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
      <div className={virtualized ? "virtual-list" : undefined} style={virtualized ? { height: tasks.length * itemHeight } : undefined}>
        {visible.map((task, offset) => {
          const index = start + offset;
          return (
            <div key={task.id} className={virtualized ? "virtual-row" : undefined} style={virtualized ? { transform: `translateY(${index * itemHeight}px)` } : undefined}>
              <TaskRow
                task={task}
                selected={selectedId === task.id}
                isTrash={isTrash}
                onSelect={() => onSelect(task.id)}
                onContextMenu={(event) => onTaskContextMenu(event, task)}
                onComplete={() => onComplete(task)}
                onMoveOrder={onMoveOrder}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

type CompletedDateFilter = "all" | "today" | "7days" | "30days";

function completedGroupLabel(key: string): string {
  if (key === "undated") return "无日期";
  const date = parseISO(key);
  const today = startOfDay(new Date());
  const todayKey = format(today, "yyyy-MM-dd");
  const yesterdayKey = format(addDays(today, -1), "yyyy-MM-dd");
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
  if (key === todayKey) return `今天 ${weekday}`;
  if (key === yesterdayKey) return `昨天 ${weekday}`;
  return `${format(date, "M月d日")} ${weekday}`;
}

function CompletedView({
  tasks,
  lists,
  selectedId,
  onSelect,
  onTaskContextMenu,
  onRestore
}: {
  tasks: Task[];
  lists: TaskList[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onTaskContextMenu: (event: React.MouseEvent<HTMLElement>, task: Task) => void;
  onRestore: (task: Task) => void;
}) {
  const [dateFilter, setDateFilter] = useState<CompletedDateFilter>("all");
  const [listFilter, setListFilter] = useState("all");
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const today = startOfDay(new Date());
  const activeLists = lists
    .filter((list) => !list.deletedAt && !list.archived && !list.isInbox)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const visible = tasks.filter((task) => {
    if (listFilter !== "all" && task.listId !== listFilter) return false;
    if (dateFilter === "all") return true;
    const date = taskDay(task);
    if (!date) return false;
    const dayOffset = Math.round((today.getTime() - startOfDay(date).getTime()) / 86_400_000);
    if (dateFilter === "today") return dayOffset === 0;
    if (dateFilter === "7days") return dayOffset >= 0 && dayOffset < 7;
    return dayOffset >= 0 && dayOffset < 30;
  });
  const grouped = visible.reduce<Array<{ key: string; tasks: Task[] }>>((groups, task) => {
    const date = taskDay(task);
    const key = date ? format(date, "yyyy-MM-dd") : "undated";
    const existing = groups.find((group) => group.key === key);
    if (existing) existing.tasks.push(task);
    else groups.push({ key, tasks: [task] });
    return groups;
  }, []);

  return (
    <section className="completed-surface" aria-label="已完成任务">
      <div className="completed-filters" aria-label="已完成筛选">
        <select aria-label="完成日期范围" value={dateFilter} onChange={(event) => setDateFilter(event.target.value as CompletedDateFilter)}>
          <option value="all">所有日期</option>
          <option value="today">今天</option>
          <option value="7days">最近7天</option>
          <option value="30days">最近30天</option>
        </select>
        <select aria-label="完成任务清单" value={listFilter} onChange={(event) => setListFilter(event.target.value)}>
          <option value="all">所有清单</option>
          {activeLists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}
        </select>
        <select aria-label="完成范围" defaultValue="all"><option value="all">所有完成</option></select>
      </div>
      <div className="completed-summary">{visible.length} 项</div>
      {grouped.length ? <div className="completed-groups">
        {grouped.map((group) => {
          const collapsed = collapsedGroups.includes(group.key);
          return <section className="completed-group" key={group.key}>
            <button
              type="button"
              className="completed-group-heading"
              aria-expanded={!collapsed}
              onClick={() => setCollapsedGroups((current) => current.includes(group.key) ? current.filter((key) => key !== group.key) : [...current, group.key])}
            >
              <ChevronDown size={16} className={collapsed ? "collapsed" : ""} />
              <strong>{completedGroupLabel(group.key)}</strong>
              <span>{group.tasks.length}</span>
            </button>
            {!collapsed && <div className="completed-group-tasks">
              {group.tasks.map((task) => {
                const date = taskDay(task);
                const list = lists.find((item) => item.id === task.listId && !item.deletedAt && !item.isInbox);
                return <article
                  className={`completed-task-row ${selectedId === task.id ? "selected" : ""}`}
                  key={task.id}
                  style={{ borderLeftColor: list?.color ?? "transparent" }}
                  onClick={() => onSelect(task.id)}
                  onContextMenu={(event) => onTaskContextMenu(event, task)}
                >
                  <button type="button" aria-label={`恢复任务：${task.title}`} onClick={(event) => { event.stopPropagation(); onRestore(task); }}><CheckCircle2 size={19} /></button>
                  <span className="completed-task-title">{task.title}</span>
                  <span className="completed-task-meta">
                    {list && <span>{list.name}</span>}
                    {task.note && <ListTodo size={13} aria-label="有备注" />}
                    {date && <span>{task.allDay ? format(date, "M月d日") : format(date, "M月d日, HH:mm")}</span>}
                  </span>
                </article>;
              })}
            </div>}
          </section>;
        })}
      </div> : <div className="completed-empty"><CheckCircle2 size={30} /><strong>没有符合条件的已完成任务</strong><span>可以调整上方筛选条件。</span></div>}
    </section>
  );
}

function TrashView({
  tasks,
  lists,
  selectedId,
  onSelect,
  onRestore,
  onPurge,
  onPurgeAll,
  searching = false
}: {
  tasks: Task[];
  lists: TaskList[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRestore: (task: Task) => void;
  onPurge: (task: Task) => void;
  onPurgeAll: () => void;
  searching?: boolean;
}) {
  const [menu, setMenu] = useState<{ task: Task; x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const closeOutside = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.(".trash-context-menu")) return;
      setMenu(null);
    };
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeWithEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeWithEscape);
    };
  }, [menu]);

  return (
    <section className="trash-surface" aria-label="回收站任务">
      <div className="trash-toolbar">
        <span>{tasks.length} 项</span>
        <button type="button" className="trash-delete-all" disabled={!tasks.length} onClick={onPurgeAll}><Trash2 size={16} />{searching ? "删除搜索结果" : "全部删除"}</button>
      </div>
      {tasks.length ? <div className="trash-task-list">
        {tasks.map((task) => {
          const date = trashTaskDate(task);
          const list = lists.find((item) => item.id === task.listId && !item.deletedAt && !item.isInbox);
          return <article
            className={`trash-task-row ${selectedId === task.id ? "selected" : ""}`}
            key={task.id}
            style={{ borderLeftColor: list?.color ?? "transparent" }}
            onClick={() => onSelect(task.id)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu({ task, x: Math.min(event.clientX, window.innerWidth - 175), y: Math.min(event.clientY, window.innerHeight - 112) });
            }}
          >
            <button type="button" className="trash-restore-box" disabled={!canRestoreTrashTask(task)} title={canRestoreTrashTask(task) ? "恢复任务" : "内容不完整，请联网同步后再恢复"} aria-label={`恢复任务：${task.title || "待同步任务"}`} onClick={(event) => { event.stopPropagation(); onRestore(task); }}><ArchiveRestore size={16} /></button>
            <span className="trash-task-title">{task.title || "待同步任务（内容不完整）"}</span>
            <span className="trash-task-meta">
              {list && <span>{list.name}</span>}
              {task.note && <ListTodo size={13} aria-label="有备注" />}
              {date && <span className={isBefore(date, startOfDay(new Date())) ? "danger" : ""}>{task.allDay ? format(date, "M月d日") : format(date, "M月d日, HH:mm")}</span>}
            </span>
          </article>;
        })}
      </div> : <div className="trash-empty"><Trash2 size={31} /><strong>{searching ? "没有匹配的已删除任务" : "回收站是空的"}</strong><span>{searching ? "试试其他关键词，或清空搜索。" : "移入回收站的任务会显示在这里。"}</span></div>}
      {menu && createPortal(
        <div className="trash-context-menu" role="menu" aria-label={`回收站操作：${menu.task.title}`} style={{ left: menu.x, top: menu.y }}>
          <button type="button" role="menuitem" disabled={!canRestoreTrashTask(menu.task)} onClick={() => { onRestore(menu.task); setMenu(null); }}><ArchiveRestore size={18} /><span>恢复</span></button>
          <button type="button" className="danger" role="menuitem" onClick={() => { onPurge(menu.task); setMenu(null); }}><Trash2 size={18} /><span>永久删除</span></button>
        </div>,
        document.body
      )}
    </section>
  );
}

function TrashPreview({ task, lists, onClose, onRestore }: { task: Task; lists: TaskList[]; onClose: () => void; onRestore: () => void }) {
  const date = trashTaskDate(task);
  const list = lists.find((item) => item.id === task.listId && !item.deletedAt && !item.isInbox);
  return <aside className="detail-panel trash-preview" aria-label={`回收站任务详情：${task.title}`}>
    <header className="trash-preview-header">
      <button type="button" aria-label="关闭回收站任务详情" onClick={onClose}><X size={19} /></button>
      <button type="button" className="primary-small" disabled={!canRestoreTrashTask(task)} onClick={onRestore}><ArchiveRestore size={16} />恢复</button>
    </header>
    <div className="trash-preview-scroll">
      {date && <div className={`trash-preview-date ${isBefore(date, startOfDay(new Date())) ? "danger" : ""}`}><CalendarDays size={17} />{task.allDay ? format(date, "M月d日") : format(date, "M月d日, HH:mm")}</div>}
      {list && <div className="trash-preview-list">{list.name}</div>}
      <h2>{task.title || "待同步任务"}</h2>
      {!canRestoreTrashTask(task) && <p className="danger" role="status">这条删除记录的内容不完整，请联网同步后再恢复。现有记录仍保留。</p>}
      <div className="trash-preview-note">{trashTaskNote(task) || "无备注"}</div>
    </div>
  </aside>;
}

export function ListBoard({
  list,
  groups,
  tasks,
  tags,
  onSelect,
  onTaskContextMenu,
  onRenameGroup,
  onRenameUngrouped,
  onDeleteGroup,
  onAddGroup,
  onAddTask,
  onMoveTask,
  onNestTask,
  onReorderTask,
  onReorderSubtask,
  onComplete,
  expandedParentId = null
}: {
  list: TaskList;
  groups: TaskGroup[];
  tasks: Task[];
  tags: Tag[];
  onSelect: (id: string) => void;
  onTaskContextMenu: (event: React.MouseEvent<HTMLElement>, task: Task) => void;
  onRenameGroup: (group: TaskGroup, name: string) => void;
  onRenameUngrouped: (name: string) => void;
  onDeleteGroup: (group: TaskGroup) => void;
  onAddGroup?: (name: string) => void;
  onAddTask: (groupId: string | null) => void;
  onMoveTask: (taskId: string, groupId: string | null) => void;
  onNestTask: (taskId: string, parentId: string) => void;
  onReorderTask?: (sourceId: string, targetId: string, placement: "before" | "after") => void;
  onReorderSubtask?: (sourceId: string, targetId: string, placement: "before" | "after") => void;
  onComplete: (task: Task) => void;
  expandedParentId?: string | null;
}) {
  const [collapsedTaskIds, setCollapsedTaskIds] = useState<string[]>(() => defaultCollapsedBoardTaskIds(tasks));
  const [groupMenuId, setGroupMenuId] = useState<string | null>(null);
  const [groupDialog, setGroupDialog] = useState<
    | { mode: "create"; group: null }
    | { mode: "rename"; group: TaskGroup | null }
    | { mode: "delete"; group: TaskGroup }
    | null
  >(null);
  const [groupNameDraft, setGroupNameDraft] = useState("");
  const boardRef = useRef<HTMLElement>(null);
  const { draggingTaskId, dropTarget, dragVisual, ghostRef, beginDrag, suppressClick } = useBoardDrag({
    boardRef, tasks,
    onDrop: (sourceId, target) => {
      if (target.kind === "nest") {
        setCollapsedTaskIds(ids => ids.filter(id => id !== target.taskId));
        onNestTask(sourceId, target.taskId);
      } else if (target.kind === "reorder") onReorderTask?.(sourceId, target.taskId, target.placement);
      else if (target.kind === "subtask") onReorderSubtask?.(sourceId, target.taskId, target.placement);
      else if (target.kind === "group") onMoveTask(sourceId, target.groupId);
    }
  });
  const subtaskDropTargetId = dropTarget?.kind === "nest" ? dropTarget.taskId : null;
  const taskReorderTarget = dropTarget?.kind === "reorder" ? dropTarget : null;
  const subtaskReorderTarget = dropTarget?.kind === "subtask" ? dropTarget : null;
  const topLevelTasks = useMemo(() => tasks.filter(task => !task.parentId).sort((a, b) => a.sortOrder - b.sortOrder), [tasks]);
  const childrenByParent = useMemo(() => {
    const children = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.parentId || task.deletedAt || task.status !== "active") continue;
      const siblings = children.get(task.parentId) ?? [];
      siblings.push(task);
      children.set(task.parentId, siblings);
    }
    for (const siblings of children.values()) siblings.sort((a, b) => a.sortOrder - b.sortOrder);
    return children;
  }, [tasks]);
  const ungrouped = topLevelTasks.filter(task => !task.groupId);
  const columns: Array<TaskGroup | null> = [...groups].sort((a, b) => a.sortOrder - b.sortOrder);
  if (!groups.length || ungrouped.length) columns.push(null);

  useEffect(() => {
    if (!expandedParentId) return;
    setCollapsedTaskIds(ids => ids.filter(id => id !== expandedParentId));
  }, [expandedParentId]);

  return (
    <section ref={boardRef} className="board-surface" aria-label={`${list.name} 看板`} onClickCapture={suppressClick}>
      {onAddGroup && <div className="board-toolbar">
        <button
          type="button"
          className="board-add-group"
          onClick={() => {
            setGroupNameDraft("");
            setGroupDialog({ mode: "create", group: null });
          }}
        ><Plus size={18} />添加分组</button>
      </div>}
      <div className="board-columns">
        {columns.map((group) => {
          const columnTasks = topLevelTasks.filter((task) => (task.groupId ?? null) === (group?.id ?? null));
          const heading = group?.name ?? "未分组";
          const groupMenuKey = group?.id ?? "__ungrouped__";
           return <section
             className={`board-column ${draggingTaskId ? "is-drop-target" : ""}`}
             key={group?.id ?? "ungrouped"}
             data-board-group-id={group?.id ?? "__ungrouped__"}
           >
            <header>
              <div className="board-column-heading"><strong>{heading}</strong><span>{columnTasks.length}</span></div>
              <div
                className="board-column-actions"
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setGroupMenuId(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setGroupMenuId(null);
                  }
                }}
              >
                <button type="button" aria-label={`向 ${heading} 添加任务`} onClick={() => onAddTask(group?.id ?? null)}><Plus size={19} /></button>
                <>
                  <button
                    type="button"
                    aria-label={`管理分组 ${heading}`}
                    aria-haspopup="menu"
                    aria-expanded={groupMenuId === groupMenuKey}
                    onClick={() => setGroupMenuId((current) => current === groupMenuKey ? null : groupMenuKey)}
                  ><MoreHorizontal size={19} /></button>
                  {groupMenuId === groupMenuKey && <div className="board-group-menu" role="menu" aria-label={`${heading} 分组操作`}>
                    <button type="button" role="menuitem" onClick={() => { setGroupMenuId(null); setGroupNameDraft(heading); setGroupDialog({ mode: "rename", group }); }}><Pencil size={17} />重命名</button>
                    {group && <button className="danger" type="button" role="menuitem" onClick={() => { setGroupMenuId(null); setGroupDialog({ mode: "delete", group }); }}><Trash2 size={17} />删除分组</button>}
                  </div>}
                </>
              </div>
            </header>
            <div className="board-card-list">
              {columnTasks.map((task) => {
                const taskTags = tags.filter((tag) => task.tagIds.includes(tag.id) && !tag.deletedAt);
                 const subtasks = childrenByParent.get(task.id) ?? [];
                 const collapsed = collapsedTaskIds.includes(task.id);
                 const isDropTarget = subtaskDropTargetId === task.id;
                 return <article
                   className={`board-card priority-${visiblePriority(task.priority) === 3 ? "high" : visiblePriority(task.priority) === 1 ? "low" : "none"} ${subtasks.length ? "has-subtasks" : ""} ${isDropTarget ? "is-subtask-drop-target" : ""} ${taskReorderTarget?.taskId === task.id ? `is-reorder-target is-reorder-${taskReorderTarget.placement}` : ""} ${draggingTaskId === task.id ? "is-dragging" : ""}`}
                   key={task.id}
                    data-board-task-id={task.id}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || (event.target as HTMLElement).closest(".board-subtask-row")) return;
                      beginDrag(event, task.id);
                    }}
                   onClick={() => onSelect(task.id)}
                   onContextMenu={(event) => onTaskContextMenu(event, task)}
                  >
                   <button type="button" className="board-drag-handle" aria-label={`拖动排序：${task.title}`} title="按住拖动，卡片其他位置可滑动浏览" onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => event.stopPropagation()}><GripVertical size={18} /></button>
                   <div className="board-card-title">
                    {subtasks.length > 0
                      ? <button className={`board-subtask-toggle ${collapsed ? "is-collapsed" : ""}`} type="button" aria-label={`${collapsed ? "展开" : "收起"}子任务：${task.title}`} aria-expanded={!collapsed} onClick={(event) => { event.stopPropagation(); setCollapsedTaskIds((ids) => ids.includes(task.id) ? ids.filter((id) => id !== task.id) : [...ids, task.id]); }}><ChevronDown size={15} /></button>
                      : <span className="board-subtask-toggle-spacer" aria-hidden="true" />}
                    <button className="board-complete-box" type="button" aria-label="完成任务" onClick={(event) => { event.stopPropagation(); onComplete(task); }}><Square size={21} style={{ color: priorityColors[task.priority] }} /></button><span>{task.title}</span>
                  </div>
                  {taskTags.length > 0 && <div className="board-tags">{taskTags.slice(0, 3).map((tag) => {
                    const color = displayTagColor(tag);
                    return <span key={tag.id} style={{ background: `${color}33`, color }}>{tag.name}</span>;
                  })}</div>}
                  {(task.note || taskDay(task)) && <div className="board-card-meta">{task.note ? <span>有备注</span> : null}{taskDay(task) ? <span>{format(taskDay(task)!, "M月d日")}</span> : null}</div>}
                   {subtasks.length > 0 && !collapsed && <div className="board-subtask-list" aria-label={`${task.title}的子任务`}>
                    {subtasks.map((subtask) => <div
                      className={`board-subtask-row ${draggingTaskId === subtask.id ? "is-dragging" : ""} ${subtaskReorderTarget?.taskId === subtask.id ? `is-reorder-target is-reorder-${subtaskReorderTarget.placement}` : ""}`}
                      key={subtask.id}
                      data-board-subtask-id={subtask.id}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        beginDrag(event, subtask.id);
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelect(subtask.id);
                      }}
                      onContextMenu={(event) => { event.stopPropagation(); onTaskContextMenu(event, subtask); }}
                     >
                      <button type="button" className="board-drag-handle" aria-label={`拖动排序：${subtask.title}`} title="按住拖动" onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }} onClick={event => event.stopPropagation()}><GripVertical size={18} /></button>
                      <button className="board-complete-box" type="button" aria-label={`完成子任务：${subtask.title}`} onClick={(event) => { event.stopPropagation(); onComplete(subtask); }}><Square size={20} /></button>
                      <div><strong>{subtask.title}</strong>{(taskDay(subtask) || subtask.note) && <span>{taskDay(subtask) ? format(taskDay(subtask)!, subtask.allDay ? "M月d日" : "M月d日 HH:mm") : ""}{taskDay(subtask) && subtask.note ? " · " : ""}{subtask.note ? "有备注" : ""}</span>}</div>
                     </div>)}
                   </div>}
                   {isDropTarget && <div className="board-subtask-drop-preview"><CornerDownRight size={16} /><span>松开后成为子任务</span></div>}
                 </article>;
              })}
              {!columnTasks.length && <p className="board-column-empty">拖动任务到这里</p>}
            </div>
          </section>;
        })}
      </div>
      {dragVisual && createPortal(
        <div
          ref={ghostRef}
          className={`board-drag-ghost priority-${visiblePriority(dragVisual.task.priority) === 3 ? "high" : visiblePriority(dragVisual.task.priority) === 1 ? "low" : "none"} ${dragVisual.task.parentId ? "is-subtask" : ""}`}
          style={{ left: dragVisual.x, top: dragVisual.y, width: dragVisual.width }}
          aria-hidden="true"
        >
          <Circle size={20} />
          <div><strong>{dragVisual.task.title || "无标题"}</strong><span>{dropTarget?.kind === "nest" ? "松开后成为子任务" : "拖到横线处调整顺序"}</span></div>
        </div>,
        document.body
      )}
      {groupDialog && createPortal(
        <div className="board-group-dialog-backdrop" onMouseDown={() => setGroupDialog(null)}>
          <section className="board-group-dialog" role="dialog" aria-modal="true" aria-labelledby="board-group-dialog-title" onMouseDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Escape") setGroupDialog(null); }}>
            {groupDialog.mode !== "delete" ? <form onSubmit={(event) => {
              event.preventDefault();
              const name = groupNameDraft.trim();
              if (!name) return;
              if (groupDialog.mode === "create") onAddGroup?.(name);
              else if (groupDialog.group) onRenameGroup(groupDialog.group, name);
              else onRenameUngrouped(name);
              setGroupDialog(null);
            }}>
              <h2 id="board-group-dialog-title">{groupDialog.mode === "create" ? "添加分组" : "重命名分组"}</h2>
              <input aria-label="分组名称" autoFocus maxLength={80} value={groupNameDraft} onChange={(event) => setGroupNameDraft(event.target.value)} />
              <div className="board-group-dialog-actions"><button type="button" onClick={() => setGroupDialog(null)}>取消</button><button className="primary-small" type="submit" disabled={!groupNameDraft.trim()}>{groupDialog.mode === "create" ? "添加" : "保存"}</button></div>
            </form> : <div>
              <h2 id="board-group-dialog-title">删除分组</h2>
              <p>确定删除“{groupDialog.group.name}”吗？分组中的任务会移到“未分组”，任务本身不会被删除。</p>
              <div className="board-group-dialog-actions"><button type="button" onClick={() => setGroupDialog(null)}>取消</button><button className="danger" type="button" onClick={() => { onDeleteGroup(groupDialog.group); setGroupDialog(null); }}>删除分组</button></div>
            </div>}
          </section>
        </div>,
        document.body
      )}
    </section>
  );
}

type TaskContextMenuState = {
  taskId: string;
  x: number;
  y: number;
  allowDelete: boolean;
};

export function relocateTask(task: Task, listId: string, groupId: string | null, sortOrder = Date.now()): Task {
  return {
    ...task,
    listId,
    groupId,
    parentId: null,
    sortOrder
  };
}

function TaskContextMenu({
  task,
  lists,
  groups,
  tags,
  position,
  onUpdate,
  onAddSubtask,
  onDelete,
  onClose
}: {
  task: Task;
  lists: TaskList[];
  groups: TaskGroup[];
  tags: Tag[];
  position: { x: number; y: number };
  onUpdate: (task: Task) => void;
  onAddSubtask: () => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<"lists" | "tags" | null>(null);
  const [submenuPosition, setSubmenuPosition] = useState({ left: 0, top: 0, width: 210 });
  const width = Math.min(260, window.innerWidth - 24);
  const left = Math.max(12, Math.min(position.x, window.innerWidth - width - 12));
  const top = Math.max(12, Math.min(position.y, window.innerHeight - 520));
  const activeLists = lists
    .filter((list) => !list.isInbox && !list.deletedAt && !list.archived)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const activeGroups = groups
    .filter((group) => !group.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const activeTags = tags.filter((tag) => !tag.deletedAt);
  const scheduledDate = taskDay(task);
  const scheduledKey = scheduledDate ? format(scheduledDate, "yyyy-MM-dd") : null;
  const today = new Date();
  const tomorrow = addDays(today, 1);
  const sevenDaysLater = addDays(today, 7);

  useEffect(() => {
    const closeOnPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !submenuRef.current?.contains(event.target as Node)) onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", closeOnPointerDown);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnPointerDown);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose]);

  function setDate(date: Date | null) {
    onUpdate({
      ...task,
      allDay: true,
      date: date ? format(date, "yyyy-MM-dd") : null,
      startAt: null,
      endAt: null,
      reminder: date ? task.reminder : null
    });
    onClose();
  }

  function toggleSubmenu(kind: "lists" | "tags", trigger: HTMLButtonElement) {
    if (expanded === kind) {
      setExpanded(null);
      return;
    }
    const menuRect = menuRef.current?.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const submenuWidth = Math.min(210, window.innerWidth - 24);
    const destinationCount = activeLists.length + activeGroups.filter((group) => activeLists.some((list) => list.id === group.listId)).length;
    const estimatedHeight = kind === "lists" ? Math.min(230, 18 + destinationCount * 38) : Math.min(230, 18 + Math.max(1, activeTags.length) * 38);
    const preferredLeft = (menuRect?.right ?? triggerRect.right) + 7;
    const left = preferredLeft + submenuWidth <= window.innerWidth - 12
      ? preferredLeft
      : Math.max(12, (menuRect?.left ?? triggerRect.left) - submenuWidth - 7);
    const top = Math.max(12, Math.min(triggerRect.top, window.innerHeight - estimatedHeight - 12));
    setSubmenuPosition({ left, top, width: submenuWidth });
    setExpanded(kind);
  }

  return createPortal(<><div
    ref={menuRef}
    className="task-context-menu"
    role="menu"
    aria-label={`任务操作：${task.title}`}
    style={{ left, top, width }}
    onContextMenu={(event) => event.preventDefault()}
  >
    <section className="task-context-section">
      <strong>日期</strong>
      <div className="task-context-quick-grid task-context-date-grid">
        <button type="button" className={scheduledKey === format(today, "yyyy-MM-dd") ? "selected" : ""} title="今天" aria-label="设为今天" aria-pressed={scheduledKey === format(today, "yyyy-MM-dd")} onClick={() => setDate(today)}><SunMedium size={21} /></button>
        <button type="button" className={scheduledKey === format(tomorrow, "yyyy-MM-dd") ? "selected" : ""} title="明天" aria-label="设为明天" aria-pressed={scheduledKey === format(tomorrow, "yyyy-MM-dd")} onClick={() => setDate(tomorrow)}><Sunrise size={21} /></button>
        <button type="button" className={scheduledKey === format(sevenDaysLater, "yyyy-MM-dd") ? "selected" : ""} title="七天后" aria-label="设为七天后" aria-pressed={scheduledKey === format(sevenDaysLater, "yyyy-MM-dd")} onClick={() => setDate(sevenDaysLater)}><span className="task-context-calendar-icon"><CalendarDays size={21} /><b>7</b></span></button>
        <button type="button" className={!scheduledKey ? "selected" : ""} title="无日期" aria-label="清除日期" aria-pressed={!scheduledKey} onClick={() => setDate(null)}><span className="task-context-calendar-icon is-empty"><CalendarDays size={21} /><X size={12} /></span></button>
      </div>
    </section>
    <section className="task-context-section">
      <strong>优先级</strong>
      <div className="task-context-quick-grid task-context-priority-grid">
        <button type="button" className={task.priority === 3 ? "selected priority-high" : "priority-high"} title="高优先级" aria-label="高优先级" aria-pressed={task.priority === 3} onClick={() => { onUpdate({ ...task, priority: 3 }); onClose(); }}><Flag size={21} /></button>
        <button type="button" className={visiblePriority(task.priority) === 1 ? "selected priority-low" : "priority-low"} title="低优先级" aria-label="低优先级" aria-pressed={visiblePriority(task.priority) === 1} onClick={() => { onUpdate({ ...task, priority: 1 }); onClose(); }}><Flag size={21} /></button>
        <button type="button" className={task.priority === 0 ? "selected priority-none" : "priority-none"} title="无优先级" aria-label="无优先级" aria-pressed={task.priority === 0} onClick={() => { onUpdate({ ...task, priority: 0 }); onClose(); }}><Flag size={21} /></button>
      </div>
    </section>
    <div className="task-context-actions">
      <button type="button" role="menuitem" onClick={() => { onAddSubtask(); onClose(); }}><CornerDownRight size={18} /><span>添加子任务</span></button>
      <button type="button" role="menuitem" aria-expanded={expanded === "lists"} onClick={(event) => toggleSubmenu("lists", event.currentTarget)}><Inbox size={18} /><span>移动到</span><ChevronRight size={16} /></button>
      <button type="button" role="menuitem" aria-expanded={expanded === "tags"} onClick={(event) => toggleSubmenu("tags", event.currentTarget)}><TagIcon size={18} /><span>标签</span><ChevronRight size={16} /></button>
    </div>
    {onDelete && <div className="task-context-actions task-context-delete-actions"><button type="button" role="menuitem" className="danger" onClick={() => { onDelete(); onClose(); }}><Trash2 size={18} /><span>删除</span></button></div>}
  </div>
  {expanded === "lists" && <div ref={submenuRef} className="task-context-submenu task-context-floating-submenu" style={submenuPosition} role="menu" aria-label="移动到清单">
    {activeLists.map((list) => {
      const listGroups = activeGroups.filter((group) => group.listId === list.id);
      const isListRootSelected = task.listId === list.id && !task.groupId;
      return <Fragment key={list.id}>
        <button type="button" role="menuitemradio" aria-checked={isListRootSelected} className={isListRootSelected ? "selected" : ""} onClick={() => { onUpdate(relocateTask(task, list.id, null)); onClose(); }}><span className="color-dot" style={{ background: displayListColor(list) }} /><span>{list.name}（未分组）</span>{isListRootSelected && <Check size={16} />}</button>
        {listGroups.map((group) => {
          const isGroupSelected = task.listId === list.id && task.groupId === group.id;
          return <button key={group.id} type="button" role="menuitemradio" aria-checked={isGroupSelected} className={`task-context-group-option${isGroupSelected ? " selected" : ""}`} onClick={() => { onUpdate(relocateTask(task, list.id, group.id)); onClose(); }}><CornerDownRight size={15} /><span>{group.name}</span>{isGroupSelected && <Check size={16} />}</button>;
        })}
      </Fragment>;
    })}
  </div>}
  {expanded === "tags" && <div ref={submenuRef} className="task-context-submenu task-context-floating-submenu" style={submenuPosition} role="menu" aria-label="选择标签">
    {activeTags.map((tag) => {
      const selected = task.tagIds.includes(tag.id);
      return <button key={tag.id} type="button" role="menuitemcheckbox" aria-checked={selected} className={selected ? "selected" : ""} onClick={() => onUpdate({ ...task, tagIds: selected ? task.tagIds.filter((id) => id !== tag.id) : [...task.tagIds, tag.id] })}><span className="color-dot" style={{ background: displayTagColor(tag) }} /><span>{tag.name}</span>{selected && <Check size={16} />}</button>;
    })}
    {!activeTags.length && <span className="task-context-empty">暂无标签</span>}
  </div>}
  </>, document.body);
}

export function CalendarSchedulePicker({
  task,
  onApply,
  onClear,
  onClose
}: {
  task: Task;
  onApply: (changes: Pick<Task, "allDay" | "date" | "startAt" | "endAt" | "reminder" | "recurrence">) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const initialStart = task.allDay ? parseISO(task.date ?? todayKey()) : new Date(task.startAt ?? new Date().toISOString());
  const defaultTimedStart = task.allDay ? roundedCurrentTime() : initialStart;
  const initialEnd = task.allDay ? new Date(defaultTimedStart.getTime() + 3_600_000) : new Date(task.endAt ?? initialStart.getTime() + 3_600_000);
  const [tab, setTab] = useState<"date" | "range">("date");
  const [month, setMonth] = useState(() => new Date(initialStart.getFullYear(), initialStart.getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(() => format(initialStart, "yyyy-MM-dd"));
  const [allDay, setAllDay] = useState(task.allDay);
  const [startTime, setStartTime] = useState(() => format(defaultTimedStart, "HH:mm"));
  const [endTime, setEndTime] = useState(() => format(initialEnd, "HH:mm"));
  const [reminderOffset, setReminderOffset] = useState(task.reminder?.offsetMinutes ?? -1);
  const autoReminder = useRef(false);
  const [recurrence, setRecurrence] = useState(task.recurrence?.frequency ?? "none");

  function changeAllDay(nextAllDay: boolean) {
    if (!nextAllDay && allDay && reminderOffset < 0) {
      setReminderOffset(10);
      autoReminder.current = true;
    } else if (nextAllDay && autoReminder.current) {
      setReminderOffset(-1);
      autoReminder.current = false;
    }
    setAllDay(nextAllDay);
  }

  const monthCells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = addDays(first, -first.getDay());
    return Array.from({ length: 42 }, (_, index) => addDays(start, index));
  }, [month]);

  function chooseQuick(days: number) {
    const date = addDays(startOfDay(new Date()), days);
    setSelectedDate(format(date, "yyyy-MM-dd"));
    setMonth(new Date(date.getFullYear(), date.getMonth(), 1));
  }

  function confirmSchedule() {
    const reminder = reminderOffset < 0 ? null : { offsetMinutes: reminderOffset };
    const recurrenceRule = recurrence === "none" ? null : {
      frequency: recurrence as NonNullable<Task["recurrence"]>["frequency"],
      interval: 1,
      anchor: allDay ? selectedDate : new Date(`${selectedDate}T${startTime}:00`).toISOString()
    };
    if (allDay) {
      onApply({ allDay: true, date: selectedDate, startAt: null, endAt: null, reminder, recurrence: recurrenceRule });
    } else {
      const start = new Date(`${selectedDate}T${startTime}:00`);
      let end = new Date(`${selectedDate}T${endTime}:00`);
      if (end <= start) end = new Date(end.getTime() + 24 * 60 * 60 * 1000);
      onApply({ allDay: false, date: null, startAt: start.toISOString(), endAt: end.toISOString(), reminder, recurrence: recurrenceRule });
    }
  }

  return (
    <div className="schedule-picker-layer" role="dialog" aria-modal="true" aria-label="调整日期和时间">
      <section className="schedule-picker-card">
        <header className="schedule-picker-tabs">
          <button className={tab === "date" ? "active" : ""} type="button" onClick={() => setTab("date")}>日期</button>
          <button className={tab === "range" ? "active" : ""} type="button" onClick={() => { setTab("range"); changeAllDay(false); }}>时间段</button>
        </header>
        <div className="schedule-quick-row">
          <button type="button" onClick={() => chooseQuick(0)}><SunMedium size={21} /><span>今天</span></button>
          <button type="button" onClick={() => chooseQuick(1)}><SunMedium size={21} /><span>明天</span></button>
          <button type="button" onClick={() => chooseQuick(7)}><CalendarDays size={21} /><span>下周</span></button>
          <label className="schedule-all-day"><Moon size={21} /><span>全天</span><input type="checkbox" checked={allDay} onChange={(event) => changeAllDay(event.target.checked)} /></label>
        </div>
        <div className="schedule-month-head">
          <strong>{format(month, "yyyy年M月")}</strong>
          <div><button type="button" aria-label="上个月" onClick={() => setMonth((current) => addMonths(current, -1))}><ChevronLeft size={20} /></button><button type="button" aria-label="回到本月" onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}><Circle size={16} /></button><button type="button" aria-label="下个月" onClick={() => setMonth((current) => addMonths(current, 1))}><ChevronRight size={20} /></button></div>
        </div>
        <div className="schedule-weekdays"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
        <div className="schedule-day-grid">
          {monthCells.map((date) => {
            const key = format(date, "yyyy-MM-dd");
            const selected = key === selectedDate;
            const today = key === todayKey();
            return <button key={key} className={`${date.getMonth() === month.getMonth() ? "" : "outside"} ${selected ? "selected" : ""} ${today ? "today" : ""}`} type="button" onClick={() => setSelectedDate(key)}>{format(date, "d")}</button>;
          })}
        </div>
        <div className="schedule-options">
          <div className="schedule-option-row schedule-time-option-row"><Clock3 size={18} /><span>时间</span>{tab === "range" ? <span className="schedule-time-range"><TimeOptionPicker value={startTime} onChange={setStartTime} label="开始时间" /><i>至</i><TimeOptionPicker value={endTime} onChange={setEndTime} label="结束时间" /></span> : <TimeOptionPicker value={startTime} empty={allDay} onClear={() => changeAllDay(true)} onChange={(value) => { setStartTime(value); setEndTime(addMinutesToClock(value, 60)); }} onOpen={() => changeAllDay(false)} label="时间" />}</div>
          <div className="schedule-option-row"><Bell size={18} /><span>提醒</span><ScheduleOptionPicker label="提醒" value={String(reminderOffset)} onChange={(value) => { autoReminder.current = false; setReminderOffset(Number(value)); }} options={reminderOptions.map(option => ({ ...option, value: String(option.value) }))} /></div>
          <div className="schedule-option-row"><Repeat2 size={18} /><span>重复</span><ScheduleOptionPicker label="重复" value={recurrence} onChange={setRecurrence} options={[{ value: "none", label: "不重复" }, { value: "daily", label: "每天" }, { value: "weekly", label: "每周" }, { value: "monthly", label: "每月" }, { value: "yearly", label: "每年" }]} /></div>
        </div>
        <footer className="schedule-picker-actions"><button className="primary" type="button" onClick={() => { confirmSchedule(); onClose(); }}>确定</button><button type="button" onClick={() => { onClear(); onClose(); }}>清除</button></footer>
      </section>
    </div>
  );
}

function ScheduleOptionPicker({
  label,
  value,
  options,
  onChange
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 12, top: 12, width: 170 });
  const selectedLabel = options.find((option) => option.value === value)?.label ?? options[0]?.label ?? "";

  function toggleMenu() {
    if (open) {
      setOpen(false);
      return;
    }
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.min(180, window.innerWidth - 24);
    const estimatedHeight = options.length * 32 + 8;
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    const top = window.innerHeight - rect.bottom >= estimatedHeight + 6
      ? rect.bottom + 4
      : Math.max(12, rect.top - estimatedHeight - 4);
    setMenuPosition({ left, top, width });
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!triggerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open]);

  return <span className="schedule-option-picker">
    <button ref={triggerRef} className="schedule-option-trigger" type="button" aria-label={label} aria-expanded={open} onClick={toggleMenu}><span>{selectedLabel}</span><ChevronDown size={15} /></button>
    {open && createPortal(<div ref={menuRef} className="schedule-option-menu" role="listbox" aria-label={label} style={menuPosition}>
      {options.map((option) => <button key={option.value} type="button" role="option" aria-selected={option.value === value} className={option.value === value ? "selected" : ""} onClick={() => { onChange(option.value); setOpen(false); }}><span>{option.label}</span>{option.value === value && <Check size={16} />}</button>)}
    </div>, document.body)}
  </span>;
}

function TimeOptionPicker({
  value,
  empty = false,
  onClear,
  onChange,
  disabled = false,
  onOpen,
  label
}: {
  value: string;
  empty?: boolean;
  onClear?: () => void;
  onChange: (value: string) => void;
  disabled?: boolean;
  onOpen?: () => void;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [textValue, setTextValue] = useState(value);
  const pickerRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 20, bottom: 0, width: 270 });
  const options = useMemo(() => Array.from({ length: 48 }, (_, index) => {
    const hour = String(Math.floor(index / 2)).padStart(2, "0");
    return `${hour}:${index % 2 ? "30" : "00"}`;
  }), []);

  function commitTypedValue(rawValue: string): boolean {
    const normalized = rawValue.trim().replaceAll("：", ":");
    const match = normalized.match(/^(\d{1,2}):(\d{1,2})$/);
    if (!match) {
      setTextValue(value);
      return false;
    }
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 23 || minutes > 59) {
      setTextValue(value);
      return false;
    }
    const formatted = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
    setTextValue(formatted);
    onChange(formatted);
    return true;
  }

  function openMenu() {
    if (disabled || !pickerRef.current) return;
    const rect = pickerRef.current.getBoundingClientRect();
    const width = Math.min(270, window.innerWidth - 40);
    const left = Math.max(20, Math.min(rect.right - width, window.innerWidth - width - 20));
    setMenuPosition({ left, bottom: window.innerHeight - rect.top + 4, width });
    onOpen?.();
    setOpen(true);
  }

  useEffect(() => setTextValue(value), [value]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => {
    if (!open || !listRef.current) return;
    let selectedIndex = options.indexOf(value);
    if (selectedIndex < 0) {
      const [hours, minutes] = value.split(":").map(Number);
      selectedIndex = Math.round((hours * 60 + minutes) / 30) % 48;
    }
    if (selectedIndex >= 0) listRef.current.scrollTop = selectedIndex * 32;
  }, [open, options, value]);
  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (pickerRef.current?.contains(event.target as Node) || menuRef.current?.contains(event.target as Node)) return;
      commitTypedValue(textValue);
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open, textValue, value]);

  return <span ref={pickerRef} className={`time-option-picker ${empty ? "is-empty" : ""}`}>
    {empty ? <button type="button" className="time-option-empty-trigger" aria-label="设置具体时间" aria-expanded={open} disabled={disabled} onClick={openMenu}><ChevronRight size={17} /></button> : <span className={`time-option-trigger ${open ? "is-open" : ""} ${disabled ? "disabled" : ""}`}>
      <input
        type="text"
        inputMode="numeric"
        aria-label={`${label}，可输入小时和分钟`}
        value={textValue}
        disabled={disabled}
        onFocus={(event) => { openMenu(); event.currentTarget.select(); }}
        onChange={(event) => setTextValue(event.target.value)}
        onBlur={() => commitTypedValue(textValue)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && commitTypedValue(textValue)) {
            setOpen(false);
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            setTextValue(value);
            setOpen(false);
            event.currentTarget.blur();
          }
        }}
      />
      <button type="button" className="time-option-toggle" aria-label={`展开${label}选项`} aria-expanded={open} disabled={disabled} onClick={() => { if (open) setOpen(false); else openMenu(); }}><ChevronDown size={17} /></button>
      {onClear && <button type="button" className="time-option-clear" title="移除具体时间" aria-label="移除具体时间" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => { event.stopPropagation(); setOpen(false); onClear(); }}><X size={16} /></button>}
    </span>}
    {open && createPortal(<div ref={menuRef} className="time-option-menu" role="listbox" aria-label={label} style={menuPosition}>
      <div ref={listRef} className="time-option-list">
        {options.map((option) => <button key={option} type="button" role="option" aria-selected={option === value} className={option === value ? "selected" : ""} onClick={() => { setTextValue(option); onChange(option); setOpen(false); }}><span>{option}</span>{option === value && <Check size={19} />}</button>)}
      </div>
      <div className="time-option-timezone">北京，UTC+08:00<ChevronDown size={17} /></div>
    </div>, document.body)}
  </span>;
}

function CalendarListPicker({
  lists,
  value,
  onChange
}: {
  lists: TaskList[];
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuPosition, setMenuPosition] = useState({ left: 12, bottom: 0, width: 200 });
  const visibleLists = lists
    .filter((list) => !list.isInbox && !list.deletedAt && !list.archived)
    .sort((a, b) => a.sortOrder - b.sortOrder);
  const selected = visibleLists.find((list) => list.id === value);

  function toggleMenu() {
    if (open) {
      setOpen(false);
      return;
    }
    if (!pickerRef.current) return;
    const rect = pickerRef.current.getBoundingClientRect();
    const width = Math.min(240, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    setMenuPosition({ left, bottom: window.innerHeight - rect.top + 7, width });
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!pickerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open]);

  return <div ref={pickerRef} className="calendar-list-picker">
    <button className="calendar-list-trigger" type="button" aria-label="任务清单" aria-expanded={open} onClick={toggleMenu}><span className="color-dot" style={{ background: displayListColor(selected) }} /><span>{selected?.name ?? "选择清单"}</span><ChevronDown size={17} /></button>
    {open && createPortal(<div ref={menuRef} className="calendar-list-menu" role="listbox" aria-label="任务清单" style={menuPosition}>
      {visibleLists.map((list) => <button key={list.id} type="button" role="option" aria-selected={list.id === value} className={list.id === value ? "selected" : ""} onClick={() => { onChange(list.id); setOpen(false); }}><span className="color-dot" style={{ background: displayListColor(list) }} />{list.name}{list.id === value && <Check size={17} />}</button>)}
    </div>, document.body)}
  </div>;
}

function escapeNoteHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const INLINE_ATTACHMENT_ID_PATTERN = /^[a-zA-Z0-9-]+$/;

export function inlineImageAttachmentIds(note: string): string[] {
  if (!note.startsWith(RICH_NOTE_PREFIX)) return [];
  const parsed = new DOMParser().parseFromString(note.slice(RICH_NOTE_PREFIX.length), "text/html");
  return Array.from(new Set(Array.from(parsed.body.querySelectorAll("img[data-attachment-id]"))
    .map((image) => image.getAttribute("data-attachment-id") ?? "")
    .filter((id) => INLINE_ATTACHMENT_ID_PATTERN.test(id))));
}

export function insertInlineImageAtRange(range: Range, attachment: Pick<Attachment, "id" | "originalName">): Range {
  const ownerDocument = range.startContainer.ownerDocument ?? document;
  range.deleteContents();
  const wrapper = ownerDocument.createElement("span");
  wrapper.setAttribute("data-inline-attachment-id", attachment.id);
  wrapper.setAttribute("contenteditable", "false");
  const image = ownerDocument.createElement("img");
  image.src = `/api/v1/attachments/${attachment.id}`;
  image.alt = attachment.originalName || "任务图片";
  image.loading = "lazy";
  image.setAttribute("data-attachment-id", attachment.id);
  image.setAttribute("contenteditable", "false");
  const deleteButton = ownerDocument.createElement("button");
  deleteButton.type = "button";
  deleteButton.setAttribute("data-delete-attachment-id", attachment.id);
  deleteButton.setAttribute("contenteditable", "false");
  deleteButton.setAttribute("aria-label", "删除图片");
  wrapper.append(image, deleteButton);
  range.insertNode(wrapper);
  const caret = ownerDocument.createTextNode("\u200B");
  wrapper.after(caret);
  const nextRange = ownerDocument.createRange();
  nextRange.setStart(caret, 1);
  nextRange.collapse(true);
  return nextRange;
}

export function sanitizeRichNoteHtml(value: string): string {
  const parsed = new DOMParser().parseFromString(value, "text/html");
  const allowed = new Set(["B", "BR", "BUTTON", "DIV", "EM", "H2", "HR", "I", "IMG", "INPUT", "LI", "MARK", "OL", "P", "S", "SPAN", "STRIKE", "STRONG", "U", "UL"]);
  Array.from(parsed.body.querySelectorAll("*")).forEach((element) => {
    if (!parsed.body.contains(element)) return;
    if (element.tagName === "SPAN" && element.hasAttribute("data-inline-file-id")) {
      const card = sanitizeInlineFileCard(element);
      if (card) element.replaceWith(card);
      else element.remove();
      return;
    }
    if (!allowed.has(element.tagName)) {
      element.replaceWith(...Array.from(element.childNodes));
      return;
    }
    const background = element instanceof HTMLElement ? element.style.backgroundColor : "";
    const markdownMarker = element.tagName === "SPAN" && element.getAttribute("data-markdown-marker") === "bold";
    const checked = element instanceof HTMLInputElement && element.checked;
    const orderedListStart = element.tagName === "OL" ? element.getAttribute("start") : null;
    const joinedLines = ["P", "H2"].includes(element.tagName) ? element.getAttribute("data-line-join") : null;
    const indentLevel = ["DIV", "H2", "LI", "P"].includes(element.tagName)
      ? element.getAttribute("data-indent-level")
      : null;
    const inlineAttachmentId = element.getAttribute("data-attachment-id") ?? element.getAttribute("data-inline-attachment-id") ?? element.getAttribute("data-delete-attachment-id") ?? "";
    const imageAlt = element.tagName === "IMG" ? element.getAttribute("alt") ?? "任务图片" : "";
    Array.from(element.attributes).forEach((attribute) => element.removeAttribute(attribute.name));
    const normalizedBackground = background.replace(/\s/g, "").toLowerCase();
    const highlighted = Boolean(background)
      && normalizedBackground !== "transparent"
      && normalizedBackground !== "rgba(0,0,0,0)";
    if (["SPAN", "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "MARK"].includes(element.tagName) && highlighted) {
      element.setAttribute("style", `background-color: ${noteHighlightColor(background) ?? NOTE_HIGHLIGHTS[0].color}`);
    }
    if (markdownMarker) {
      element.setAttribute("data-markdown-marker", "bold");
      element.textContent = "**";
    }
    if (element.tagName === "INPUT") {
      element.setAttribute("type", "checkbox");
      element.setAttribute("contenteditable", "false");
      if (checked) element.setAttribute("checked", "");
    }
    if (element.tagName === "OL" && orderedListStart && /^\d+$/.test(orderedListStart)) {
      element.setAttribute("start", String(Number.parseInt(orderedListStart, 10)));
    }
    if (indentLevel && /^[1-6]$/.test(indentLevel)) {
      element.setAttribute("data-indent-level", indentLevel);
    }
    if (joinedLines) {
      const edges = ["before", "after"].filter(edge => joinedLines.split(" ").includes(edge)).join(" ");
      if (edges) element.setAttribute("data-line-join", edges);
    }
    if (element.tagName === "IMG") {
      if (!INLINE_ATTACHMENT_ID_PATTERN.test(inlineAttachmentId)) {
        element.remove();
        return;
      }
      element.setAttribute("src", `/api/v1/attachments/${inlineAttachmentId}`);
      element.setAttribute("data-attachment-id", inlineAttachmentId);
      element.setAttribute("alt", imageAlt.slice(0, 180));
      element.setAttribute("loading", "lazy");
      element.setAttribute("contenteditable", "false");
    }
    if (element.tagName === "SPAN" && INLINE_ATTACHMENT_ID_PATTERN.test(inlineAttachmentId)) {
      element.setAttribute("data-inline-attachment-id", inlineAttachmentId);
      element.setAttribute("contenteditable", "false");
    }
    if (element.tagName === "BUTTON") {
      if (!INLINE_ATTACHMENT_ID_PATTERN.test(inlineAttachmentId)) {
        element.remove();
        return;
      }
      element.setAttribute("type", "button");
      element.setAttribute("data-delete-attachment-id", inlineAttachmentId);
      element.setAttribute("contenteditable", "false");
      element.setAttribute("aria-label", "删除图片");
    }
  });
  return parsed.body.innerHTML.replace(/\u200B/g, "");
}

export function richNoteHtmlHasPersistableContent(html: string): boolean {
  return Boolean(noteToPlainText(`${RICH_NOTE_PREFIX}${html}`) || /<(?:hr|img|input)(?:\s|>)/i.test(html));
}

function formatMarkdownBold(root: ParentNode): boolean {
  const ownerDocument = root instanceof Document ? root : root.ownerDocument;
  if (!ownerDocument) return false;
  const walker = ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    if (current instanceof Text) textNodes.push(current);
    current = walker.nextNode();
  }

  let changed = false;
  textNodes.forEach((textNode) => {
    if (textNode.parentElement?.closest('strong, b, [data-markdown-marker="bold"], [contenteditable="false"]')) return;
    const parts = splitMarkdownBoldText(textNode.data);
    if (!parts.some((part) => part.strong)) return;
    const fragment = ownerDocument.createDocumentFragment();
    parts.forEach((part) => {
      if (part.strong) {
        const openingMarker = ownerDocument.createElement("span");
        openingMarker.setAttribute("data-markdown-marker", "bold");
        openingMarker.textContent = "**";
        const strong = ownerDocument.createElement("strong");
        strong.textContent = part.text;
        const closingMarker = openingMarker.cloneNode(true);
        fragment.append(openingMarker, strong, closingMarker);
      } else if (part.text) {
        fragment.appendChild(ownerDocument.createTextNode(part.text));
      }
    });
    textNode.replaceWith(fragment);
    changed = true;
  });
  return changed;
}

function noteEditorHtml(note: string): string {
  const html = note.startsWith(RICH_NOTE_PREFIX)
    ? sanitizeRichNoteHtml(note.slice(RICH_NOTE_PREFIX.length))
    : escapeNoteHtml(note).replace(/\r?\n/g, "<br>");
  const parsed = new DOMParser().parseFromString(html, "text/html");
  formatMarkdownBold(parsed.body);
  return parsed.body.innerHTML;
}

export type RichNoteEditorHandle = {
  insertImageFile: (file: File) => Promise<void>;
  insertUploadedImage: (attachment: Attachment) => void;
  insertUploadedFile: (attachment: Attachment) => void;
  rememberDropPosition: (x: number, y: number) => void;
};

const RichNoteEditor = forwardRef<RichNoteEditorHandle, {
  taskId: string;
  value: string;
  toolbarOpen: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
  onPasteImage: (file: File) => Promise<Attachment | null>;
  onPasteFiles: (files: File[]) => Promise<void>;
  onDeleteImage: (attachmentId: string) => Promise<boolean>;
}>(function RichNoteEditor({
  taskId,
  value,
  toolbarOpen,
  onChange,
  onBlur,
  onPasteImage,
  onPasteFiles,
  onDeleteImage
}, ref) {
  const editorRef = useRef<HTMLDivElement>(null);
  const savedSelectionRef = useRef<Range | null>(null);
  const loadedTaskIdRef = useRef(taskId);
  const emittedNoteRef = useRef<string | null>(null);
  const editingListRef = useRef(false);
  const [previewImage, setPreviewImage] = useState<{ src: string; alt: string } | null>(null);
  const [listState, setListState] = useState<RichNoteListState>({ checklist: false, unorderedList: false, orderedList: false });
  const [highlightColor, setHighlightColor] = useState<NoteHighlightColor>(NOTE_HIGHLIGHTS[0].color);
  const [highlightMenu, setHighlightMenu] = useState<{ left: number; top: number } | null>(null);
  const highlightButtonRef = useRef<HTMLButtonElement>(null);
  const highlightMenuRef = useRef<HTMLDivElement>(null);
  const highlightSelectionRef = useRef<Range | null>(null);

  useEffect(() => { setHighlightMenu(null); }, [taskId, toolbarOpen]);
  useEffect(() => {
    if (!highlightMenu) return;
    highlightMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const close = () => setHighlightMenu(null);
    const outside = (event: PointerEvent) => {
      if (!highlightButtonRef.current?.contains(event.target as Node)
        && !highlightMenuRef.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      highlightButtonRef.current?.focus({ preventScroll: true });
    };
    const scroll = (event: Event) => {
      if (!highlightMenuRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [highlightMenu]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const nextHtml = noteEditorHtml(value);
    const taskChanged = loadedTaskIdRef.current !== taskId;
    // Do not replace the DOM in response to our own sanitized value: that
    // destroys the native undo history/caret (and transient empty list rows).
    if (!taskChanged && emittedNoteRef.current === value) return;
    if (taskChanged || editor.innerHTML !== nextHtml) {
      editor.innerHTML = nextHtml;
      savedSelectionRef.current = null;
      setListState({ checklist: false, unorderedList: false, orderedList: false });
    }
    loadedTaskIdRef.current = taskId;
    emittedNoteRef.current = null;
  }, [taskId, value]);

  function serializedNote(): string {
    const editor = editorRef.current;
    if (!editor) return value;
    const html = sanitizeRichNoteHtml(editor.innerHTML);
    const richNote = `${RICH_NOTE_PREFIX}${html}`;
    return richNoteHtmlHasPersistableContent(html) ? richNote : "";
  }

  function emitChange() {
    const note = serializedNote();
    emittedNoteRef.current = note;
    onChange(note);
  }

  function refreshListState(selection = window.getSelection()) {
    const editor = editorRef.current;
    if (!editor || !selection?.anchorNode || !editor.contains(selection.anchorNode)) return;
    setListState(richNoteListStateAtSelection(editor, selection));
  }

  function rememberSelection(): Range | null {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount) return savedSelectionRef.current;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return savedSelectionRef.current;
    savedSelectionRef.current = range.cloneRange();
    refreshListState(selection);
    return savedSelectionRef.current;
  }

  function restoreSelection(preferred: Range | null): Range {
    const editor = editorRef.current!;
    const range = preferred && editor.contains(preferred.commonAncestorContainer)
      ? preferred.cloneRange()
      : document.createRange();
    if (!preferred || !editor.contains(preferred.commonAncestorContainer)) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    if (selection) refreshListState(selection);
    return range;
  }

  async function insertImageFile(file: File): Promise<void> {
    const editor = editorRef.current;
    if (!editor) return;
    const insertionRange = rememberSelection()?.cloneRange() ?? null;
    const attachment = await onPasteImage(file);
    if (!attachment) return;
    insertUploadedImage(attachment, insertionRange);
  }

  function insertUploadedImage(attachment: Attachment, insertionRange = savedSelectionRef.current) {
    insertUploadedAttachment(attachment, insertionRange, true);
  }

  function insertUploadedFile(attachment: Attachment) {
    insertUploadedAttachment(attachment, savedSelectionRef.current, false);
  }

  function insertUploadedAttachment(attachment: Attachment, insertionRange: Range | null, image: boolean) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const range = restoreSelection(insertionRange);
    const nextRange = image ? insertInlineImageAtRange(range, attachment) : insertInlineFileAtRange(range, attachment);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(nextRange);
    savedSelectionRef.current = nextRange.cloneRange();
    emitChange();
  }

  function rememberDropPosition(x: number, y: number) {
    const position = document.caretPositionFromPoint?.(x, y);
    const range = position ? document.createRange() : document.caretRangeFromPoint?.(x, y);
    if (position) range?.setStart(position.offsetNode, position.offset);
    if (!range || !editorRef.current?.contains(range.startContainer)) return;
    const element = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const attached = element?.closest('[contenteditable="false"]');
    if (attached) range.setStartAfter(attached);
    range.collapse(true);
    savedSelectionRef.current = range;
  }
  useImperativeHandle(ref, () => ({ insertImageFile, insertUploadedImage, insertUploadedFile, rememberDropPosition }));

  function runCommand(command: string, commandValue?: string) {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    restoreSelection(savedSelectionRef.current);
    const before = editor.innerHTML;
    document.execCommand(command, false, commandValue);
    if (editor.innerHTML !== before) emitChange();
    rememberSelection();
  }

  function runListCommand(kind: "ul" | "ol") {
    const editor = editorRef.current;
    if (!editor) return;
    const saved = savedSelectionRef.current?.cloneRange() ?? null;
    editor.focus();
    restoreSelection(saved);
    const selection = window.getSelection();
    if (!selection) return;
    const before = editor.innerHTML;
    editingListRef.current = true;
    try {
      if (!insertListOnContinuationLineAtSelection(editor, selection, kind, true)
        && !(kind === "ol" && insertOrderedListBeforeFollowingAtSelection(editor, selection, true))) {
        const command = kind === "ul" ? "insertUnorderedList" : "insertOrderedList";
        const executed = document.execCommand(command, false);
        if (!executed && editor.innerHTML === before) toggleListAtSelection(editor, selection, kind);
      }
    } finally { editingListRef.current = false; }
    if (editor.innerHTML !== before) emitChange();
    rememberSelection();
  }

  function runIndent(outdent = false) {
    const editor = editorRef.current;
    if (!editor) return false;
    const saved = savedSelectionRef.current?.cloneRange() ?? null;
    editor.focus();
    restoreSelection(saved);
    const selection = window.getSelection();
    if (!selection) return false;
    editingListRef.current = true;
    let changed = false;
    try { changed = indentRichNoteAtSelection(editor, selection, outdent, true); }
    finally { editingListRef.current = false; }
    if (changed) emitChange();
    rememberSelection();
    return changed;
  }

  function openHighlightMenu() {
    if (highlightMenu) { setHighlightMenu(null); return; }
    const button = highlightButtonRef.current;
    if (!button) return;
    highlightSelectionRef.current = rememberSelection()?.cloneRange() ?? null;
    const rect = button.getBoundingClientRect();
    const width = 170;
    const height = 50;
    setHighlightMenu({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(rect.top >= height + 8 ? rect.top - height - 6 : rect.bottom + 6, window.innerHeight - height - 8))
    });
  }

  function applyHighlight(color: NoteHighlightColor | null) {
    const editor = editorRef.current;
    if (!editor) return;
    const saved = highlightSelectionRef.current?.cloneRange() ?? null;
    setHighlightMenu(null);
    if (color) setHighlightColor(color);
    editor.focus();
    const range = restoreSelection(saved);
    if (!color && range.collapsed) {
      const anchor = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
      const active = anchor?.closest<HTMLElement>('mark, [style*="background-color"]');
      if (active && editor.contains(active)) {
        // Chrome keeps inheriting the surrounding highlight at a collapsed
        // caret. Split it here so typing resumes outside, without jumping
        // past the rest of the highlighted text.
        const tail = range.cloneRange();
        tail.setEnd(active, active.childNodes.length);
        const after = active.cloneNode(false) as HTMLElement;
        after.append(tail.extractContents());
        const plain = document.createTextNode("\u200B");
        active.after(plain, after);
        if (!after.textContent && !after.querySelector("img, input")) after.remove();
        range.setStart(plain, 1);
        range.collapse(true);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
    }
    document.execCommand("hiliteColor", false, color ?? "transparent");
    emitChange();
    rememberSelection();
  }

  function insertChecklist() {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    restoreSelection(savedSelectionRef.current);
    const selection = window.getSelection();
    if (!selection) return;
    if (toggleChecklistAtSelection(editor, selection)) emitChange();
    rememberSelection();
  }

  function insertHorizontalRule() {
    editorRef.current?.focus();
    document.execCommand("insertHorizontalRule", false);
    emitChange();
  }

  function convertTypedHorizontalRule(): boolean {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.isCollapsed || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
    const textNode = selection.anchorNode.nodeType === Node.TEXT_NODE ? selection.anchorNode : null;
    if (!textNode || !/^-{4,5}$/.test(textNode.textContent ?? "")) return false;
    const parent = textNode.parentElement;
    const block = parent && parent !== editor && ["DIV", "P"].includes(parent.tagName) && parent.textContent === textNode.textContent
      ? parent
      : null;
    if (!block && parent !== editor) return false;
    const target: Node = block ?? textNode;
    const rule = document.createElement("hr");
    const nextLine = document.createElement("div");
    nextLine.appendChild(document.createElement("br"));
    const container = target.parentNode;
    if (!container) return false;
    container.insertBefore(rule, target);
    container.insertBefore(nextLine, target);
    container.removeChild(target);
    const range = document.createRange();
    range.setStart(nextLine, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    emitChange();
    return true;
  }

  function convertTypedMarkdownBold(): boolean {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.isCollapsed || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
    const textNode = selection.anchorNode.nodeType === Node.TEXT_NODE ? selection.anchorNode as Text : null;
    if (!textNode || textNode.parentElement?.closest('strong, b, [data-markdown-marker="bold"]')) return false;
    const caretOffset = selection.anchorOffset;
    const match = textNode.data.slice(0, caretOffset).match(/\*\*([^*\r\n]+?)\*\*$/);
    if (!match) return false;
    const matchStart = caretOffset - match[0].length;
    const before = document.createTextNode(textNode.data.slice(0, matchStart));
    const openingMarker = document.createElement("span");
    openingMarker.setAttribute("data-markdown-marker", "bold");
    openingMarker.textContent = "**";
    const strong = document.createElement("strong");
    strong.textContent = match[1];
    const closingMarker = openingMarker.cloneNode(true);
    const after = document.createTextNode(textNode.data.slice(caretOffset));
    textNode.replaceWith(before, openingMarker, strong, closingMarker, after);
    const range = document.createRange();
    range.setStart(after, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }

  function convertTypedOrderedList(): boolean {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection) return false;
    editingListRef.current = true;
    let converted = false;
    try { converted = convertTypedOrderedListAtSelection(editor, selection, true); }
    finally { editingListRef.current = false; }
    if (!converted) return false;
    emitChange();
    return true;
  }

  function removeListMarker(emptyOnly = false): boolean {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || editingListRef.current) return false;
    editingListRef.current = true;
    let changed = false;
    try { changed = handleListBackspaceAtSelection(editor, selection, true, emptyOnly); }
    finally { editingListRef.current = false; }
    if (changed) { emitChange(); rememberSelection(); }
    return changed;
  }

  // iOS software keyboards may emit beforeinput without a Backspace keydown.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const onBeforeInput = (event: InputEvent) => {
      if (event.cancelable && !event.isComposing
        && ["deleteContentBackward", "deleteContentForward"].includes(event.inputType)
        && removeListMarker(event.inputType === "deleteContentForward")) event.preventDefault();
    };
    editor.addEventListener("beforeinput", onBeforeInput);
    return () => editor.removeEventListener("beforeinput", onBeforeInput);
  });

  const keepSelection = (event: React.MouseEvent<HTMLButtonElement>) => {
    rememberSelection();
    event.preventDefault();
  };

  return <><div className="rich-note-shell">
    {toolbarOpen && <div className="rich-note-toolbar" role="toolbar" aria-label="备注格式">
      <button type="button" title="标题" aria-label="标题" onMouseDown={keepSelection} onClick={() => runCommand("formatBlock", "h2")}><Heading2 size={18} /></button>
      <span className="rich-note-divider" />
      <button type="button" title="粗体" aria-label="粗体" onMouseDown={keepSelection} onClick={() => runCommand("bold")}><Bold size={18} /></button>
      <button ref={highlightButtonRef} type="button" title="荧光笔颜色" aria-label="高亮" aria-expanded={Boolean(highlightMenu)} aria-haspopup="dialog" style={{ color: highlightColor }} onMouseDown={keepSelection} onClick={openHighlightMenu}><Highlighter size={18} /></button>
      <span className="rich-note-divider" />
      <button type="button" className={listState.checklist ? "is-active" : ""} title="检查清单" aria-label="检查清单" aria-pressed={listState.checklist} onMouseDown={keepSelection} onClick={insertChecklist}><ListTodo size={18} /></button>
      <button type="button" className={listState.unorderedList ? "is-active" : ""} title="项目符号" aria-label="项目符号" aria-pressed={listState.unorderedList} onMouseDown={keepSelection} onClick={() => runListCommand("ul")}><List size={18} /></button>
      <button type="button" className={listState.orderedList ? "is-active" : ""} title="编号列表" aria-label="编号列表" aria-pressed={listState.orderedList} onMouseDown={keepSelection} onClick={() => runListCommand("ol")}><ListOrdered size={18} /></button>
      <span className="rich-note-divider" />
      <button type="button" title="减少缩进（Shift+Tab）" aria-label="减少缩进" onMouseDown={keepSelection} onClick={() => runIndent(true)}><IndentDecrease size={18} /></button>
      <button type="button" title="增加缩进（Tab）" aria-label="增加缩进" onMouseDown={keepSelection} onClick={() => runIndent()}><IndentIncrease size={18} /></button>
      <span className="rich-note-divider" />
      <button type="button" title="斜体" aria-label="斜体" onMouseDown={keepSelection} onClick={() => runCommand("italic")}><Italic size={18} /></button>
      <button type="button" title="下划线" aria-label="下划线" onMouseDown={keepSelection} onClick={() => runCommand("underline")}><Underline size={18} /></button>
      <button type="button" title="删除线" aria-label="删除线" onMouseDown={keepSelection} onClick={() => runCommand("strikeThrough")}><Strikethrough size={18} /></button>
      <span className="rich-note-divider" />
      <button type="button" title="水平分割线" aria-label="水平分割线" onMouseDown={keepSelection} onClick={insertHorizontalRule}><Minus size={19} /></button>
      <button type="button" title="撤销" aria-label="撤销" onMouseDown={keepSelection} onClick={() => runCommand("undo")}><Undo2 size={18} /></button>
      <button type="button" title="清除格式" aria-label="清除格式" onMouseDown={keepSelection} onClick={() => runCommand("removeFormat")}><RemoveFormatting size={18} /></button>
    </div>}
    <div
      ref={editorRef}
      className="rich-note-editor"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label="任务备注"
      aria-multiline="true"
      data-placeholder="添加备注…"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if ((event.key === "Backspace" || event.key === "Delete") && !event.ctrlKey && !event.metaKey && !event.altKey
          && removeListMarker(event.key === "Delete")) {
          event.preventDefault();
          return;
        }
        if (event.key === "Tab") {
          rememberSelection();
          event.preventDefault();
          runIndent(event.shiftKey);
          return;
        }
        if (event.key !== "Enter") return;
        const editor = editorRef.current;
        const selection = window.getSelection();
        if (!editor || !selection || !handleChecklistEnterAtSelection(editor, selection)) return;
        event.preventDefault();
        emitChange();
        rememberSelection();
      }}
      onInput={(event) => {
        if (editingListRef.current) return;
        const input = event.nativeEvent as InputEvent;
        // Undo must restore the literal prefix, not immediately autoformat it again.
        if (input.isComposing || input.inputType?.startsWith("history")) {
          if (input.inputType?.startsWith("history")) {
            cleanupIndentTransaction(event.currentTarget);
            for (const node of event.currentTarget.querySelectorAll('[data-note-indent-start], [data-note-indent-end]')) {
              node.removeAttribute('data-note-indent-start'); node.removeAttribute('data-note-indent-end');
            }
          }
          emitChange(); rememberSelection(); return;
        }
        if (!convertTypedHorizontalRule() && !convertTypedOrderedList()) {
          convertTypedMarkdownBold();
          emitChange();
        }
        rememberSelection();
      }}
      onBlur={() => {
        rememberSelection();
        emitChange();
        onBlur();
      }}
      onFocus={rememberSelection}
      onKeyUp={rememberSelection}
      onMouseUp={rememberSelection}
      onPaste={(event) => {
        const files = Array.from(event.clipboardData.files);
        if (files.some(file => documentAttachmentKind(file.name) === "pdf")) {
          event.preventDefault(); rememberSelection(); void onPasteFiles(files); return;
        }
        const image = clipboardImageFile(event.clipboardData.items);
        if (image) {
          event.preventDefault();
          void insertImageFile(image);
          return;
        }
        event.preventDefault();
        const clipboardHtml = event.clipboardData.getData("text/html");
        const html = clipboardHtml ? sanitizeRichNoteHtml(normalizeNoteClipboardHtml(clipboardHtml)) : "";
        if (richNoteHtmlHasPersistableContent(html)) {
          document.execCommand("insertHTML", false, html);
        } else {
          document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
        }
        emitChange();
        rememberSelection();
      }}
      onClick={(event) => {
        const deleteButton = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button[data-delete-attachment-id]") : null;
        if (deleteButton) {
          event.preventDefault();
          event.stopPropagation();
          const attachmentId = deleteButton.dataset.deleteAttachmentId;
          if (attachmentId) void onDeleteImage(attachmentId).then((deleted) => {
            if (!deleted) return;
            deleteButton.closest("[data-inline-attachment-id], [data-inline-file-id]")?.remove();
            emitChange();
            window.setTimeout(onBlur, 0);
          });
          return;
        }
        if (event.target instanceof HTMLImageElement && event.target.dataset.attachmentId) {
          setPreviewImage({ src: event.target.src, alt: event.target.alt || "任务图片" });
          return;
        }
        if (event.target instanceof HTMLInputElement && event.target.type === "checkbox") {
          if (event.target.checked) event.target.setAttribute("checked", "");
          else event.target.removeAttribute("checked");
          emitChange();
        }
      }}
    />
  </div>
  {highlightMenu && toolbarOpen && createPortal(<div ref={highlightMenuRef} className="note-highlight-menu" role="dialog" aria-label="荧光笔颜色" style={highlightMenu}>
    <div className="note-highlight-colors">
      {NOTE_HIGHLIGHTS.map(item => <button key={item.id} type="button" title={item.label} aria-label={`${item.label}荧光笔`} aria-pressed={highlightColor === item.color} onMouseDown={event => event.preventDefault()} onClick={() => applyHighlight(item.color)}>
        <span className="note-highlight-swatch" style={{ backgroundColor: item.color }} aria-hidden="true" />
      </button>)}
      <button type="button" className="note-highlight-clear" title="清除高亮" aria-label="清除高亮" onMouseDown={event => event.preventDefault()} onClick={() => applyHighlight(null)}><Eraser size={19} aria-hidden="true" /></button>
    </div>
  </div>, document.body)}
  {previewImage && createPortal(<div className="task-image-preview" role="dialog" aria-modal="true" aria-label={`图片预览 ${previewImage.alt}`} onClick={() => setPreviewImage(null)}>
    <div className="task-image-preview-body" onClick={(event) => event.stopPropagation()}>
      <img src={previewImage.src} alt={previewImage.alt} decoding="async" />
      <button className="task-image-preview-close" type="button" title="关闭图片" aria-label="关闭图片预览" onClick={() => setPreviewImage(null)}><X size={22} /></button>
    </div>
  </div>, document.body)}
  </>;
});

export function TaskAttachments({
  attachments,
  inlineImageIds = [],
  inlineFileIds = [],
  deletingId,
  onDelete
}: {
  attachments: Attachment[];
  inlineImageIds?: string[];
  inlineFileIds?: string[];
  deletingId: string | null;
  onDelete: (attachment: Attachment) => void;
}) {
  const [previewId, setPreviewId] = useState<string | null>(null);
  const inlineImageIdSet = new Set(inlineImageIds);
  const images = attachments.filter((attachment) => isPreviewImage(attachment) && !inlineImageIdSet.has(attachment.id));
  const files = attachments.filter((attachment) => !isPreviewImage(attachment) && !inlineFileIds.includes(attachment.id));
  const preview = images.find((attachment) => attachment.id === previewId) ?? null;

  useEffect(() => {
    if (!preview) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewId(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [preview]);

  if (images.length === 0 && files.length === 0) return null;

  return <><section className="task-attachments" aria-label="任务附件">
    {images.length > 0 && <div className="task-image-gallery">
      {images.filter((attachment) => attachment.id !== previewId).map((attachment) => <figure className="task-image-card" key={attachment.id}>
        <button className="task-image-open" type="button" aria-label={`预览图片 ${attachment.originalName}`} onClick={() => setPreviewId(attachment.id)}>
          <img src={`/api/v1/attachments/${attachment.id}`} alt={attachment.originalName} loading="lazy" decoding="async" />
        </button>
        <button className="task-image-delete" type="button" title="删除图片" aria-label={`删除图片 ${attachment.originalName}`} disabled={deletingId === attachment.id} onClick={() => onDelete(attachment)}>
          <Trash2 size={16} />
        </button>
      </figure>)}
    </div>}
    {files.length > 0 && <div className="attachment-list">
      {files.map((attachment) => <div key={attachment.id}>
        <a href={documentAttachmentKind(attachment.originalName) === "pdf" ? pdfPreviewHref(attachment.id) : `/api/v1/attachments/${attachment.id}`} target="_blank" rel="noreferrer"><span>{attachment.originalName}</span><small>{attachmentSizeLabel(attachment.size)}</small></a>
        <button type="button" title="删除附件" aria-label={`删除附件 ${attachment.originalName}`} disabled={deletingId === attachment.id} onClick={() => onDelete(attachment)}><Trash2 size={15} /></button>
      </div>)}
    </div>}
  </section>
  {preview && createPortal(<div className="task-image-preview" role="dialog" aria-modal="true" aria-label={`图片预览 ${preview.originalName}`} onClick={() => setPreviewId(null)}>
    <div className="task-image-preview-body" onClick={(event) => event.stopPropagation()}>
      <img src={`/api/v1/attachments/${preview.id}`} alt={preview.originalName} decoding="async" />
      <button className="task-image-preview-close" type="button" title="关闭图片" aria-label="关闭图片预览" onClick={() => setPreviewId(null)}><X size={22} /></button>
    </div>
  </div>, document.body)}
  </>;
}

export function shouldBlankDefaultTaskTitle(_calendarPopover: boolean, title: string): boolean {
  return ["新任务", "无标题"].includes(title.trim());
}

export function shouldRestoreDefaultTaskTitle(
  calendarPopover: boolean,
  untitled: boolean,
  title: string
): boolean {
  return untitled && shouldBlankDefaultTaskTitle(calendarPopover, title);
}

export function TaskTitleInput({
  calendarPopover,
  isNew,
  title,
  untitled,
  onUntitledChange,
  onTitleChange,
  onSave
}: {
  calendarPopover: boolean;
  isNew: boolean;
  title: string;
  untitled: boolean;
  onUntitledChange: (untitled: boolean) => void;
  onTitleChange: (title: string) => void;
  onSave: () => void;
}) {
  return <input
    className="detail-title"
    value={untitled ? "" : title}
    placeholder={calendarPopover ? "准备做什么？" : undefined}
    autoFocus={calendarPopover && isNew}
    onFocus={() => {
      if (shouldBlankDefaultTaskTitle(calendarPopover, title)) onUntitledChange(true);
    }}
    onChange={(event) => {
      onUntitledChange(false);
      onTitleChange(event.target.value);
    }}
    onBlur={() => {
      if (shouldRestoreDefaultTaskTitle(calendarPopover, untitled, title)) {
        onUntitledChange(false);
        return;
      }
      onSave();
    }}
  />;
}

function TaskDetail({
  task,
  tasks,
  lists,
  tags,
  onClose,
  onDeleted,
  onAddSubtask,
  calendarPopover = false,
  isNew = false
}: {
  task: Task;
  tasks: Task[];
  lists: TaskList[];
  tags: Tag[];
  onClose: () => void;
  onDeleted: () => void;
  onAddSubtask?: (parent: Task) => void;
  calendarPopover?: boolean;
  isNew?: boolean;
}) {
  const [draft, setDraft] = useState<Task>(task);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const saveInFlight = useRef<Promise<boolean> | null>(null);
  const draftDirtyRef = useRef(false);
  const draftRef = useRef<Task>(task);
  const draftBaseRef = useRef<Task>(task);
  const editRevisionRef = useRef(0);
  const activeTaskIdRef = useRef(task.id);
  const [untitled, setUntitled] = useState(isNew && task.title === "新日程");
  const [calendarMoreOpen, setCalendarMoreOpen] = useState(false);
  const [calendarOptionMenu, setCalendarOptionMenu] = useState<"priority" | "recurrence" | "reminder" | "tags" | null>(null);
  const calendarMoreButtonRef = useRef<HTMLButtonElement>(null);
  const calendarMoreMenuRef = useRef<HTMLDivElement>(null);
  const calendarOptionMenuRef = useRef<HTMLDivElement>(null);
  const richNoteEditorRef = useRef<RichNoteEditorHandle>(null);
  const [calendarMorePosition, setCalendarMorePosition] = useState({ left: 12, bottom: 0, width: 220 });
  const [calendarOptionPosition, setCalendarOptionPosition] = useState({ left: 12, top: 12, width: 200 });
  const [schedulePickerOpen, setSchedulePickerOpen] = useState(false);
  const [formatToolbarOpen, setFormatToolbarOpen] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [officeOpening, setOfficeOpening] = useState(false);
  const [officeLink, setOfficeLink] = useState<string | null>(null);
  const officeOpeningRef = useRef(false);
  const [imageUploading, setImageUploading] = useState(false);
  const [fileUploading, setFileUploading] = useState(false);
  const [fileDragOver, setFileDragOver] = useState(false);
  const fileUploadRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadGenerationRef = useRef(0);
  const attachmentRevisionRef = useRef(0);
  const [deletingAttachmentId, setDeletingAttachmentId] = useState<string | null>(null);
  const inlineImageIds = useMemo(() => inlineImageAttachmentIds(draft.note), [draft.note]);
  const inlineFileIds = useMemo(() => inlineFileAttachmentIds(draft.note), [draft.note]);
  const [calendarPopoverSize, setCalendarPopoverSize] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const calendarGestureCleanupRef = useRef<(() => void) | null>(null);
  const [calendarPopoverMoving, setCalendarPopoverMoving] = useState(false);

  useEffect(() => {
    activeTaskIdRef.current = task.id;
    setOfficeLink(null);
    draftDirtyRef.current = false;
    draftRef.current = task;
    draftBaseRef.current = task;
    editRevisionRef.current = 0;
    setDraft(task);
    setSaveState("idle");
    setUntitled(isNew && task.title === "新日程");
    setCalendarMoreOpen(false);
    setCalendarOptionMenu(null);
    setFormatToolbarOpen(false);
    calendarGestureCleanupRef.current?.();
    setCalendarPopoverSize(null);
    setAttachments([]);
    setAttachmentError("");
    setImageUploading(false);
    setFileUploading(false);
    setFileDragOver(false);
    fileUploadRef.current = false;
    uploadGenerationRef.current += 1;
    setDeletingAttachmentId(null);
  }, [task.id, isNew]);

  useEffect(() => {
    if (activeTaskIdRef.current !== task.id || draftDirtyRef.current || saveInFlight.current) return;
    setDraft((current) => {
      if (current.updatedAt === task.updatedAt && current.version === task.version) return current;
      draftRef.current = task;
      draftBaseRef.current = task;
      return task;
    });
  }, [task.id, task.updatedAt, task.version]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      const revision = ++attachmentRevisionRef.current;
      void getAttachments(task.id)
        .then((items) => {
          if (active && attachmentRevisionRef.current === revision) setAttachments(items);
        })
        .catch((error) => {
          if (active) setAttachmentError(error instanceof Error ? error.message : "图片加载失败");
        });
    };
    refresh();
    window.addEventListener("my-checklist:remote-change", refresh);
    return () => {
      active = false;
      window.removeEventListener("my-checklist:remote-change", refresh);
    };
  }, [task.id]);

  useEffect(() => {
    if (!calendarPopover) return;
    const keepInViewport = () => {
      calendarGestureCleanupRef.current?.();
      setCalendarPopoverSize((current) => {
        // Return to the responsive layout when switching to a phone-sized view.
        if (!current || window.innerWidth <= 760) return null;
        const width = Math.min(current.width, window.innerWidth - 48);
        const height = Math.min(current.height, window.innerHeight - 48);
        return {
          width, height,
          left: Math.max(24, Math.min(current.left, window.innerWidth - width - 24)),
          top: Math.max(24, Math.min(current.top, window.innerHeight - height - 24))
        };
      });
    };
    window.addEventListener("resize", keepInViewport);
    return () => {
      calendarGestureCleanupRef.current?.();
      window.removeEventListener("resize", keepInViewport);
    };
  }, [calendarPopover]);
  useEffect(() => () => { uploadGenerationRef.current += 1; }, []);
  function update<K extends keyof Task>(key: K, value: Task[K]) {
    const next = { ...draftRef.current, [key]: value };
    draftDirtyRef.current = true;
    editRevisionRef.current += 1;
    draftRef.current = next;
    setSaveState("idle");
    setDraft(next);
  }

  function applySchedule(changes: Pick<Task, "allDay" | "date" | "startAt" | "endAt" | "reminder" | "recurrence">) {
    const next = { ...draftRef.current, ...changes };
    draftDirtyRef.current = true;
    editRevisionRef.current += 1;
    draftRef.current = next;
    setSaveState("idle");
    setDraft(next);
  }

  function setAllDay(allDay: boolean) {
    if (allDay) return update("allDay", true);
    draftDirtyRef.current = true;
    editRevisionRef.current += 1;
    setSaveState("idle");
    const next = (() => {
      const current = { ...draftRef.current, reminder: draftRef.current.reminder ?? { offsetMinutes: 10 } };
      if (current.startAt) return { ...current, allDay: false, date: null };
      const start = new Date(`${current.date ?? todayKey()}T09:00:00`);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return { ...current, allDay: false, date: null, startAt: start.toISOString(), endAt: end.toISOString() };
    })();
    draftRef.current = next;
    setDraft(next);
  }

  async function save(): Promise<boolean> {
    if (saveInFlight.current) {
      const activeSave = saveInFlight.current;
      const saved = await activeSave;
      if (saveInFlight.current === activeSave) saveInFlight.current = null;
      if (!saved) return false;
      return draftDirtyRef.current ? save() : true;
    }
    if (calendarPopover && isNew && untitled) return false;
    if (!draftDirtyRef.current) return true;
    const snapshot = draftRef.current;
    const baseSnapshot = draftBaseRef.current;
    const editRevision = editRevisionRef.current;
    const normalized: Task = {
      ...snapshot,
      title: snapshot.title.trim(),
      updatedAt: new Date().toISOString(),
      recurrence: snapshot.recurrence
        ? {
            ...snapshot.recurrence,
            anchor: snapshot.allDay ? snapshot.date ?? todayKey() : snapshot.startAt ?? new Date().toISOString(),
            byWeekdays: snapshot.recurrence.frequency === "weekly"
              ? snapshot.recurrence.byWeekdays?.length ? snapshot.recurrence.byWeekdays : [new Date(snapshot.startAt ?? `${snapshot.date}T00:00:00`).getDay()]
              : undefined,
            dayOfMonth: ["monthly", "yearly"].includes(snapshot.recurrence.frequency)
              ? new Date(snapshot.startAt ?? `${snapshot.date}T00:00:00`).getDate()
              : undefined,
            month: snapshot.recurrence.frequency === "yearly"
              ? new Date(snapshot.startAt ?? `${snapshot.date}T00:00:00`).getMonth() + 1
              : undefined
          }
        : null
    };
    if (!normalized.title) return false;
    const operation = (async () => {
      setSaveState("saving");
      try {
        await saveEntity("task", normalized, baseSnapshot as unknown as Record<string, unknown>);
        if (activeTaskIdRef.current === normalized.id && editRevisionRef.current === editRevision) {
          draftDirtyRef.current = false;
          draftRef.current = normalized;
          draftBaseRef.current = normalized;
          setDraft(normalized);
          setSaveState("saved");
        } else if (activeTaskIdRef.current === normalized.id) {
          setSaveState("idle");
        }
        return true;
      } catch {
        setSaveState("error");
        return false;
      }
    })();
    saveInFlight.current = operation;
    void operation.finally(() => {
      if (saveInFlight.current === operation) saveInFlight.current = null;
    });
    return operation;
  }

  useEffect(() => registerUndoPreparation(() => isNew && untitled && !draftDirtyRef.current ? Promise.resolve(true) : save()));

  async function uploadTaskImage(file: File): Promise<Attachment | null> {
    if (fileUploadRef.current) { setAttachmentError("附件正在上传，请稍候再添加图片"); return null; }
    setAttachmentError("");
    if (!isPreviewImageType(file.type)) {
      setAttachmentError("请选择 PNG、JPG、WebP、GIF、AVIF 或 HEIC 图片");
      return null;
    }
    if (file.size > 20 * 1024 * 1024) {
      setAttachmentError("图片不能超过 20 MB");
      return null;
    }
    if (calendarPopover && isNew && (untitled || !draft.title.trim())) {
      setAttachmentError("请先填写任务标题，再添加图片");
      return null;
    }
    setImageUploading(true);
    try {
      if (!(await save())) throw new Error("请先填写并保存任务标题");
      await syncNow();
      const attachment = await uploadAttachment(task.id, file);
      attachmentRevisionRef.current += 1;
      setAttachments((current) => [...current.filter((item) => item.id !== attachment.id), attachment]);
      return attachment;
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : "图片上传失败");
      return null;
    } finally {
      setImageUploading(false);
    }
  }

  async function uploadTaskFiles(files: File[]) {
    if (!files.length) return;
    if (fileUploadRef.current || imageUploading) {
      setAttachmentError("附件正在上传，请稍候再添加");
      return;
    }
    if (calendarPopover && isNew && (untitled || !draftRef.current.title.trim())) {
      setAttachmentError("请先填写任务标题，再添加附件");
      return;
    }
    const errors = files.flatMap(file => {
      const error = taskAttachmentError(file);
      return error ? [`${file.name}：${error}`] : [];
    });
    const valid = files.filter(file => !taskAttachmentError(file));
    setAttachmentError(errors.join("；"));
    if (!valid.length) return;
    fileUploadRef.current = true;
    setFileUploading(true);
    const generation = uploadGenerationRef.current;
    const current = () => generation === uploadGenerationRef.current;
    const targetId = task.id;
    try {
      if (!(await save())) throw new Error("请先填写并保存任务标题");
      if (!current()) return;
      await syncNow();
      for (const file of valid) {
        if (!current()) break;
        try {
          const attachment = await uploadAttachment(targetId, file);
          if (!current()) break;
          attachmentRevisionRef.current += 1;
          setAttachments(items => [...items.filter(item => item.id !== attachment.id), attachment]);
          if (isPreviewImage(attachment)) richNoteEditorRef.current?.insertUploadedImage(attachment);
          else richNoteEditorRef.current?.insertUploadedFile(attachment);
        } catch (error) {
          errors.push(`${file.name}：${error instanceof Error ? error.message : "附件上传失败"}`);
        }
      }
      if (current()) {
        if (!(await save())) errors.push("附件已上传，备注保存失败，请重试保存");
        else {
          // Finish syncing the inserted link before enabling the next file action.
          try { await syncNow(); }
          catch { errors.push("附件已上传，备注已保存在本机，联网后会继续同步"); }
        }
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "附件上传失败");
    } finally {
      if (current()) {
        fileUploadRef.current = false;
        setFileUploading(false);
        setAttachmentError(errors.join("；"));
      }
    }
  }

  const attachmentControl = <>
    <button type="button" className={calendarPopover ? "calendar-image-upload" : "upload-button"} disabled={fileUploading || imageUploading}
      onClick={() => fileInputRef.current?.click()} aria-label="添加图片或附件" title={fileUploading || imageUploading ? "上传中…" : "添加图片、PDF、Word 或 Excel（每个不超过 20 MB）"}>
      <ImagePlus size={calendarPopover ? 20 : 17} />{!calendarPopover && <span>{fileUploading || imageUploading ? "上传中…" : "添加图片或附件"}</span>}
    </button>
    <input ref={fileInputRef} className="task-file-input" type="file" aria-label="选择图片、PDF、Word 或 Excel" accept={TASK_ATTACHMENT_ACCEPT} multiple disabled={fileUploading || imageUploading}
      onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; void uploadTaskFiles(files); }} />
  </>;

  async function removeTaskAttachment(attachment: Attachment): Promise<boolean> {
    setAttachmentError("");
    setDeletingAttachmentId(attachment.id);
    try {
      await deleteAttachment(attachment.id);
      markAttachmentDeletedForUndo(attachment.id);
      setAttachments((current) => current.filter((item) => item.id !== attachment.id));
      return true;
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : "附件删除失败");
      return false;
    } finally {
      setDeletingAttachmentId(null);
    }
  }

  const recurrenceValue = draft.recurrence?.frequency ?? "none";
  const scheduleDate = draft.allDay
    ? parseISO(draft.date ?? todayKey())
    : new Date(draft.startAt ?? new Date().toISOString());
  const hasSchedule = Boolean(draft.allDay ? draft.date : draft.startAt);
  const isOverdue = hasSchedule && draft.status === "active" && isBefore(scheduleDate, startOfDay(new Date()));
  const scheduleLabel = calendarScheduleLabel(scheduleDate, draft.allDay);
  const parentTask = draft.parentId
    ? tasks.find((candidate) => candidate.id === draft.parentId && !candidate.deletedAt) ?? null
    : null;

  async function toggleCalendarCompletion() {
    const completed = draft.status !== "completed";
    const updated: Task = {
      ...draft,
      status: completed ? "completed" : "active",
      completedAt: completed ? new Date().toISOString() : null
    };
    setUntitled(false);
    setSaveState("saving");
    try {
      await saveEntity("task", updated, draftBaseRef.current as unknown as Record<string, unknown>);
      draftDirtyRef.current = false;
      draftRef.current = updated;
      draftBaseRef.current = updated;
      setDraft(updated);
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }

  async function closeCalendarPopover() {
    if (isNew && untitled) {
      await queueDelete("task", task.id);
      void syncNow();
      onDeleted();
      return;
    }
    if (await save()) onClose();
  }

  function toggleCalendarMoreMenu() {
    if (calendarMoreOpen) {
      setCalendarMoreOpen(false);
      setCalendarOptionMenu(null);
      return;
    }
    if (!calendarMoreButtonRef.current) return;
    const rect = calendarMoreButtonRef.current.getBoundingClientRect();
    const width = Math.min(220, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
    setCalendarMorePosition({ left, bottom: window.innerHeight - rect.top + 7, width });
    setCalendarOptionMenu(null);
    setCalendarMoreOpen(true);
  }

  function beginCalendarPopoverGesture(event: ReactPointerEvent<HTMLElement>, mode: "move" | "resize") {
    if (!calendarPopover || event.button !== 0 || !event.isPrimary || window.matchMedia("(max-width: 760px)").matches) return;
    if (mode === "move" && event.target instanceof Element
      && event.target.closest("button, input, select, textarea, a, [contenteditable], [role='button']")) return;
    const popover = event.currentTarget.closest<HTMLElement>(".calendar-popover");
    if (!popover) return;

    event.preventDefault();
    event.stopPropagation();
    calendarGestureCleanupRef.current?.();

    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const start = popover.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const minWidth = Math.min(360, window.innerWidth - 48);
    const minHeight = Math.min(320, window.innerHeight - 48);
    const maxWidth = Math.max(minWidth, window.innerWidth - start.left - 24);
    const maxHeight = Math.max(minHeight, window.innerHeight - start.top - 24);

    const cleanup = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishPointer);
      window.removeEventListener("pointercancel", finishPointer);
      window.removeEventListener("blur", cleanup);
      handle.removeEventListener("lostpointercapture", finishPointer);
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      setCalendarPopoverMoving(false);
      calendarGestureCleanupRef.current = null;
    };
    const finishPointer = (endEvent: PointerEvent) => {
      if (endEvent.pointerId === pointerId) cleanup();
    };
    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      moveEvent.preventDefault();
      setCalendarPopoverSize(mode === "move" ? {
        left: Math.max(24, Math.min(window.innerWidth - start.width - 24, start.left + moveEvent.clientX - startX)),
        top: Math.max(24, Math.min(window.innerHeight - start.height - 24, start.top + moveEvent.clientY - startY)),
        width: start.width,
        height: start.height
      } : {
        left: start.left,
        top: start.top,
        width: Math.min(maxWidth, Math.max(minWidth, start.width + moveEvent.clientX - startX)),
        height: Math.min(maxHeight, Math.max(minHeight, start.height + moveEvent.clientY - startY))
      });
    };

    // Capture keeps release over the backdrop from saving/closing the window.
    handle.setPointerCapture(pointerId);
    calendarGestureCleanupRef.current = cleanup;
    setCalendarPopoverMoving(mode === "move");
    setCalendarMoreOpen(false);
    setCalendarOptionMenu(null);
    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", finishPointer);
    window.addEventListener("pointercancel", finishPointer);
    window.addEventListener("blur", cleanup);
    handle.addEventListener("lostpointercapture", finishPointer);
  }

  function openCalendarOptionMenu(
    kind: "priority" | "recurrence" | "reminder" | "tags",
    trigger: HTMLButtonElement
  ) {
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(210, window.innerWidth - 24);
    const left = rect.left >= width + 19
      ? rect.left - width - 7
      : Math.min(window.innerWidth - width - 12, rect.right + 7);
    const estimatedHeight = kind === "tags" ? 270 : 210;
    const top = Math.max(12, Math.min(rect.top, window.innerHeight - estimatedHeight - 12));
    setCalendarOptionPosition({ left, top, width });
    setCalendarOptionMenu(kind);
  }

  useEffect(() => {
    if (!calendarMoreOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (
        !calendarMoreButtonRef.current?.contains(event.target as Node)
        && !calendarMoreMenuRef.current?.contains(event.target as Node)
        && !calendarOptionMenuRef.current?.contains(event.target as Node)
      ) {
        setCalendarMoreOpen(false);
        setCalendarOptionMenu(null);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [calendarMoreOpen]);

  useEffect(() => {
    if (!calendarPopover) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (calendarOptionMenu) {
        setCalendarOptionMenu(null);
        return;
      }
      if (calendarMoreOpen) {
        setCalendarMoreOpen(false);
        return;
      }
      if (schedulePickerOpen) {
        setSchedulePickerOpen(false);
        return;
      }
      void closeCalendarPopover();
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [calendarPopover, calendarMoreOpen, calendarOptionMenu, schedulePickerOpen, draft, isNew, untitled]);

  return (
    <>
    {calendarPopover && <button
      className="calendar-auto-close"
      type="button"
      tabIndex={-1}
      aria-label="保存并关闭任务详情"
      onClick={() => void closeCalendarPopover()}
    />}
    <aside
      className={`detail-panel ${calendarPopover ? "calendar-popover" : ""} ${fileDragOver ? "file-drag-over" : ""}`}
      onClickCapture={event => {
        const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('[data-inline-file-id] a, .attachment-list a') : null;
        if (!link) return;
        const id = new URL(link.href, window.location.origin).pathname.match(/^\/api\/v1\/attachments\/([a-zA-Z0-9-]+)$/)?.[1];
        const attachment = attachments.find(item => item.id === id);
        if (!id || !attachment || !/\.(xlsx?|docx?)$/i.test(attachment.originalName)) return;
        event.preventDefault(); event.stopPropagation();
        if (officeOpeningRef.current) return;
        const openingTaskId = task.id;
        officeOpeningRef.current = true;
        setOfficeOpening(true); setOfficeLink(null); setAttachmentError('');
        void prepareOfficeAttachment(id).then(url => {
          if (activeTaskIdRef.current !== openingTaskId) return;
          setOfficeLink(url);
          window.location.assign(url);
        }).catch(error => {
          if (activeTaskIdRef.current === openingTaskId) setAttachmentError(error instanceof Error ? error.message : '无法打开附件，请稍后重试');
        }).finally(() => { officeOpeningRef.current = false; setOfficeOpening(false); });
      }}
      onDragOverCapture={event => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault(); event.stopPropagation();
        event.dataTransfer.dropEffect = fileUploading || imageUploading ? "none" : "copy";
        setFileDragOver(true);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setFileDragOver(false);
      }}
      onDropCapture={event => {
        if (!Array.from(event.dataTransfer.types).includes("Files")) return;
        event.preventDefault(); event.stopPropagation(); setFileDragOver(false);
        if (event.target instanceof Element && event.target.closest(".rich-note-editor")) {
          richNoteEditorRef.current?.rememberDropPosition(event.clientX, event.clientY);
        }
        void uploadTaskFiles(Array.from(event.dataTransfer.files));
      }}
      style={calendarPopoverSize ? {
        position: "fixed",
        left: calendarPopoverSize.left,
        top: calendarPopoverSize.top,
        width: calendarPopoverSize.width,
        height: calendarPopoverSize.height
      } : undefined}
    >
      {fileDragOver && <div className="attachment-drop-hint" role="status">{fileUploading || imageUploading ? "附件正在上传，请稍候" : "松开添加图片、PDF、Word 或 Excel · 每个不超过 20 MB"}</div>}
      <header className={calendarPopover ? "calendar-popover-header" : "detail-header"}
        title={calendarPopover ? "拖动顶部空白处移动窗口" : undefined}
        data-moving={calendarPopoverMoving || undefined}
        onPointerDown={calendarPopover ? (event) => beginCalendarPopoverGesture(event, "move") : undefined}>
        {calendarPopover ? <>
          <button className={`calendar-status-marker ${draft.status === "completed" ? "completed" : ""}`} type="button" title={draft.status === "completed" ? "恢复任务" : "完成任务"} aria-label={draft.status === "completed" ? "恢复任务" : "完成任务"} onClick={() => void toggleCalendarCompletion()}>
            {draft.status === "completed" ? <SquareCheckBig size={22} /> : <Square size={22} />}
          </button>
          <span className="calendar-header-divider" aria-hidden="true" />
          <button className={`calendar-schedule ${isOverdue ? "overdue" : ""}`} type="button" aria-label="调整日期和时间" onClick={() => setSchedulePickerOpen(true)}>{hasSchedule ? scheduleLabel : "日期与提醒"}</button>
          <button className="calendar-delete" type="button" title="删除" aria-label="移入回收站" onClick={async () => { await queueDelete("task", task.id); void syncNow(); onDeleted(); }}><Trash2 size={19} /></button>
        </> : <>
        <button aria-label="保存并关闭详情" onClick={() => void save().then((saved) => { if (saved) onClose(); })}><X size={20} /></button>
        <div className="detail-actions">
          <button title="置顶" className={draft.pinned ? "is-on" : ""} onClick={() => update("pinned", !draft.pinned)}><Pin size={18} /></button>
          <button title="删除" onClick={async () => { await queueDelete("task", task.id); void syncNow(); onDeleted(); }}><Trash2 size={18} /></button>
          <button className="primary-small" disabled={saveState === "saving"} onClick={() => void save()}>
            {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已保存" : saveState === "error" ? "重试保存" : "保存"}
          </button>
        </div>
        </>}
      </header>
      <div className={`detail-scroll ${calendarPopover ? "calendar-popover-scroll" : ""}`}>
        {parentTask && <div className="detail-parent-link"><span>{parentTask.title}</span><ChevronRight size={14} /></div>}
        <TaskTitleInput
          calendarPopover={calendarPopover}
          isNew={isNew}
          title={draft.title}
          untitled={untitled}
          onUntitledChange={setUntitled}
          onTitleChange={(title) => update("title", title)}
          onSave={() => void save()}
        />
        <TaskAttachments attachments={attachments} inlineImageIds={inlineImageIds} inlineFileIds={inlineFileIds} deletingId={deletingAttachmentId} onDelete={(attachment) => void removeTaskAttachment(attachment)} />
        {attachmentError && <div className="attachment-error" role="alert">{attachmentError}</div>}
        {officeOpening && <div role="status" className="office-open-status">正在准备打开附件…</div>}
        {officeLink && <div role="status" className="office-open-status">请允许浏览器打开 Excel / Word。没有启动？<a href={officeLink}>再次打开</a><br />以只读方式打开，修改后需另存并重新上传。</div>}
        <RichNoteEditor ref={richNoteEditorRef} taskId={task.id} value={draft.note} toolbarOpen={formatToolbarOpen} onChange={(note) => update("note", note)} onBlur={() => void save()} onPasteImage={uploadTaskImage} onPasteFiles={uploadTaskFiles} onDeleteImage={async (attachmentId) => {
          const attachment = attachments.find((item) => item.id === attachmentId);
          return attachment ? removeTaskAttachment(attachment) : false;
        }} />
        {!calendarPopover && <button className={`rich-note-standalone-toggle ${formatToolbarOpen ? "is-on" : ""}`} type="button" aria-label="备注格式" aria-expanded={formatToolbarOpen} onClick={() => setFormatToolbarOpen((open) => !open)}><span className="format-a-icon" aria-hidden="true">A</span>备注格式</button>}
        {!calendarPopover && attachmentControl}

        {calendarPopover && <footer className="calendar-popover-footer">
          <CalendarListPicker lists={lists} value={draft.listId} onChange={(listId) => update("listId", listId)} />
          <div className="calendar-popover-tools">
            {attachmentControl}
            <button type="button" title="备注格式" aria-label="备注格式" aria-expanded={formatToolbarOpen} className={formatToolbarOpen ? "is-on" : ""} onClick={() => setFormatToolbarOpen((open) => !open)}><span className="format-a-icon" aria-hidden="true">A</span></button>
            <button ref={calendarMoreButtonRef} type="button" title="更多操作" aria-label="更多操作" aria-expanded={calendarMoreOpen} className={calendarMoreOpen ? "is-on" : ""} onClick={toggleCalendarMoreMenu}><MoreHorizontal size={21} /></button>
          </div>
        </footer>}

        <div className={calendarPopover ? "calendar-extra-fields is-hidden" : "calendar-extra-fields"}>
        <section className="field-grid">
          <label>优先级<select value={visiblePriority(draft.priority)} onChange={(event) => update("priority", Number(event.target.value) as Priority)}>
            {priorityOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></label>
        </section>

        <section className="detail-section">
          <header><Clock3 size={17} /><strong>时间</strong><label className="inline-toggle"><input type="checkbox" checked={draft.allDay} onChange={(event) => setAllDay(event.target.checked)} />全天</label></header>
          {draft.allDay ? (
            <input type="date" value={draft.date ?? ""} onChange={(event) => update("date", event.target.value || null)} />
          ) : (
            <div className="time-range">
              <label>开始<input type="datetime-local" step="60" value={localDateTime(draft.startAt)} onChange={(event) => update("startAt", toIso(event.target.value))} /></label>
              <label>结束<input type="datetime-local" step="60" value={localDateTime(draft.endAt)} onChange={(event) => update("endAt", toIso(event.target.value))} /></label>
            </div>
          )}
        </section>

        <section className="field-grid">
          <label>重复<select value={recurrenceValue} onChange={(event) => {
            const frequency = event.target.value;
            update("recurrence", frequency === "none" ? null : {
              frequency: frequency as NonNullable<Task["recurrence"]>["frequency"],
              interval: 1,
              anchor: draft.allDay ? draft.date ?? todayKey() : draft.startAt ?? new Date().toISOString()
            });
          }}>
            <option value="none">不重复</option><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option><option value="yearly">每年</option>
          </select></label>
          <label>提醒<select value={draft.reminder?.offsetMinutes ?? -1} onChange={(event) => {
            const value = Number(event.target.value);
            update("reminder", value < 0 ? null : { offsetMinutes: value });
          }}>
            {reminderOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></label>
        </section>

        <section className="detail-section">
          <header><TagIcon size={17} /><strong>标签</strong></header>
          <div className="tag-picker">
            {tags.filter((tag) => !tag.deletedAt).map((tag) => (
              <label key={tag.id} className={draft.tagIds.includes(tag.id) ? "selected" : ""}>
                <input type="checkbox" checked={draft.tagIds.includes(tag.id)} onChange={(event) => update("tagIds", event.target.checked ? [...draft.tagIds, tag.id] : draft.tagIds.filter((id) => id !== tag.id))} />
                <span className="color-dot" style={{ background: displayTagColor(tag) }} />{tag.name}
              </label>
            ))}
            {!tags.length && <span className="muted">可在左侧创建标签</span>}
          </div>
        </section>

        </div>
      </div>
      {calendarPopover && <div
        className="calendar-resize-handle"
        title="拖动调整弹窗大小"
        aria-label="拖动调整弹窗大小"
        onPointerDown={(event) => beginCalendarPopoverGesture(event, "resize")}
      >
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M5 19 19 5M11 19l8-8M17 19l2-2" />
        </svg>
      </div>}
    </aside>
    {calendarPopover && calendarMoreOpen && createPortal(<div ref={calendarMoreMenuRef} className="calendar-more-menu" role="menu" aria-label="更多操作" style={calendarMorePosition}>
      <button type="button" role="menuitem" onClick={() => { setCalendarMoreOpen(false); setCalendarOptionMenu(null); onAddSubtask?.(draft); }}><CornerDownRight size={17} /><span>添加子任务</span></button>
      <button type="button" role="menuitem" aria-expanded={calendarOptionMenu === "priority"} onClick={(event) => openCalendarOptionMenu("priority", event.currentTarget)}><Flag size={17} /><span>优先级</span><small className="menu-value">{priorityLabels[draft.priority]}</small><ChevronRight size={16} /></button>
      <button type="button" role="menuitem" aria-expanded={calendarOptionMenu === "recurrence"} onClick={(event) => openCalendarOptionMenu("recurrence", event.currentTarget)}><Repeat2 size={17} /><span>重复</span><small className="menu-value">{recurrenceValue === "none" ? "不重复" : { daily: "每天", weekly: "每周", monthly: "每月", yearly: "每年" }[recurrenceValue]}</small><ChevronRight size={16} /></button>
      <button type="button" role="menuitem" aria-expanded={calendarOptionMenu === "reminder"} onClick={(event) => openCalendarOptionMenu("reminder", event.currentTarget)}><Bell size={17} /><span>提醒</span><small className="menu-value">{draft.reminder ? draft.reminder.offsetMinutes === 0 ? "准时" : `提前 ${draft.reminder.offsetMinutes} 分钟` : "不提醒"}</small><ChevronRight size={16} /></button>
      <button type="button" role="menuitem" aria-expanded={calendarOptionMenu === "tags"} onClick={(event) => openCalendarOptionMenu("tags", event.currentTarget)}><TagIcon size={17} /><span>标签</span><small className="menu-value">{draft.tagIds.length ? `${draft.tagIds.length} 个` : "无"}</small><ChevronRight size={16} /></button>
    </div>, document.body)}
    {calendarPopover && calendarMoreOpen && calendarOptionMenu && createPortal(<div ref={calendarOptionMenuRef} className="calendar-more-menu calendar-option-menu" role="menu" aria-label={{
      priority: "选择优先级",
      recurrence: "选择重复",
      reminder: "选择提醒",
      tags: "选择标签"
    }[calendarOptionMenu]} style={calendarOptionPosition}>
      {calendarOptionMenu === "priority" && priorityOptions.map((option) => {
        const selected = visiblePriority(draft.priority) === option.value;
        return <button key={option.value} type="button" role="menuitemradio" aria-checked={selected} className={selected ? "selected" : ""} onClick={() => { update("priority", option.value); setCalendarOptionMenu(null); setCalendarMoreOpen(false); }}><Flag size={17} /><span>{option.label}</span>{selected && <Check size={17} />}</button>;
      })}
      {calendarOptionMenu === "recurrence" && [
        { value: "none", label: "不重复" },
        { value: "daily", label: "每天" },
        { value: "weekly", label: "每周" },
        { value: "monthly", label: "每月" },
        { value: "yearly", label: "每年" }
      ].map((option) => <button key={option.value} type="button" role="menuitemradio" aria-checked={recurrenceValue === option.value} className={recurrenceValue === option.value ? "selected" : ""} onClick={() => {
        update("recurrence", option.value === "none" ? null : {
          frequency: option.value as NonNullable<Task["recurrence"]>["frequency"],
          interval: 1,
          anchor: draft.allDay ? draft.date ?? todayKey() : draft.startAt ?? new Date().toISOString()
        });
        setCalendarOptionMenu(null);
        setCalendarMoreOpen(false);
      }}><Repeat2 size={17} /><span>{option.label}</span>{recurrenceValue === option.value && <Check size={17} />}</button>)}
      {calendarOptionMenu === "reminder" && reminderOptions.map((option) => {
        const selected = (draft.reminder?.offsetMinutes ?? -1) === option.value;
        return <button key={option.value} type="button" role="menuitemradio" aria-checked={selected} className={selected ? "selected" : ""} onClick={() => {
          update("reminder", option.value < 0 ? null : { offsetMinutes: option.value });
          setCalendarOptionMenu(null);
          setCalendarMoreOpen(false);
        }}><Bell size={17} /><span>{option.label}</span>{selected && <Check size={17} />}</button>;
      })}
      {calendarOptionMenu === "tags" && <div className="calendar-option-scroll">
        {tags.filter((tag) => !tag.deletedAt).map((tag) => {
          const selected = draft.tagIds.includes(tag.id);
          return <button key={tag.id} type="button" role="menuitemcheckbox" aria-checked={selected} className={selected ? "selected" : ""} onClick={() => update("tagIds", selected ? draft.tagIds.filter((id) => id !== tag.id) : [...draft.tagIds, tag.id])}><span className="color-dot" style={{ background: displayTagColor(tag) }} /><span>{tag.name}</span>{selected && <Check size={17} />}</button>;
        })}
        {!tags.some((tag) => !tag.deletedAt) && <span className="calendar-option-empty">暂无标签</span>}
      </div>}
    </div>, document.body)}
    {calendarPopover && schedulePickerOpen && <CalendarSchedulePicker
      task={draft}
      onApply={applySchedule}
      onClear={() => applySchedule({ allDay: true, date: null, startAt: null, endAt: null, reminder: null, recurrence: null })}
      onClose={() => setSchedulePickerOpen(false)}
    />}
    </>
  );
}

function CalendarHolidayLabels({ info }: { info: ChinaCalendarDayInfo | null }) {
  if (!info) return null;
  return <span className={`calendar-holiday-labels${info.holidayStartName ? " has-name" : ""}`} title={describeChinaCalendarDay(info)} aria-hidden="true">
    <span className={`calendar-holiday-badge is-${info.type}`}>{info.label}</span>
    {info.holidayStartName && <span className="calendar-holiday-name">
      {info.holidayStartName.split("、").map((name) => <span className="calendar-holiday-name-part" key={name}>{name}</span>)}
    </span>}
  </span>;
}

export function MobileMonthCalendar({
  tasks,
  lists,
  onChange,
  onSelect,
  onCreate,
  onForceSync
}: {
  tasks: Task[];
  lists: TaskList[];
  onChange: (task: Task) => void;
  onSelect: (id: string) => void;
  onCreate: (start: Date, end: Date, allDay: boolean) => void;
  onForceSync: () => Promise<void>;
}) {
  const pullReadyDistance = 32;
  const today = startOfDay(new Date());
  const [visibleMonth, setVisibleMonth] = useState(() => startOfMonth(today));
  const [selectedDay, setSelectedDay] = useState(() => today);
  const [monthTransition, setMonthTransition] = useState<{
    direction: "next" | "previous";
    outgoingMonth: Date;
    outgoingSelectedDay: Date;
  } | null>(null);
  const monthSwipeRef = useRef<{ pointerId: number; startX: number; startY: number } | null>(null);
  const monthTransitionTimerRef = useRef<number | null>(null);
  const suppressDayClickRef = useRef(false);
  const calendarViewRef = useRef<HTMLDivElement | null>(null);
  const pullGestureRef = useRef<{ startX: number; startY: number; distance: number; eligible: boolean } | null>(null);
  const pointerPullGestureRef = useRef<{ pointerId: number; startX: number; startY: number; distance: number; eligible: boolean } | null>(null);
  const forceSyncRef = useRef(onForceSync);
  const pullResetTimerRef = useRef<number | null>(null);
  const pullSyncingRef = useRef(false);
  const [pullDistance, setPullDistance] = useState(0);
  const [pullState, setPullState] = useState<"idle" | "pulling" | "ready" | "syncing" | "synced" | "error">("idle");
  const monthDays = monthCalendarDays(visibleMonth);
  const tasksByDay = useMemo(() => {
    const grouped = new Map<string, Task[]>();
    for (const task of tasks) {
      const day = taskDay(task);
      if (!day || (task.status !== "active" && task.status !== "completed")) continue;
      const key = format(day, "yyyy-MM-dd");
      grouped.set(key, [...(grouped.get(key) ?? []), task]);
    }
    for (const entries of grouped.values()) {
      entries.sort(compareCalendarTasks);
    }
    return grouped;
  }, [tasks]);
  const listColors = useMemo(() => new Map(lists.map((list) => [list.id, displayListColor(list)])), [lists]);
  const taskListColor = (task: Task) => listColors.get(task.listId) ?? "#8c5efa";
  const dayListColors = (dayTasks: Task[]) => Array.from(new Set(dayTasks.map(taskListColor))).slice(0, 3);
  const selectedKey = format(selectedDay, "yyyy-MM-dd");
  const selectedTasks = tasksByDay.get(selectedKey) ?? [];
  const selectedHeading = selectedKey === format(today, "yyyy-MM-dd")
    ? "今天"
    : selectedKey === format(addDays(today, 1), "yyyy-MM-dd")
      ? "明天"
      : `${format(selectedDay, "M月d日")} 周${"日一二三四五六"[selectedDay.getDay()]}`;

  forceSyncRef.current = onForceSync;

  useEffect(() => {
    const element = calendarViewRef.current;
    if (!element) return;
    const gestureSurface = element.closest<HTMLElement>(".calendar-workspace") ?? element;
    let active = true;

    const isAllowedGestureTarget = (target: EventTarget | null) => {
      const targetElement = target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
      if (!targetElement || !gestureSurface.contains(targetElement)) return false;
      const interactive = targetElement.closest("button, input, textarea, select, a, [contenteditable='true']");
      return !interactive || interactive.classList.contains("mobile-month-day");
    };

    const clearResetTimer = () => {
      if (pullResetTimerRef.current === null) return;
      window.clearTimeout(pullResetTimerRef.current);
      pullResetTimerRef.current = null;
    };
    const collapse = (delay: number) => {
      clearResetTimer();
      pullResetTimerRef.current = window.setTimeout(() => {
        setPullDistance(0);
        setPullState("idle");
        pullResetTimerRef.current = null;
      }, delay);
    };
    const runSync = async () => {
      if (pullSyncingRef.current) return;
      clearResetTimer();
      pullSyncingRef.current = true;
      setPullDistance(42);
      setPullState("syncing");
      try {
        await forceSyncRef.current();
        pullSyncingRef.current = false;
        if (!active) return;
        setPullState("synced");
        collapse(850);
      } catch {
        pullSyncingRef.current = false;
        if (!active) return;
        setPullState("error");
        collapse(1_200);
      }
    };
    const resetPull = () => {
      pullGestureRef.current = null;
      if (pullSyncingRef.current || pointerPullGestureRef.current) return;
      setPullDistance(0);
      setPullState("idle");
    };
    const touchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || pullSyncingRef.current) return;
      if (!isAllowedGestureTarget(event.target)) return;
      const touch = event.touches[0];
      pullGestureRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        distance: 0,
        eligible: element.scrollTop <= 6
      };
    };
    const touchMove = (event: TouchEvent) => {
      const gesture = pullGestureRef.current;
      if (!gesture || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (!gesture.eligible) {
        const deltaX = touch.clientX - gesture.startX;
        const deltaY = touch.clientY - gesture.startY;
        if (element.scrollTop > 6 || deltaY <= 0 || deltaY <= Math.abs(deltaX) * 1.15) return;
        gesture.startX = touch.clientX;
        gesture.startY = touch.clientY;
        gesture.eligible = true;
        return;
      }
      const distance = mobilePullToSyncDistance(
        touch.clientX - gesture.startX,
        touch.clientY - gesture.startY,
        element.scrollTop
      );
      gesture.distance = distance;
      if (!distance) return;
      if (event.cancelable) event.preventDefault();
      setPullDistance(distance);
      setPullState(distance >= pullReadyDistance ? "ready" : "pulling");
    };
    const touchEnd = () => {
      const distance = pullGestureRef.current?.distance ?? 0;
      pullGestureRef.current = null;
      if (distance >= pullReadyDistance) {
        void runSync();
      } else if (distance > 0 && !pointerPullGestureRef.current && !pullSyncingRef.current) {
        setPullDistance(0);
        setPullState("idle");
      }
    };

    const pointerStart = (event: PointerEvent) => {
      if (event.pointerType === "mouse" || !event.isPrimary || pullSyncingRef.current) return;
      if (!isAllowedGestureTarget(event.target)) return;
      pointerPullGestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        distance: 0,
        eligible: element.scrollTop <= 6
      };
    };
    const pointerMove = (event: PointerEvent) => {
      const gesture = pointerPullGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (!gesture.eligible) {
        const deltaX = event.clientX - gesture.startX;
        const deltaY = event.clientY - gesture.startY;
        if (element.scrollTop > 6 || deltaY <= 0 || deltaY <= Math.abs(deltaX) * 1.15) return;
        gesture.startX = event.clientX;
        gesture.startY = event.clientY;
        gesture.eligible = true;
        return;
      }
      const distance = mobilePullToSyncDistance(
        event.clientX - gesture.startX,
        event.clientY - gesture.startY,
        element.scrollTop
      );
      gesture.distance = distance;
      if (!distance) return;
      if (event.cancelable) event.preventDefault();
      setPullDistance(distance);
      setPullState(distance >= pullReadyDistance ? "ready" : "pulling");
    };
    const pointerEnd = (event: PointerEvent) => {
      const gesture = pointerPullGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      const distance = gesture.distance;
      pointerPullGestureRef.current = null;
      if (distance >= pullReadyDistance) {
        void runSync();
      } else if (distance > 0 && !pullGestureRef.current && !pullSyncingRef.current) {
        setPullDistance(0);
        setPullState("idle");
      }
    };
    const pointerCancel = (event: PointerEvent) => {
      if (pointerPullGestureRef.current?.pointerId !== event.pointerId) return;
      pointerPullGestureRef.current = null;
      if (pullSyncingRef.current || pullGestureRef.current) return;
      setPullDistance(0);
      setPullState("idle");
    };

    window.addEventListener("touchstart", touchStart, { passive: true, capture: true });
    window.addEventListener("touchmove", touchMove, { passive: false, capture: true });
    window.addEventListener("touchend", touchEnd, { passive: true, capture: true });
    window.addEventListener("touchcancel", resetPull, { passive: true, capture: true });
    window.addEventListener("pointerdown", pointerStart, true);
    window.addEventListener("pointermove", pointerMove, true);
    window.addEventListener("pointerup", pointerEnd, true);
    window.addEventListener("pointercancel", pointerCancel, true);
    return () => {
      active = false;
      pullSyncingRef.current = false;
      pullGestureRef.current = null;
      pointerPullGestureRef.current = null;
      clearResetTimer();
      window.removeEventListener("touchstart", touchStart, true);
      window.removeEventListener("touchmove", touchMove, true);
      window.removeEventListener("touchend", touchEnd, true);
      window.removeEventListener("touchcancel", resetPull, true);
      window.removeEventListener("pointerdown", pointerStart, true);
      window.removeEventListener("pointermove", pointerMove, true);
      window.removeEventListener("pointerup", pointerEnd, true);
      window.removeEventListener("pointercancel", pointerCancel, true);
    };
  }, []);

  function moveMonth(offset: number) {
    if (monthTransition || offset === 0) return;
    const nextMonth = startOfMonth(addMonths(visibleMonth, offset));
    setMonthTransition({
      direction: offset > 0 ? "next" : "previous",
      outgoingMonth: visibleMonth,
      outgoingSelectedDay: selectedDay
    });
    setVisibleMonth(nextMonth);
    setSelectedDay(nextMonth);
    if (monthTransitionTimerRef.current !== null) window.clearTimeout(monthTransitionTimerRef.current);
    monthTransitionTimerRef.current = window.setTimeout(() => {
      setMonthTransition(null);
      monthTransitionTimerRef.current = null;
    }, 500);
  }

  function goToToday() {
    if (monthTransitionTimerRef.current !== null) window.clearTimeout(monthTransitionTimerRef.current);
    monthTransitionTimerRef.current = null;
    setMonthTransition(null);
    setVisibleMonth(startOfMonth(today));
    setSelectedDay(today);
  }

  function finishMonthSwipe(event: ReactPointerEvent<HTMLElement>) {
    const gesture = monthSwipeRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    monthSwipeRef.current = null;
    const offset = mobileMonthSwipeOffset(event.clientX - gesture.startX, event.clientY - gesture.startY);
    if (!offset) return;
    event.preventDefault();
    suppressDayClickRef.current = true;
    moveMonth(offset);
    window.setTimeout(() => { suppressDayClickRef.current = false; }, 0);
  }

  const pullLabel = pullState === "ready"
    ? "松开立即同步"
    : pullState === "syncing"
      ? "同步中…"
      : pullState === "synced"
        ? "同步完成"
        : pullState === "error"
          ? "同步失败"
          : "下拉同步";

  return <div className="mobile-calendar-view" ref={calendarViewRef}>
    <div
      className={`mobile-pull-sync is-${pullState}`}
      style={{ height: `${pullDistance}px` }}
      role="status"
      aria-live="polite"
      aria-hidden={pullState === "idle"}
    >
      <RefreshCw size={18} aria-hidden="true" />
      <span>{pullLabel}</span>
    </div>
    <header className="mobile-calendar-header">
      <strong>{format(visibleMonth, "yyyy年M月")}</strong>
      <nav className="calendar-navigation" aria-label="月份导航">
        <button type="button" aria-label="上个月" onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button>
        <button type="button" onClick={goToToday}>今天</button>
        <button type="button" aria-label="下个月" onClick={() => moveMonth(1)}><ChevronRight size={18} /></button>
      </nav>
    </header>
    <section
      className={`mobile-month-panel${monthTransition ? ` month-slide-${monthTransition.direction}` : ""}`}
      aria-label={`${format(visibleMonth, "yyyy年M月")}月历`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        monthSwipeRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerUp={finishMonthSwipe}
      onPointerCancel={(event) => {
        if (monthSwipeRef.current?.pointerId === event.pointerId) monthSwipeRef.current = null;
      }}
    >
      <div className="mobile-weekdays" aria-hidden="true">
        {"日一二三四五六".split("").map((weekday) => <span key={weekday}>周{weekday}</span>)}
      </div>
      <div className="mobile-month-stage">
        {monthTransition && <div className="mobile-month-grid mobile-month-grid-outgoing" aria-hidden="true">
          {monthCalendarDays(monthTransition.outgoingMonth).map((day) => {
            const dayKey = format(day, "yyyy-MM-dd");
            const dayTasks = tasksByDay.get(dayKey) ?? [];
            const holidayInfo = getChinaCalendarDayInfo(dayKey);
            return <span
              key={dayKey}
              className={[
                "mobile-month-day",
                isSameMonth(day, monthTransition.outgoingMonth) ? "" : "outside-month",
                isSameDay(day, monthTransition.outgoingSelectedDay) ? "selected" : "",
                isSameDay(day, today) ? "today" : ""
              ].filter(Boolean).join(" ")}
            >
              <span className="mobile-month-day-number">{day.getDate()}</span>
              <CalendarHolidayLabels info={holidayInfo} />
              {showMobileCalendarMarkers(day, today, dayTasks.length) && <span className="mobile-month-markers" aria-hidden="true">{dayListColors(dayTasks).map((color) => <i key={color} style={{ backgroundColor: color }} />)}</span>}
            </span>;
          })}
        </div>}
        <div className="mobile-month-grid mobile-month-grid-incoming">
          {monthDays.map((day) => {
          const dayKey = format(day, "yyyy-MM-dd");
          const dayTasks = tasksByDay.get(dayKey) ?? [];
          const selected = isSameDay(day, selectedDay);
          const current = isSameDay(day, today);
          const holidayInfo = getChinaCalendarDayInfo(dayKey);
          return <button
            key={dayKey}
            type="button"
            className={[
              "mobile-month-day",
              isSameMonth(day, visibleMonth) ? "" : "outside-month",
              selected ? "selected" : "",
              current ? "today" : ""
            ].filter(Boolean).join(" ")}
            aria-label={`${format(day, "M月d日")}，${holidayInfo ? `${describeChinaCalendarDay(holidayInfo)}，` : ""}${dayTasks.length}项任务`}
            aria-pressed={selected}
            onClick={() => {
              if (suppressDayClickRef.current) return;
              setSelectedDay(day);
            }}
          >
            <span className="mobile-month-day-number">{day.getDate()}</span>
            <CalendarHolidayLabels info={holidayInfo} />
            {showMobileCalendarMarkers(day, today, dayTasks.length) && <span className="mobile-month-markers" aria-hidden="true">{dayListColors(dayTasks).map((color) => <i key={color} style={{ backgroundColor: color }} />)}</span>}
          </button>;
          })}
        </div>
      </div>
    </section>
    <section className="mobile-day-agenda" aria-label={`${selectedHeading}的任务`}>
      <header>
        <div><strong>{selectedHeading}</strong><small>{selectedTasks.length} 项</small></div>
        <button
          className="mobile-day-agenda-add"
          type="button"
          aria-label={`在${selectedHeading}添加任务`}
          title="添加任务"
          onClick={() => onCreate(startOfDay(selectedDay), addDays(startOfDay(selectedDay), 1), true)}
        ><Plus size={20} /></button>
      </header>
      <div className="mobile-day-task-list">
        {selectedTasks.map((task) => {
          const date = taskDay(task);
          return <article
            key={task.id}
            className={`mobile-day-task ${task.status === "completed" ? "completed" : ""} ${task.priority === 3 ? "priority-high" : ""}`}
            style={{ "--task-list-color": taskListColor(task) } as React.CSSProperties}
            onClick={() => onSelect(task.id)}
          >
            <button
              type="button"
              className="mobile-day-task-check"
              aria-label={task.status === "completed" ? `恢复${task.title}` : `完成${task.title}`}
              onClick={(event) => {
                event.stopPropagation();
                onChange({ ...task, status: task.status === "completed" ? "active" : "completed" });
              }}
            >{task.status === "completed" ? <SquareCheckBig size={22} /> : <Square size={22} />}</button>
            <div className="mobile-day-task-copy">
              <strong>{task.title}</strong>
              {task.note && <small>有备注</small>}
            </div>
            <time dateTime={task.allDay ? task.date ?? undefined : task.startAt ?? undefined}>{task.allDay || !date ? "全天" : format(date, "HH:mm")}</time>
          </article>;
        })}
        {selectedTasks.length === 0 && <button className="mobile-day-empty" type="button" onClick={() => onCreate(startOfDay(selectedDay), addDays(startOfDay(selectedDay), 1), true)}><Plus size={18} />这一天还没有任务，点击添加</button>}
      </div>
    </section>
  </div>;
}

function CalendarView({
  tasks,
  lists,
  syncStatus,
  onChange,
  onSelect,
  onTaskContextMenu,
  onCreate,
  onForceSync
}: {
  tasks: Task[];
  lists: TaskList[];
  syncStatus: React.ReactNode;
  onChange: (task: Task) => void;
  onSelect: (id: string) => void;
  onTaskContextMenu: (taskId: string, x: number, y: number) => void;
  onCreate: (start: Date, end: Date, allDay: boolean) => void;
  onForceSync: () => Promise<void>;
}) {
  // The continuous week stream shares one measured row height with its scroll math.
  const weekRowHeight = useRef(150);
  const recycleWeeks = 8;
  const streamWindowWeeks = 20;
  const calendarRef = useRef<FullCalendar | null>(null);
  const calendarMainRef = useRef<HTMLDivElement | null>(null);
  const calendarReorder = useCalendarReorder(tasks, updates => { void saveTaskBatch("调整日历顺序", updates); });
  const lastCreation = useRef<{ key: string; at: number } | null>(null);
  const streamRecycleActive = useRef(false);
  const lastStreamScrollTop = useRef(0);
  const [calendarMonth, setCalendarMonth] = useState(() => startOfMonth(new Date()));
  const calendarMonthRef = useRef(calendarMonth);
  const calendarTitle = format(calendarMonth, "yyyy年M月");
  const [dayEventLimit, setDayEventLimit] = useState(5);
  const listColors = new Map(lists.map((list) => [list.id, displayListColor(list)]));
  const events = tasks.filter((task) => (task.status === "active" || task.status === "completed") && taskDay(task)).map((task) => {
    const listColor = listColors.get(task.listId) ?? "#8c5efa";
    return {
      id: task.id,
      title: task.title,
      start: task.allDay ? task.date! : task.startAt!,
      end: task.allDay ? undefined : task.endAt ?? undefined,
      allDay: task.allDay,
      extendedProps: { priority: task.priority, status: task.status, listColor, calendarOrder: task.calendarSortOrder ?? task.sortOrder }
    };
  });

  useEffect(() => {
    const host = calendarMainRef.current;
    if (!host) return;

    let measurementFrame = 0;
    const measureAvailableRows = () => {
      window.cancelAnimationFrame(measurementFrame);
      measurementFrame = window.requestAnimationFrame(() => {
        if (!host.clientHeight) return; // The desktop calendar is hidden on mobile.
        const weekdayHeader = host.querySelector<HTMLElement>(".fc-col-header");
        const headerHeight = weekdayHeader?.getBoundingClientRect().height ?? 34;
        const weekCount = monthCalendarDays(calendarMonthRef.current).length / 7;
        const nextRowHeight = Math.max(64, Math.floor((host.clientHeight - headerHeight - 2) / weekCount));
        if (nextRowHeight !== weekRowHeight.current) {
          const visibleWeekOffset = host.scrollTop / weekRowHeight.current;
          weekRowHeight.current = nextRowHeight;
          host.style.setProperty("--calendar-week-height", `${nextRowHeight}px`);
          // Keep the same week in place when resizing or crossing into a six-row month.
          host.scrollTop = visibleWeekOffset * nextRowHeight;
          lastStreamScrollTop.current = host.scrollTop;
        }
        const dayCells = Array.from(host.querySelectorAll<HTMLElement>(".fc-daygrid-day"));
        const sampleCell = dayCells.find((cell) => {
          const visibleItems = Array.from(cell.querySelectorAll<HTMLElement>(".fc-daygrid-event-harness"))
            .filter((item) => window.getComputedStyle(item).visibility !== "hidden");
          return visibleItems.length >= 2;
        }) ?? dayCells.find(cell => Array.from(cell.querySelectorAll<HTMLElement>(".fc-daygrid-event-harness"))
          .some(item => window.getComputedStyle(item).visibility !== "hidden")) ?? dayCells[0];
        if (!sampleCell) return;

        const visibleItems = Array.from(sampleCell.querySelectorAll<HTMLElement>(".fc-daygrid-event-harness"))
          .filter((item) => window.getComputedStyle(item).visibility !== "hidden");
        const firstItem = visibleItems[0];
        const secondItem = visibleItems[1];
        const dayTop = sampleCell.querySelector<HTMLElement>(".fc-daygrid-day-top");
        const eventContainer = sampleCell.querySelector<HTMLElement>(".fc-daygrid-day-events");
        const cellRect = sampleCell.getBoundingClientRect();
        const itemHeight = firstItem?.getBoundingClientRect().height || 19;
        const containerStyle = eventContainer ? window.getComputedStyle(eventContainer) : null;
        const gap = Number.parseFloat(containerStyle?.rowGap || containerStyle?.gap || "3") || 3;
        const firstOffset = firstItem
          ? firstItem.getBoundingClientRect().top - cellRect.top
          : (dayTop?.getBoundingClientRect().height || 40) + gap;
        const pitch = secondItem
          ? secondItem.getBoundingClientRect().top - firstItem!.getBoundingClientRect().top
          : itemHeight + gap;
        if (pitch <= 0) return;

        const measuredLimit = Math.floor(
          (cellRect.height - firstOffset + Math.max(0, pitch - itemHeight) + 0.5) / pitch
        );
        const nextLimit = Math.max(1, Math.min(8, measuredLimit));
        setDayEventLimit((current) => current === nextLimit ? current : nextLimit);
      });
    };

    const observer = new ResizeObserver(measureAvailableRows);
    observer.observe(host);
    measureAvailableRows();
    window.addEventListener("resize", measureAvailableRows);
    return () => {
      window.cancelAnimationFrame(measurementFrame);
      observer.disconnect();
      window.removeEventListener("resize", measureAvailableRows);
    };
  }, [tasks.length, calendarMonth]);

  function moved(info: EventDropArg) {
    const task = tasks.find((item) => item.id === info.event.id);
    if (!task || !info.event.start) return;
    if (info.event.allDay) onChange({ ...task, allDay: true, date: format(info.event.start, "yyyy-MM-dd"), startAt: null, endAt: null });
    else onChange({ ...task, allDay: false, date: null, startAt: info.event.start.toISOString(), endAt: info.event.end?.toISOString() ?? null });
  }

  function createOnce(start: Date, end: Date, allDay: boolean) {
    const key = `${allDay ? "day" : "time"}:${start.toISOString()}`;
    const now = Date.now();
    if (lastCreation.current?.key === key && now - lastCreation.current.at < 500) return;
    lastCreation.current = { key, at: now };
    onCreate(start, end, allDay);
  }

  function clicked(info: DateClickArg) {
    const end = info.allDay
      ? addDays(info.date, 1)
      : new Date(info.date.getTime() + 60 * 60 * 1000);
    createOnce(info.date, end, info.allDay);
  }

  function selectedRange(info: DateSelectArg) {
    createOnce(info.start, info.end, info.allDay);
    info.view.calendar.unselect();
  }

  function updateMonthContrast(host: HTMLElement, month: Date) {
    for (const cell of host.querySelectorAll<HTMLElement>(".fc-daygrid-day[data-date]")) {
      const dateValue = cell.dataset.date;
      if (!dateValue) continue;
      cell.classList.toggle("calendar-adjacent-month", !isSameMonth(parseISO(dateValue), month));
    }
  }

  function showCalendarMonth(date: Date, host = calendarMainRef.current) {
    const nextMonth = startOfMonth(date);
    if (!isSameMonth(calendarMonthRef.current, nextMonth)) {
      calendarMonthRef.current = nextMonth;
      setCalendarMonth(nextMonth);
    }
    if (host) updateMonthContrast(host, nextMonth);
  }

  function updateStreamTitle(host = calendarMainRef.current) {
    const calendar = calendarRef.current?.getApi();
    if (!host || !calendar || calendar.view.type !== "dayGridFiveWeek") return;
    const visibleWeekOffset = Math.floor(host.scrollTop / weekRowHeight.current);
    showCalendarMonth(addDays(calendar.getDate(), visibleWeekOffset * 7), host);
  }

  function recycleWeekStream(direction: -1 | 1, carryPixels = 0) {
    const calendar = calendarRef.current?.getApi();
    const host = calendarMainRef.current;
    if (!calendar || !host || calendar.view.type !== "dayGridFiveWeek" || streamRecycleActive.current) return;

    streamRecycleActive.current = true;
    const previousScrollTop = host.scrollTop;
    const recycleDistance = recycleWeeks * weekRowHeight.current;
    calendar.gotoDate(addDays(calendar.getDate(), direction * recycleWeeks * 7));

    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      host.scrollTop = direction === 1
        ? Math.max(0, previousScrollTop - recycleDistance + carryPixels)
        : previousScrollTop + recycleDistance - carryPixels;
      lastStreamScrollTop.current = host.scrollTop;
      streamRecycleActive.current = false;
      updateStreamTitle(host);
    }));
  }

  function handleStreamScroll(event: React.UIEvent<HTMLDivElement>) {
    const host = event.currentTarget;
    if (streamRecycleActive.current || calendarRef.current?.getApi().view.type !== "dayGridFiveWeek") return;
    const movement = host.scrollTop - lastStreamScrollTop.current;
    lastStreamScrollTop.current = host.scrollTop;
    updateStreamTitle(host);

    const edgeThreshold = 2 * weekRowHeight.current;
    if (movement < 0 && host.scrollTop <= edgeThreshold) recycleWeekStream(-1);
    else if (movement > 0 && host.scrollTop + host.clientHeight >= host.scrollHeight - edgeThreshold) recycleWeekStream(1);
  }

  function handleStreamWheel(event: React.WheelEvent<HTMLDivElement>) {
    const host = event.currentTarget;
    if (calendarRef.current?.getApi().view.type !== "dayGridFiveWeek" || streamRecycleActive.current) return;
    const atTop = host.scrollTop <= 1;
    const atBottom = host.scrollTop + host.clientHeight >= host.scrollHeight - 1;
    if (event.deltaY < 0 && atTop) {
      event.preventDefault();
      recycleWeekStream(-1, calendarWheelCarryPixels(event.deltaY, weekRowHeight.current));
    } else if (event.deltaY > 0 && atBottom) {
      event.preventDefault();
      recycleWeekStream(1, calendarWheelCarryPixels(event.deltaY, weekRowHeight.current));
    }
  }

  function moveCalendarByMonth(months: number) {
    goToCalendarMonth(addMonths(calendarMonthRef.current, months));
  }

  function goToToday() {
    goToCalendarMonth(new Date());
  }

  function goToCalendarMonth(date: Date) {
    const calendar = calendarRef.current?.getApi();
    const host = calendarMainRef.current;
    if (!calendar) return;

    const resetWeekStream = Boolean(host && calendar.view.type === "dayGridFiveWeek");
    if (resetWeekStream) streamRecycleActive.current = true;
    const month = startOfMonth(date);
    calendar.gotoDate(month);
    showCalendarMonth(month, host);
    if (!host || !resetWeekStream) return;

    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      host.scrollTop = 0;
      lastStreamScrollTop.current = 0;
      streamRecycleActive.current = false;
      showCalendarMonth(month, host);
    }));
  }

  function renderEventContent(info: EventContentArg) {
    const item = document.createElement("span");
    item.className = "calendar-event-content";
    const listColor = String(info.event.extendedProps.listColor ?? "#8c5efa");
    item.style.setProperty("--calendar-event-color", listColor);
    item.style.setProperty("--calendar-event-edge-color", info.event.extendedProps.priority === 3 ? "#dc5b5b" : listColor);
    const title = document.createElement("span");
    title.className = "calendar-event-title";
    title.textContent = info.event.title;
    item.append(title);
    if (!info.event.allDay && info.timeText) {
      const time = document.createElement("time");
      time.className = "calendar-event-time";
      time.textContent = info.timeText;
      item.append(time);
    }
    return { domNodes: [item] };
  }

  return (
    <>
    <div className="desktop-calendar-view"><div className="calendar-wrap">
      <header className="calendar-header">
        <div className="calendar-heading"><CalendarDays size={23} /><strong>{calendarTitle}</strong></div>
        <div className="calendar-controls">
          {syncStatus}
          <div className="calendar-desktop-theme"><ThemeQuickToggle /></div>
          <div className="calendar-navigation">
            <button type="button" aria-label="上个月" onClick={() => moveCalendarByMonth(-1)}><ChevronLeft size={18} /></button>
            <button type="button" onClick={goToToday}>今天</button>
            <button type="button" aria-label="下个月" onClick={() => moveCalendarByMonth(1)}><ChevronRight size={18} /></button>
          </div>
        </div>
      </header>
      <div
        ref={calendarMainRef}
        className={`calendar-main calendar-event-limit-${dayEventLimit}`}
        onScroll={handleStreamScroll}
        onWheel={handleStreamWheel}
      >
      <FullCalendar
        ref={calendarRef}
        plugins={[dayGridPlugin, interactionPlugin]}
        views={{ dayGridFiveWeek: { type: "dayGrid", duration: { weeks: streamWindowWeeks } } }}
        locale={zhCnLocale}
        initialView="dayGridFiveWeek"
        initialDate={startOfMonth(new Date())}
        headerToolbar={false}
        events={events}
        eventOrder="allDay,start,calendarOrder,title"
        eventOrderStrict
        editable
        selectable
        selectMirror
        dateClick={clicked}
        select={selectedRange}
        eventDrop={moved}
        eventDragStart={(info) => calendarReorder.start(info.event.id)}
        eventDragStop={(info) => calendarReorder.stop(info.jsEvent)}
        eventResize={(info) => {
          const task = tasks.find((item) => item.id === info.event.id);
          if (task && info.event.start) onChange({ ...task, startAt: info.event.start.toISOString(), endAt: info.event.end?.toISOString() ?? null });
        }}
        eventClick={(info) => onSelect(info.event.id)}
        eventDidMount={(info) => {
          info.el.dataset.calendarTaskId = info.event.id;
          info.el.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onTaskContextMenu(info.event.id, event.clientX, event.clientY);
          });
        }}
        eventContent={renderEventContent}
        eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        dayMaxEvents={dayEventLimit}
        moreLinkClick="popover"
        moreLinkContent={(info) => `+${info.num}`}
        eventClassNames={(info) => [
          "calendar-event",
          info.event.extendedProps.priority === 3 ? "calendar-event-priority-high" : "",
          info.event.extendedProps.status === "completed" ? "calendar-event-completed" : ""
        ].filter(Boolean)}
        datesSet={(info) => {
          if (!streamRecycleActive.current || info.view.type !== "dayGridFiveWeek") {
            const nextMonth = startOfMonth(info.view.calendar.getDate());
            calendarMonthRef.current = nextMonth;
            setCalendarMonth(nextMonth);
            window.requestAnimationFrame(() => {
              const host = calendarMainRef.current;
              if (host) updateMonthContrast(host, nextMonth);
            });
          }
        }}
        dayCellClassNames={(info) => isSameMonth(info.date, calendarMonth) ? [] : ["calendar-adjacent-month"]}
        dayCellContent={(info) => String(info.date.getDate())}
        dayCellDidMount={(info) => {
          const dayTop = info.el.querySelector<HTMLElement>(".fc-daygrid-day-top");
          dayTop?.querySelector(".calendar-holiday-labels")?.remove();
          const holidayInfo = getChinaCalendarDayInfo(format(info.date, "yyyy-MM-dd"));
          if (!dayTop || !holidayInfo) return;
          const labels = document.createElement("span");
          labels.className = "calendar-holiday-labels";
          labels.title = describeChinaCalendarDay(holidayInfo);
          labels.setAttribute("aria-label", describeChinaCalendarDay(holidayInfo));
          const badge = document.createElement("span");
          badge.className = `calendar-holiday-badge is-${holidayInfo.type}`;
          badge.textContent = holidayInfo.label;
          badge.setAttribute("aria-hidden", "true");
          labels.append(badge);
          if (holidayInfo.holidayStartName) {
            const name = document.createElement("span");
            name.className = "calendar-holiday-name";
            name.textContent = holidayInfo.holidayStartName;
            name.setAttribute("aria-hidden", "true");
            labels.append(name);
          }
          dayTop.append(labels);
        }}
        height="auto"
        nowIndicator
        firstDay={0}
      />
      </div>
    </div></div>
    <MobileMonthCalendar tasks={tasks} lists={lists} onChange={onChange} onSelect={onSelect} onCreate={onCreate} onForceSync={onForceSync} />
    </>
  );
}

export function App() {
  const [session, setSession] = useState<ClientSessionInfo | null>(null);
  const [view, setView] = useState<View>({ kind: "calendar", id: "calendar" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [calendarDraftId, setCalendarDraftId] = useState<string | null>(null);
  const [taskContextMenu, setTaskContextMenu] = useState<TaskContextMenuState | null>(null);
  const [search, setSearch] = useState("");
  const [quickTitle, setQuickTitle] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [listDialog, setListDialog] = useState<TaskList | null>(null);
  const [listNameDraft, setListNameDraft] = useState("");
  const [syncState, setSyncState] = useState<"offline" | "syncing" | "synced">("synced");
  const sessionRefreshPromise = useRef<Promise<void> | null>(null);
  const deferredSearch = useDeferredValue(search);

  const tasks = useLiveQuery(() => listLocalEntities<Task>("task", true), [], []);
  const lists = useLiveQuery(() => listLocalEntities<TaskList>("list", true), [], []);
  const tags = useLiveQuery(() => listLocalEntities<Tag>("tag", true), [], []);
  const groups = useLiveQuery(() => listLocalEntities<TaskGroup>("group", true), [], []);
  const conflicts = useLiveQuery(() => clientDb.conflicts.toArray(), [], []);
  const outboxCount = useLiveQuery(() => clientDb.outbox.count(), [], 0);
  const lastSuccess = useLiveQuery(() => clientDb.meta.get(LAST_SUCCESSFUL_SYNC_META_ID), []);

  useEffect(() => {
    if (session && !session.authenticated) clearUndoHistory();
  }, [session?.authenticated]);

  useEffect(() => {
    if (view.kind === "list" && !lists.some(list => list.id === view.id && !list.deletedAt)
      || view.kind === "tag" && !tags.some(tag => tag.id === view.id && !tag.deletedAt)) {
      setView({ kind: "calendar", id: "calendar" });
    }
  }, [view, lists, tags]);

  useEffect(() => {
    const refreshBadge = () => {
      void updateAppBadge(incompleteCalendarTaskCountForToday(tasks));
    };
    refreshBadge();
    const timer = window.setInterval(refreshBadge, 60_000);
    return () => window.clearInterval(timer);
  }, [tasks]);

  function refreshSession(): Promise<void> {
    if (sessionRefreshPromise.current) return sessionRefreshPromise.current;
    const request = (async () => {
      try {
        const current = await getSession();
        if (!current.authenticated) {
          await forgetOfflineSession();
          setSession(current);
          setSyncState("synced");
          return;
        }

        if (current.username) await rememberOfflineSession(current.username);
        setSession({ ...current, offline: false });
        setSyncState("syncing");
        void syncNow().then(() => setSyncState("synced")).catch(() => setSyncState("offline"));
      } catch {
        setSession(await createOfflineClientSession());
        setSyncState("offline");
      }
    })();
    sessionRefreshPromise.current = request;
    void request.finally(() => {
      if (sessionRefreshPromise.current === request) sessionRefreshPromise.current = null;
    });
    return request;
  }

  async function handleSyncFailure(error: unknown): Promise<void> {
    if (isSessionApiError(error)) {
      await refreshSession();
      return;
    }
    setSyncState("offline");
  }

  useEffect(() => {
    let finished = false;
    const bootWatchdog = window.setTimeout(() => {
      if (finished) return;
      void createOfflineClientSession().then((offlineSession) => {
        if (finished) return;
        setSession(offlineSession);
        setSyncState("offline");
      });
    }, 5_000);
    void refreshSession().finally(() => {
      finished = true;
      window.clearTimeout(bootWatchdog);
    });
    const theme = (localStorage.getItem("my-checklist-theme") as ThemePreference | null) ?? "system";
    setThemePreference(theme);
    return () => {
      finished = true;
      window.clearTimeout(bootWatchdog);
    };
  }, []);

  useEffect(() => {
    if (!session?.offlineAccessBlocked) return;

    const retry = () => void refreshSession();
    const timer = window.setInterval(retry, DESKTOP_SERVER_RETRY_INTERVAL_MS);
    window.addEventListener("focus", retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", retry);
    };
  }, [session?.offlineAccessBlocked]);

  useEffect(() => {
    const syncImmediately = () => {
      if (!session?.authenticated || !navigator.onLine) return;
      if (session.offline) {
        void refreshSession();
        return;
      }
      setSyncState("syncing");
      void syncNow()
        .then(() => setSyncState("synced"))
        .catch((error: unknown) => void handleSyncFailure(error));
    };
    const online = () => syncImmediately();
    const offline = () => setSyncState("offline");
    const foreground = () => {
      if (document.visibilityState === "visible") syncImmediately();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", syncImmediately);
    document.addEventListener("visibilitychange", foreground);
    const unsubscribeEvents = session?.authenticated && !session.offline
      ? subscribeSyncEvents(syncImmediately)
      : () => undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") syncImmediately();
    }, 15_000);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", syncImmediately);
      document.removeEventListener("visibilitychange", foreground);
      unsubscribeEvents();
      window.clearInterval(timer);
    };
  }, [session?.authenticated, session?.offline]);

  async function forceCalendarSync(): Promise<void> {
    if (!session?.authenticated || !navigator.onLine) {
      setSyncState("offline");
      throw new Error("当前处于离线状态");
    }
    setSyncState("syncing");
    try {
      await syncNow();
      setSyncState("synced");
    } catch (error) {
      await handleSyncFailure(error);
      throw error;
    }
  }

  const visibleTasks = useMemo(() => {
    if (view.kind === "smart" && view.id === "trash") return selectTrashTasks(tasks, deferredSearch);
    let result = tasks.filter((task) => {
      const deleted = Boolean(task.deletedAt);
      if (deleted) return false;
      if (view.kind === "smart") {
        if (view.id === "inbox") return task.status === "active" && task.listId === INBOX_ID;
        if (view.id === "completed") return task.status === "completed";
      }
      if (view.kind === "list") return task.listId === view.id && (task.parentId ? true : task.status === "active");
      if (task.parentId) return false;
      if (view.kind === "tag") return task.status === "active" && task.tagIds.includes(view.id);
      return task.status === "active";
    });
    if (deferredSearch.trim()) {
      const needle = deferredSearch.trim().toLocaleLowerCase();
      result = tasks.filter((task) => !task.deletedAt && !task.parentId && `${task.title}\n${noteToPlainText(task.note)}`.toLocaleLowerCase().includes(needle));
    }
    const currentTime = Date.now();
    return result.sort((a, b) => {
      if (!deferredSearch.trim() && view.kind === "smart" && view.id === "completed") {
        const aTaskTime = taskDay(a)?.getTime();
        const bTaskTime = taskDay(b)?.getTime();
        const aDistance = aTaskTime === undefined ? Number.MAX_SAFE_INTEGER : Math.abs(aTaskTime - currentTime);
        const bDistance = bTaskTime === undefined ? Number.MAX_SAFE_INTEGER : Math.abs(bTaskTime - currentTime);
        if (aDistance !== bDistance) return aDistance - bDistance;
        return b.updatedAt.localeCompare(a.updatedAt);
      }
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return a.sortOrder - b.sortOrder;
    });
  }, [tasks, view, deferredSearch]);

  const selected = tasks.find((task) => task.id === selectedId && !task.deletedAt) ?? null;
  const selectedTrash = view.kind === "smart" && view.id === "trash"
    ? tasks.find((task) => task.id === selectedId && task.deletedAt) ?? null
    : null;
  const contextTask = taskContextMenu
    ? tasks.find((task) => task.id === taskContextMenu.taskId && !task.deletedAt) ?? null
    : null;
  const title = viewTitle(view, lists, tags);
  const topbarTitle = view.kind === "tag" ? "标签" : title;
  const syncStatus = <SyncStatus lastSuccess={lastSuccess?.value} pending={outboxCount} hasConflict={conflicts.length > 0}
    offline={Boolean(session?.offline) || !navigator.onLine} state={syncState} />;

  function openTaskContextMenu(taskId: string, x: number, y: number, allowDelete = false) {
    const task = tasks.find((item) => item.id === taskId && !item.deletedAt);
    if (!task) return;
    setTaskContextMenu({ taskId, x, y, allowDelete });
  }

  function openTaskContextMenuFromEvent(event: React.MouseEvent<HTMLElement>, task: Task) {
    event.preventDefault();
    event.stopPropagation();
    openTaskContextMenu(task.id, event.clientX, event.clientY, true);
  }

  async function createAndOpenSubtask(parent: Task) {
    setTaskContextMenu(null);
    setCalendarDraftId(null);
    const subtask = makeSubtask(parent, tasks);
    await saveEntity("task", subtask);
    setSelectedId(subtask.id);
  }

  async function deleteTaskFromCalendarContext(taskId: string) {
    await queueDelete("task", taskId);
    if (selectedId === taskId) setSelectedId(null);
    if (calendarDraftId === taskId) setCalendarDraftId(null);
    void syncNow();
  }

  async function restoreTrashTask(task: Task) {
    if (!canRestoreTrashTask(task)) return;
    if (task.parentId && !tasks.some(parent => parent.id === task.parentId && !parent.deletedAt)) {
      window.alert("请先恢复上级任务，再恢复这个子任务。");
      return;
    }
    await queueRestore("task", task);
    void syncNow().catch(() => undefined);
    if (selectedId === task.id) setSelectedId(null);
  }

  async function purgeTrashTask(task: Task) {
    if (!window.confirm(`永久删除“${task.title || "无标题"}”？此操作无法恢复。`)) return;
    await queuePurge("task", task.id);
    clearUndoHistory("永久删除无法使用 Ctrl+Z 恢复");
    if (selectedId === task.id) setSelectedId(null);
    void syncNow();
  }

  async function purgeAllTrashTasks() {
    if (!visibleTasks.length) return;
    if (!window.confirm(`永久删除回收站中的 ${visibleTasks.length} 个任务？此操作无法恢复。`)) return;
    for (const task of visibleTasks) await queuePurge("task", task.id);
    clearUndoHistory("清空回收站无法使用 Ctrl+Z 恢复");
    setSelectedId(null);
    void syncNow();
  }

  async function addQuick(event: React.FormEvent) {
    event.preventDefault();
    const title = quickTitle.trim();
    if (!title) return;
    const listId = view.kind === "list" ? view.id : view.kind === "smart" && view.id === "inbox" ? INBOX_ID : INBOX_ID;
    const task = makeTask(title, listId);
    setQuickTitle("");
    await saveEntity("task", task);
    setSelectedId(task.id);
  }

  async function addCalendarTask(start: Date, end: Date, allDay: boolean) {
    const task = makeTask("\u65b0\u65e5\u7a0b", INBOX_ID, allDay ? format(start, "yyyy-MM-dd") : undefined);
    if (!allDay) task.reminder = { offsetMinutes: 10 };
    const scheduledTask: Task = allDay
      ? task
      : {
          ...task,
          allDay: false,
          date: null,
          startAt: start.toISOString(),
          endAt: end.toISOString()
    };
    await saveEntity("task", scheduledTask);
    setCalendarDraftId(scheduledTask.id);
    setSelectedId(scheduledTask.id);
  }

  async function toggleComplete(task: Task) {
    await saveEntity("task", {
      ...task,
      status: task.status === "completed" ? "active" : "completed",
      completedAt: task.status === "completed" ? null : new Date().toISOString()
    });
  }

  async function addList() {
    const name = prompt("清单名称");
    if (!name?.trim()) return;
    await saveEntity("list", {
      ...createBaseEntity(),
      name: name.trim(),
      color: ["#5b5bd6", "#4ca77b", "#e5a11a", "#dc5b5b"][lists.length % 4],
      sortOrder: Date.now(),
      archived: false
    } satisfies TaskList);
  }

  async function addTag() {
    const name = prompt("标签名称");
    if (!name?.trim()) return;
    await saveEntity("tag", {
      ...createBaseEntity(),
      name: name.trim(),
      color: ["#8b70d6", "#2b91a8", "#d67b57", "#6e9d56"][tags.length % 4],
      sortOrder: Date.now()
    } satisfies Tag);
  }

  async function renameGroup(group: TaskGroup, name: string) {
    if (!name.trim() || name.trim() === group.name) return;
    await saveEntity("group", { ...group, name: name.trim() });
  }

  async function addBoardGroup(listId: string, name: string) {
    const normalizedName = name.trim();
    if (!normalizedName) return;
    await saveEntity("group", {
      ...createBaseEntity(),
      listId,
      name: normalizedName,
      sortOrder: Date.now()
    } satisfies TaskGroup);
  }

  async function renameUngroupedGroup(listId: string, name: string) {
    const normalizedName = name.trim();
    if (!normalizedName || normalizedName === "未分组") return;
    const group = {
      ...createBaseEntity(),
      listId,
      name: normalizedName,
      sortOrder: Date.now()
    } satisfies TaskGroup;
    const affected = tasksToNamedGroup(tasks, listId, group.id);
    await saveAction("命名分组", [
      { action: "upsert", type: "group", entity: group },
      ...affected.map(entity => ({ action: "upsert" as const, type: "task" as const, entity }))
    ]);
  }

  async function deleteGroup(group: TaskGroup) {
    const affected = tasksToUngroupAfterGroupDelete(tasks, group.id);
    await saveAction("删除分组", [
      ...affected.map(task => ({ action: "upsert" as const, type: "task" as const, entity: { ...task, groupId: null } })),
      { action: "delete", type: "group", id: group.id }
    ]);
  }

  async function addBoardTask(listId: string, groupId: string | null) {
    const task = { ...makeTask("新任务", listId), groupId };
    await saveEntity("task", task);
    setSelectedId(task.id);
  }

  async function moveBoardTask(taskId: string, groupId: string | null) {
    const updates = moveBoardTaskUpdates(tasks, taskId, groupId);
    if (updates.length) await saveTaskBatch("移动任务分组", updates);
  }

  async function nestBoardTask(taskId: string, parentId: string) {
    const updates = nestBoardTaskUpdates(tasks, taskId, parentId);
    await saveTaskBatch("调整子任务归属", updates);
  }

  async function reorderBoardSubtask(sourceId: string, targetId: string, placement: "before" | "after") {
    const reordered = reorderSiblingSubtasks(tasks, sourceId, targetId, placement);
    if (!reordered.length) return;
    await saveTaskBatch("调整子任务顺序", reordered);
  }

  async function reorderBoardTask(sourceId: string, targetId: string, placement: "before" | "after") {
    const reordered = reorderBoardTasks(tasks, sourceId, targetId, placement);
    if (!reordered.length) return;
    await saveTaskBatch("调整任务顺序", reordered);
  }

  function manageList(list: TaskList) {
    setListNameDraft(list.name);
    setListDialog(list);
  }

  async function deleteManagedList(list: TaskList) {
    if (!confirm(`删除清单“${list.name}”？其中任务会保留，但会回到收集箱。`)) return;
    const affected = tasks.filter((task) => task.listId === list.id && !task.deletedAt);
    const affectedGroups = groups.filter((group) => group.listId === list.id && !group.deletedAt);
    await saveAction("删除清单", [
      ...affected.map(task => ({ action: "upsert" as const, type: "task" as const, entity: { ...task, listId: INBOX_ID } })),
      ...affectedGroups.map(group => ({ action: "delete" as const, type: "group" as const, id: group.id })),
      { action: "delete", type: "list", id: list.id }
    ]);
    setListDialog(null);
    setView({ kind: "calendar", id: "calendar" });
  }

  async function manageTag(tag: Tag) {
    const value = prompt("修改标签名称；输入“删除”可移除标签", tag.name);
    if (value === null || value.trim() === tag.name) return;
    if (value.trim() === "删除") {
      if (confirm(`删除标签“${tag.name}”？任务本身不会删除。`)) {
        const affected = tasks.filter((task) => task.tagIds.includes(tag.id) && !task.deletedAt);
        await saveAction("删除标签", [
          ...affected.map(task => ({ action: "upsert" as const, type: "task" as const, entity: { ...task, tagIds: task.tagIds.filter((id) => id !== tag.id) } })),
          { action: "delete", type: "tag", id: tag.id }
        ]);
        setView({ kind: "calendar", id: "calendar" });
      }
      return;
    }
    if (value.trim()) await saveEntity("tag", { ...tag, name: value.trim() });
  }

  async function moveOrder(sourceId: string, targetId: string) {
    const sourceIndex = visibleTasks.findIndex((task) => task.id === sourceId);
    const targetIndex = visibleTasks.findIndex((task) => task.id === targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const ordered = [...visibleTasks];
    const [source] = ordered.splice(sourceIndex, 1);
    ordered.splice(targetIndex, 0, source);
    await saveTaskBatch("调整任务顺序", ordered.map((task, index) => ({ ...task, sortOrder: index * 1000 })));
  }

  if (!session) return <div className="splash"><div className="brand-mark"><img src="/icon-192.png?v=20261004-purple1" alt="" /></div><span>正在打开{APP_NAME}…</span></div>;
  if (!session.authenticated) return <AuthScreen session={session} onReady={() => void refreshSession()} />;

  return (
    <div className={`app-shell ${sidebarOpen ? "sidebar-is-open" : ""}`}>
      <Sidebar
        view={view}
        setView={(next) => { setView(next); setSidebarOpen(false); setSelectedId(null); }}
        lists={lists}
        tags={tags}
        onAddList={() => void addList()}
        onAddTag={() => void addTag()}
        onManageList={manageList}
        onManageTag={(tag) => void manageTag(tag)}
        onSettings={() => setSettingsOpen(true)}
      />
      {sidebarOpen && <button className="sidebar-scrim" aria-label="关闭菜单" onClick={() => setSidebarOpen(false)} />}

      <main className={`workspace ${view.kind === "calendar" ? "calendar-workspace" : ""}`}>
        <header className="topbar">
          <div className="topbar-heading"><p className="eyebrow">{view.kind === "calendar" ? "PLAN" : "TASKS"}</p><div className="topbar-title-row"><h1>{topbarTitle}</h1>{view.kind === "calendar" && <p className="calendar-brand-tagline">{BRAND_TAGLINE.split("，").map((phrase, index) => <span key={phrase}>{phrase}{index === 0 ? "，" : ""}</span>)}</p>}</div></div>
          <div className="topbar-tools">
            <ThemeQuickToggle />
            <label className="search-box"><Search size={17} /><input value={search} placeholder="搜索任务" onChange={(event) => setSearch(event.target.value)} /></label>
            {syncStatus}
          </div>
        </header>

        {conflicts.length > 0 && (
          <section className="conflict-banner">
            <div><strong>发现多端修改冲突</strong><span>请选择保留哪个版本，系统不会静默覆盖。</span></div>
            <button onClick={() => void resolveConflict(conflicts[0].id, "server")}>保留服务器</button>
            <button className="primary-small" onClick={() => void resolveConflict(conflicts[0].id, "local")}>保留本机</button>
          </section>
        )}

        {view.kind === "calendar" ? (
          <CalendarView
            syncStatus={syncStatus}
            tasks={calendarTasksForDisplay(tasks)}
            lists={lists}
            onChange={(task) => void saveEntity("task", task)}
            onSelect={(id) => { setCalendarDraftId(null); setSelectedId(id); }}
            onTaskContextMenu={(taskId, x, y) => openTaskContextMenu(taskId, x, y, true)}
            onCreate={(start, end, allDay) => void addCalendarTask(start, end, allDay)}
            onForceSync={forceCalendarSync}
          />
        ) : view.kind === "list" && lists.some(list => list.id === view.id && !list.deletedAt) ? (
          <ListBoard
            key={view.id}
            list={lists.find((list) => list.id === view.id)!}
            groups={groups.filter((group) => group.listId === view.id && !group.deletedAt)}
            tasks={visibleTasks}
            tags={tags}
            onSelect={setSelectedId}
            onTaskContextMenu={openTaskContextMenuFromEvent}
            onRenameGroup={(group, name) => void renameGroup(group, name)}
            onRenameUngrouped={(name) => void renameUngroupedGroup(view.id, name)}
            onDeleteGroup={(group) => void deleteGroup(group)}
            onAddGroup={(name) => void addBoardGroup(view.id, name)}
            onAddTask={(groupId) => void addBoardTask(view.id, groupId)}
            onMoveTask={(taskId, groupId) => void moveBoardTask(taskId, groupId)}
            onNestTask={(taskId, parentId) => void nestBoardTask(taskId, parentId)}
            onReorderTask={(sourceId, targetId, placement) => void reorderBoardTask(sourceId, targetId, placement)}
            onReorderSubtask={(sourceId, targetId, placement) => void reorderBoardSubtask(sourceId, targetId, placement)}
            onComplete={(task) => void toggleComplete(task)}
            expandedParentId={selected?.parentId ?? null}
          />
        ) : view.kind === "smart" && view.id === "completed" ? (
          <CompletedView
            tasks={visibleTasks}
            lists={lists}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onTaskContextMenu={openTaskContextMenuFromEvent}
            onRestore={(task) => void toggleComplete(task)}
          />
        ) : view.kind === "smart" && view.id === "trash" ? (
          <TrashView
            searching={Boolean(deferredSearch.trim())}
            tasks={visibleTasks}
            lists={lists}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onRestore={(task) => void restoreTrashTask(task)}
            onPurge={(task) => void purgeTrashTask(task)}
            onPurgeAll={() => void purgeAllTrashTasks()}
          />
        ) : (
          <div className="list-surface">
            {view.kind === "tag" && <header className="collection-titlebar"><p>标签任务</p><h1>{title}</h1></header>}
            <form className="quick-add" onSubmit={addQuick}>
              <Plus size={21} />
              <input value={quickTitle} onChange={(event) => setQuickTitle(event.target.value)} placeholder={`添加到${title}，按回车保存`} />
              <button type="submit" aria-label="添加任务"><Check size={17} /></button>
            </form>
            <div className="list-summary"><span>{visibleTasks.length} 项</span>{search && <button onClick={() => setSearch("")}>清除搜索</button>}</div>
            {visibleTasks.length ? (
              <VirtualTaskList
                tasks={visibleTasks}
                selectedId={selectedId}
                isTrash={view.kind === "smart" && view.id === "trash"}
                onSelect={setSelectedId}
                onTaskContextMenu={openTaskContextMenuFromEvent}
                onComplete={(task) => view.kind === "smart" && view.id === "trash" ? void restoreTrashTask(task) : void toggleComplete(task)}
                onMoveOrder={(source, target) => void moveOrder(source, target)}
              />
            ) : (
              <section className="task-list"><div className="empty-state"><div><Check size={25} /></div><h2>这里已经清空</h2><p>添加一项任务，或者换个清单看看。</p></div></section>
            )}
          </div>
        )}
      </main>

      {contextTask && taskContextMenu && <TaskContextMenu
        key={`${contextTask.id}:${taskContextMenu.x}:${taskContextMenu.y}`}
        task={contextTask}
        lists={lists}
        groups={groups}
        tags={tags}
        position={{ x: taskContextMenu.x, y: taskContextMenu.y }}
        onUpdate={(task) => void saveEntity("task", task)}
        onAddSubtask={() => void createAndOpenSubtask(contextTask)}
        onDelete={taskContextMenu.allowDelete ? () => void deleteTaskFromCalendarContext(contextTask.id) : undefined}
        onClose={() => setTaskContextMenu(null)}
      />}

      {selected && (view.kind === "calendar" || view.kind === "list" ? (
        <div className="calendar-popover-layer">
          <TaskDetail
            task={selected}
            tasks={tasks}
            lists={lists}
            tags={tags}
            calendarPopover
            isNew={view.kind === "calendar" && calendarDraftId === selected.id}
            onAddSubtask={(parent) => void createAndOpenSubtask(parent)}
            onClose={() => { setSelectedId(null); setCalendarDraftId(null); }}
            onDeleted={() => { setSelectedId(null); setCalendarDraftId(null); }}
          />
        </div>
      ) : <TaskDetail task={selected} tasks={tasks} lists={lists} tags={tags} onClose={() => setSelectedId(null)} onDeleted={() => setSelectedId(null)} />)}
      {selectedTrash && <TrashPreview task={selectedTrash} lists={lists} onClose={() => setSelectedId(null)} onRestore={() => void restoreTrashTask(selectedTrash)} />}
      {listDialog && createPortal(<div className="modal-backdrop" role="presentation" onPointerDown={() => setListDialog(null)}>
        <section className="modal-card list-manage-dialog" role="dialog" aria-modal="true" aria-labelledby="list-manage-title" onPointerDown={(event) => event.stopPropagation()}>
          <header><h2 id="list-manage-title">管理清单</h2><button type="button" aria-label="关闭管理清单" onClick={() => setListDialog(null)}><X size={20} /></button></header>
          <form className="list-manage-form" onSubmit={(event) => {
            event.preventDefault();
            const name = listNameDraft.trim();
            if (!name) return;
            void saveEntity("list", { ...listDialog, name }).then(() => setListDialog(null));
          }}>
            <label>清单名称<input aria-label="清单名称" autoFocus maxLength={80} value={listNameDraft} onChange={(event) => setListNameDraft(event.target.value)} /></label>
            <div className="list-manage-actions">
              <button className="danger-button" type="button" onClick={() => void deleteManagedList(listDialog)}><Trash2 size={16} />删除清单</button>
              <div><button type="button" onClick={() => setListDialog(null)}>取消</button><button className="primary-small" type="submit" disabled={!listNameDraft.trim()}>保存</button></div>
            </div>
          </form>
        </section>
      </div>, document.body)}
      {settingsOpen && <SettingsDialog session={session} onClose={() => setSettingsOpen(false)} onLoggedOut={() => { setSettingsOpen(false); void refreshSession(); }} />}

      <UndoControls />
      <nav className="mobile-tabs">
        <button className={view.kind === "calendar" ? "active" : ""} onClick={() => setView({ kind: "calendar", id: "calendar" })}><CalendarDays /><span>日历</span></button>
        <button onClick={() => setSidebarOpen(true)}><MoreHorizontal /><span>更多</span></button>
      </nav>
    </div>
  );
}

function viewTitle(view: View, lists: TaskList[], tags: Tag[]): string {
  if (view.kind === "calendar") return "日历";
  if (view.kind === "list") return lists.find((list) => list.id === view.id)?.name ?? "清单";
  if (view.kind === "tag") return tags.find((tag) => tag.id === view.id)?.name ?? "标签";
  return {
    inbox: "收集箱",
    completed: "已完成",
    trash: "回收站"
  }[view.id];
}
