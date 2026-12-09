param(
    [string]$AppOrigin = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodePath = "C:\Program Files\nodejs\node.exe"
$npmPath = "C:\Program Files\nodejs\npm.cmd"

$isAdministrator = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdministrator) {
    throw "请右键 PowerShell 选择'以管理员身份运行'，再执行此脚本。"
}
if (-not (Test-Path -LiteralPath $nodePath)) {
    throw "没有找到 Node.js 24，请先安装 Node.js 24 或更高版本。"
}
$major = [int]((& $nodePath --version).TrimStart("v").Split(".")[0])
if ($major -lt 24) {
    throw "当前 Node.js 版本过低，需要 24 或更高版本。"
}
if (-not $AppOrigin) {
    $AppOrigin = Read-Host "请输入 Tailscale HTTPS 地址（例如 https://my-pc.example.ts.net）"
}
if ($AppOrigin -notmatch "^https://.+\.ts\.net/?$") {
    throw "地址应为 Tailscale 提供的 https://*.ts.net 地址。"
}
$AppOrigin = $AppOrigin.TrimEnd("/")

Set-Location -LiteralPath $projectRoot
& $npmPath install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "依赖安装失败。" }
& $npmPath run build
if ($LASTEXITCODE -ne 0) { throw "生产构建失败。" }
& $nodePath "scripts\generate-env.mjs" "--origin=$AppOrigin"
if ($LASTEXITCODE -ne 0) { throw "配置生成失败。" }

& (Join-Path $PSScriptRoot 'build-launcher.ps1')
$action = New-ScheduledTaskAction -Execute (Join-Path $PSScriptRoot 'ChecklistLauncher.exe') -WorkingDirectory $projectRoot
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "MyChecklist" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName "MyChecklist"

$tailscale = Get-Command "tailscale.exe" -ErrorAction SilentlyContinue
if ($tailscale) {
    & $tailscale.Source up --unattended=true
    & $tailscale.Source serve --bg "http://127.0.0.1:8787"
    Write-Host "Tailscale Serve 已配置。"
} else {
    Write-Warning "尚未安装 Tailscale。安装并登录后运行：tailscale up --unattended=true"
    Write-Warning "然后运行：tailscale serve --bg http://127.0.0.1:8787"
}

Start-Sleep -Seconds 2
$health = Invoke-RestMethod -Uri "http://127.0.0.1:8787/api/v1/health"
if ($health.status -ne "ok") { throw "服务健康检查失败。" }

Write-Host ""
Write-Host "安装完成。"
Write-Host "1. 在本机打开 http://127.0.0.1:8787 完成首次账户设置。"
Write-Host "2. 在 iPhone 上打开 $AppOrigin 并添加到主屏幕。"
Write-Host "3. 进入“设置与数据”开启通知。"
