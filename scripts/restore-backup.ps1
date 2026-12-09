param(
    [Parameter(Mandatory = $true)]
    [string]$BackupFile
)

$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$dataDirectory = Join-Path $projectRoot "data"
$resolvedData = [System.IO.Path]::GetFullPath($dataDirectory)
if (-not $resolvedData.StartsWith($projectRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "数据目录不在项目目录内，已停止恢复。"
}
$resolvedBackup = (Resolve-Path -LiteralPath $BackupFile).Path
if ([System.IO.Path]::GetExtension($resolvedBackup) -ne ".zip") {
    throw "只支持本应用生成的 ZIP 备份。"
}

$restoreTemp = Join-Path $env:TEMP ("my-checklist-restore-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $restoreTemp | Out-Null
try {
    Expand-Archive -LiteralPath $resolvedBackup -DestinationPath $restoreTemp
    if (-not (Test-Path -LiteralPath (Join-Path $restoreTemp "app.sqlite"))) {
        throw "备份中缺少 app.sqlite，不能恢复。"
    }
    Stop-ScheduledTask -TaskName "MyChecklist" -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
    if (Test-Path -LiteralPath $dataDirectory) {
        $recoveryName = "data.before-restore-" + (Get-Date -Format "yyyyMMdd-HHmmss")
        $recoveryPath = Join-Path $projectRoot $recoveryName
        Move-Item -LiteralPath $dataDirectory -Destination $recoveryPath
        Write-Host "原数据已保留在 $recoveryPath"
    }
    New-Item -ItemType Directory -Path $dataDirectory | Out-Null
    Copy-Item -LiteralPath (Join-Path $restoreTemp "app.sqlite") -Destination (Join-Path $dataDirectory "app.sqlite")
    $attachmentSource = Join-Path $restoreTemp "attachments"
    if (Test-Path -LiteralPath $attachmentSource) {
        Copy-Item -LiteralPath $attachmentSource -Destination (Join-Path $dataDirectory "attachments") -Recurse
    } else {
        New-Item -ItemType Directory -Path (Join-Path $dataDirectory "attachments") | Out-Null
    }
    New-Item -ItemType Directory -Path (Join-Path $dataDirectory "backups") | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $dataDirectory "temp") | Out-Null
    Start-ScheduledTask -TaskName "MyChecklist"
    Write-Host "恢复完成，服务已重新启动。"
} finally {
    if (Test-Path -LiteralPath $restoreTemp) {
        Remove-Item -LiteralPath $restoreTemp -Recurse -Force
    }
}
