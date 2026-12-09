param([Parameter(Mandatory)][string]$OutputDirectory, [string]$Ffmpeg = 'ffmpeg')
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
node (Join-Path $PSScriptRoot 'verify-media-fixtures.cjs') $dir $edge standard
if ($LASTEXITCODE) { throw '无法生成视频样本' }
$extensions = '3gp','3g2'
foreach ($extension in $extensions) {
    & $Ffmpeg -hide_banner -loglevel error -i (Join-Path $dir 'sample.mp4') -i (Join-Path $dir 'sample.wav') -map '0:v:0' -map '1:a:0' -c:v copy -c:a aac -shortest -movflags '+faststart' -f $extension (Join-Path $dir "sample.$extension")
    if ($LASTEXITCODE) { throw "无法生成 $extension 验收样本" }
}
Copy-Item -LiteralPath (Join-Path $dir 'sample.3gp') -Destination (Join-Path $dir 'wrong.3g2')
$sample = Join-Path $dir '3GP 和 3G2 视频.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $null = $deck.Slides.Add(1, 12)
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'media-mobile'
if ($LASTEXITCODE) { throw '3GP 和 3G2 预览验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$zip = [IO.Compression.ZipFile]::OpenRead($result.saved)
try {
    foreach ($extension in $extensions) {
        $entry = @($zip.Entries | Where-Object { $_.FullName -like "ppt/media/*.$extension" })
        if ($entry.Count -ne 1) { throw "PPTX 未保留唯一的 $extension 部件" }
        $stream = $entry[0].Open()
        try { $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)) }
        finally { $stream.Dispose() }
        if ($actual -ne (Get-FileHash -LiteralPath (Join-Path $dir "sample.$extension")).Hash) {
            throw "PPTX 内嵌 $extension 字节不符"
        }
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    if ($shapes.Count -ne 2 -or $shapes.Item(1).MediaType -ne 3 -or $shapes.Item(2).MediaType -ne 3) {
        throw 'PowerPoint 重开的视频对象不符'
    }
    $result | Add-Member -NotePropertyName powerPointLengths -NotePropertyValue @(
        $shapes.Item(1).MediaFormat.Length, $shapes.Item(2).MediaFormat.Length
    )
    if ($result.powerPointLengths.Where({ $_ -lt 1900 }).Count) { throw 'PowerPoint 没有读到完整视频时长' }
    $settings = $deck.SlideShowSettings
    $settings.ShowType = 2
    $window = $settings.Run()
    $positions = foreach ($i in 1..$shapes.Count) {
        $player = $window.View.Player($shapes.Item($i).Id)
        $player.Play()
        $watch = [Diagnostics.Stopwatch]::StartNew()
        do {
            Start-Sleep -Milliseconds 50
            $position = $player.CurrentPosition
        } until ($position -ge 150 -or $watch.ElapsedMilliseconds -ge 2400)
        if ($position -lt 150) { throw "PowerPoint 放映没有播放第 $i 个视频" }
        $player.Stop()
        $position
    }
    $result | Add-Member -NotePropertyName powerPointPlayPositions -NotePropertyValue $positions
} finally {
    if ($window) { try { $window.View.Exit() } catch {} }
    try { $deck.Close() } catch {}
}
$result | ConvertTo-Json -Depth 5 -Compress
