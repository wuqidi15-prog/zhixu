# 知序

知序是一套部署在个人 Windows PC 上的单用户任务管理 PWA。iPhone、iPad 和电脑可通过 Tailscale 私网访问同一份数据。

## 已实现

- 收集箱、自定义清单、今天、最近七天、逾期、已完成和 7 天回收站
- 标题、备注、全天日期、起止时间、优先级、置顶、标签和检查项
- 任务备注之间复制粘贴可保留标题、加粗、斜体、下划线、高亮、列表、缩进和分隔线；Ctrl+Shift+V 仍可粘贴纯文字。正文中的附件只复制名称，需要文件时请在目标任务上传。
- 搜索、保存筛选器、日期/优先级/创建时间排序和拖动排序
- 月历、周历、拖动改期和时间块调整
- 固定日历周期任务：每天、每周、每月、每年
- 每任务一次 Web Push 提醒，服务器离线不超过 24 小时会补发
- 手机与电脑增量同步、离线编辑、幂等操作和显式冲突处理。顶部显示本机上次成功同步的时间；离线、失败或尚有修改待上传时会另外标明。
- 任务可上传图片、PDF、Word 和 Excel，每个附件最大 20 MB。将 PDF 拖进或粘贴到备注，正文里会插入带红色图标、文件名和大小的文件卡片。PDF 长文件名自动换行，点击可在新标签页打开。
- JSON、CSV 数据导出、操作历史和每日完整备份
- 单用户密码、Argon2id、HttpOnly 会话、CSRF 和登录限速

## Windows 离线分发

给其他人使用时，优先分发 **Windows x64 离线包**。收件人将 ZIP 完整解压到固定目录，双击「打开知序.exe」，在首次设置页创建自己的账号。包内自带 Node.js 和运行依赖。开机登录后自启、退出后台服务等操作见包内「使用说明.txt」。

维护者在装有项目依赖和官方 Node.js 24.15.0 x64 的 Windows 开发机执行 `npm.cmd run package:windows`，成品位于 `outputs\知序分发`。打包单独编译程序，不复制开发机的账号、配置、清单和附件。将 ZIP 完整解压至项目外的新目录后，可运行 `node scripts/verify-windows-distribution.mjs "解压目录" --browser`，用临时账号验证注册、保存、备份和重启后登录。

## 源码部署环境

- Windows 10/11
- Node.js 24 或更高
- Tailscale Windows 客户端
- iOS 17 或更高

## 安装到长期运行的 PC

1. 安装 Tailscale，在 PC 与 iPhone 上登录同一个 Tailnet。
2. 以管理员身份打开 PowerShell。
3. 在项目目录执行：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-windows.ps1
   ```

4. 脚本会创建计划任务 `MyChecklist`。当前 Windows 用户登录后，知序以普通权限在后台运行，只监听本机回环地址。也可以在任务计划程序里手动运行该任务。
5. 在 PC 打开 `http://127.0.0.1:8787`，创建唯一账户。
6. 在 iPhone 打开 Tailscale HTTPS 地址，通过分享菜单选择“添加到主屏幕”。
7. 从主屏幕启动“我的清单”，进入“设置与数据”开启通知并发送测试。

如果安装脚本没有检测到 Tailscale，安装并登录后，以管理员身份执行：

```powershell
tailscale up --unattended=true
tailscale serve --bg http://127.0.0.1:8787
```

## 本地开发

```powershell
npm.cmd install
npm.cmd run dev
```

- 网页开发地址：`http://127.0.0.1:5173`
- API 地址：`http://127.0.0.1:8787`

## 代码维护

前端通用逻辑已按日历、看板任务、附件、颜色、主题和设置拆分，维护入口见 [`docs/维护与模块说明.md`](docs/维护与模块说明.md)。真实数据、密钥、日志和构建产物不会纳入 Git。

## BAT 一键启动

在项目目录的命令行中运行：

```powershell
.\启动服务.bat
```

也可以直接双击项目根目录下的 `启动服务.bat`。脚本会检查服务状态，首次运行时自动安装依赖、生成 `.env` 安全配置、构建并启动生产服务。启动后访问 `http://127.0.0.1:8787`，保持命令行窗口打开；按 `Ctrl+C` 停止服务。

生产构建与运行：

```powershell
npm.cmd run build
node .\dist\server\index.js
```

## 数据与分析

- SQLite：`data\app.sqlite`
- 附件：`data\attachments`
- 自动备份：`data\backups`
- 运行日志：`logs\app-YYYY-MM-DD.log`（自动保留 14 天）
- 设置页可导出完整 JSON，或适合 Excel/Python/Codex 的 CSV 压缩包。
- `audit_events` 保存创建、修改、移动、完成、延期、删除及提醒记录；不会保存附件正文，也不会把任务备注写入服务器日志。

## 备份恢复

系统每天凌晨 2 点以后在服务运行时生成包含数据库与附件的 ZIP，保留最近 14 份。

要确认备份确实能恢复，可在项目目录运行以下演练。默认选最新一份，也可在命令末尾指定 ZIP 路径。需要 Python 3.11+、Pillow，以及 PATH 中的 Poppler（`pdfinfo`、`pdftoppm`）。

```powershell
py -3 scripts/verify-backup.py
```

演练在本机临时目录解包，以只读方式检查 SQLite 和任务记录；逐个核对附件大小和 SHA-256，渲染 PDF 全部页面、解码图片，并检查 DOCX/XLSX 压缩包。运行结束即清理临时副本，不停服务，不改现有数据。命令退出码为 0 表示检查通过。

需要真正替换当前数据时，以管理员身份运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\restore-backup.ps1 -BackupFile ".\data\backups\my-checklist-....zip"
```

恢复脚本会先停止服务，并把恢复前的数据移动到项目内带时间戳的保留目录。

## 验证

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run build
```

浏览器端到端测试配置同时包含 Chromium 和移动 WebKit；首次运行 Playwright 前需要安装对应浏览器：

```powershell
npx.cmd playwright install chromium webkit
npm.cmd run e2e
```

## 已知边界

- PC 关机时，手机仍可离线编辑任务，但同步、附件和即时提醒会延迟。
- 附件正文不做离线缓存。
- 第一个版本不包含滴答数据导入、自然语言日期、分析看板、多人协作、习惯或番茄钟。
- iOS Web Push 只有从主屏幕运行 PWA 后才能授权。
