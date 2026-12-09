$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $projectRoot ".env"
$nodeCommand = Get-Command "node.exe" -ErrorAction SilentlyContinue

if (-not (Test-Path -LiteralPath $envFile)) {
    throw "缺少 .env，请先运行 scripts\install-windows.ps1"
}
if (-not $nodeCommand) {
    throw "没有找到 Node.js，请先安装 Node.js 24 或更高版本。"
}

Get-Content -LiteralPath $envFile -Encoding UTF8 | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#")) {
        $separator = $line.IndexOf("=")
        if ($separator -gt 0) {
            $name = $line.Substring(0, $separator)
            $value = $line.Substring($separator + 1)
            [Environment]::SetEnvironmentVariable($name, $value, "Process")
        }
    }
}

Set-Location -LiteralPath $projectRoot
& $nodeCommand.Source "dist\server\index.js"
exit $LASTEXITCODE
