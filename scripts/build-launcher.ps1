$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'ChecklistLauncher.cs'
$output = Join-Path $PSScriptRoot 'ChecklistLauncher.exe'
if (!(Test-Path -LiteralPath $output) -or (Get-Item -LiteralPath $output).LastWriteTimeUtc -lt (Get-Item -LiteralPath $source).LastWriteTimeUtc) {
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$output" $source
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the background launcher.' }
}
