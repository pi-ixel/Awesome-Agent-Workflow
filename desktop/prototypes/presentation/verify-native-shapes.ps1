param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$AllPresets,
    [switch]$Tall,
    [switch]$Adjusted
)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$harness = Join-Path $PSScriptRoot 'verify-ui.cjs'
$scope = if ($AllPresets) { 'all' } else { 'catalog' }
if ($Tall) { $scope += '-tall' }
if ($Adjusted) { $scope += '-adjusted' }
$result = node $harness '原生形状目录.pptx' $dir $edge native-shape-parity $scope
if ($LASTEXITCODE) { throw '画布样张生成失败' }
$manifest = $result | ConvertFrom-Json -AsHashtable
$original = (Get-FileHash -LiteralPath $manifest.saved).Hash
Add-Type -AssemblyName System.Drawing
$alreadyRunning = [bool](Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
$app = New-Object -ComObject PowerPoint.Application
try {
    $deck = $app.Presentations.Open($manifest.saved, -1, 0, 0)
    try {
        if ($deck.Slides.Count -ne $manifest.sheets.Count) { throw 'PowerPoint 重开页数不符' }
        for ($i = 0; $i -lt $manifest.sheets.Count; $i++) {
            $page = $deck.Slides.Item($i + 1)
            $sheet = $manifest.sheets[$i]
            if ($page.Shapes.Count -ne $sheet.shapes.Count) { throw 'PowerPoint 重开对象数不符' }
            $reference = Join-Path $dir "PowerPoint-$($i + 1).png"
            $canvas = [Drawing.Bitmap]::new($sheet.canvas)
            try { $page.Export($reference, 'PNG', $canvas.Width, $canvas.Height) }
            finally { $canvas.Dispose() }
            $sheet.reference = $reference
        }
    } finally { $deck.Close() }
} finally { if (!$alreadyRunning -and $app.Presentations.Count -eq 0) { $app.Quit() } }
if ((Get-FileHash -LiteralPath $manifest.saved).Hash -ne $original) { throw '对照改写了样本' }
$manifestFile = Join-Path $dir 'comparison.json'
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestFile -Encoding utf8NoBOM
$comparison = node $harness $manifestFile $dir $edge native-shape-compare $scope
if ($LASTEXITCODE) { throw '原生形状像素对照失败' }
[pscustomobject]@{ Saved = $manifest.saved; AdjustedCount = $manifest.adjustedCount; Stats = $comparison | ConvertFrom-Json } | ConvertTo-Json -Depth 5 -Compress
