param([Parameter(Mandatory = $true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath($OutputDirectory)
$null = [IO.Directory]::CreateDirectory($root)
$scriptOut = Join-Path $root 'application\scripts'
$null = [IO.Directory]::CreateDirectory($scriptOut)
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$icon = Join-Path $PSScriptRoot '..\..\assets\branding\zhixu-launcher-loop.ico'
$source = Join-Path $PSScriptRoot 'Launcher.cs'
# Keep this build script ASCII so it also works in Windows PowerShell 5.1.
$openName = -join ([char[]](0x6253,0x5f00,0x77e5,0x5e8f))
$manageName = -join ([char[]](0x7ba1,0x7406,0x77e5,0x5e8f))
$guideName = -join ([char[]](0x4f7f,0x7528,0x8bf4,0x660e))
$output = Join-Path $root ($openName + '.exe')
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll "/win32icon:$icon" "/out:$output" $source
if ($LASTEXITCODE -ne 0) { throw 'Could not compile the Windows launcher.' }
Copy-Item -LiteralPath $output -Destination (Join-Path $root ($manageName + '.exe')) -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-distribution.mjs') -Destination $scriptOut -Force
$readme = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'usage.txt'))
[IO.File]::WriteAllText((Join-Path $root ($guideName + '.txt')), ($readme -replace '\r?\n', "`r`n"), (New-Object Text.UTF8Encoding($true)))
