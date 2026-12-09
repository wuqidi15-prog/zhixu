# Package the approved, full-bleed image into platform-required PNG sizes.
# This only resamples the master; no cropping, recoloring, or redesign.
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$sourcePath = Join-Path $projectRoot 'assets/branding/app-icon-purple-master.png'
Add-Type -AssemblyName System.Drawing
$sourceImage = [System.Drawing.Image]::FromFile($sourcePath)
try {
    if ($sourceImage.Width -ne $sourceImage.Height) { throw 'App icon master must be square.' }
    $targets = @(
        @{ Name = 'icon-192.png'; Size = 192 },
        @{ Name = 'icon-512.png'; Size = 512 },
        @{ Name = 'apple-touch-icon.png'; Size = 180 }
    )
    foreach ($target in $targets) {
        $bitmap = [System.Drawing.Bitmap]::new($target.Size, $target.Size, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $graphics.DrawImage($sourceImage, 0, 0, $target.Size, $target.Size)
            $destination = Join-Path $projectRoot ('public/' + $target.Name)
            $bitmap.Save($destination, [System.Drawing.Imaging.ImageFormat]::Png)
            Write-Output ($target.Name + ': ' + $target.Size + 'x' + $target.Size)
        } finally {
            $graphics.Dispose()
            $bitmap.Dispose()
        }
    }
} finally {
    $sourceImage.Dispose()
}
