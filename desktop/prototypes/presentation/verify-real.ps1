param([Parameter(Mandatory)][string]$Fixtures,[Parameter(Mandatory)][string]$Results)
$ErrorActionPreference = 'Stop'
$env:AAW_PPT_FIXTURES = (Resolve-Path $Fixtures).Path
$env:AAW_PPT_RESULTS = [IO.Path]::GetFullPath($Results)
Push-Location $PSScriptRoot
try {
    cargo test --locked --release -j1 real_roundtrip -- --include-ignored
    if ($LASTEXITCODE) { throw 'Rust 原格式读写验证失败' }
} finally { Pop-Location }
# PowerPoint 仅用作独立验收程序。
$powerpoint = New-Object -ComObject PowerPoint.Application
$ext = 'pptx'
$file = Join-Path $env:AAW_PPT_RESULTS "项目复盘.$ext"
$original = $powerpoint.Presentations.Open((Join-Path $env:AAW_PPT_FIXTURES "项目复盘.$ext"),-1,0,0)
try {
    $expectedIds = @(2,1,3 | ForEach-Object { $original.Slides.Item($_).SlideID })
} finally { $original.Close() }
$presentation = $powerpoint.Presentations.Open($file,-1,0,0)
try {
    $savedIds = @(1..3 | ForEach-Object { $presentation.Slides.Item($_).SlideID })
    if (($expectedIds -join ',') -ne ($savedIds -join ',')) { throw "$ext PowerPoint 页序或标识不匹配" }
    $slide = $presentation.Slides.Item(1)
    $titles = @($slide.Shapes | Where-Object { $_.HasTextFrame } | ForEach-Object { $_.TextFrame.TextRange.Text })
    if ($presentation.Slides.Count -ne 3 -or $titles -notcontains '本周已完成交付') { throw "$ext 保存后内容异常" }
    $title = $slide.Shapes.Item(2)
    $bounds = @($title.Left, $title.Top, $title.Width, $title.Height)
    $expected = @(90,117,540,63)
    for ($i=0; $i -lt 4; $i++) {
        if ([Math]::Abs($bounds[$i]-$expected[$i]) -gt 0.15) { throw "$ext PowerPoint 坐标不匹配：$bounds" }
    }
    $slide.Export((Join-Path $env:AAW_PPT_RESULTS "$ext-slide1.png"),'PNG',1280,720)
    [pscustomobject]@{Format=$ext;Slides=$presentation.Slides.Count;Title='本周已完成交付';SHA256=(Get-FileHash $file).Hash}
} finally { $presentation.Close() }
$rotated=$powerpoint.Presentations.Open((Join-Path $env:AAW_PPT_RESULTS "旋转后.$ext"),-1,0,0)
try {
    $shape=$rotated.Slides.Item(1).Shapes.Item(2)
    $actual=@($shape.Left,$shape.Top,$shape.Width,$shape.Height,$shape.Rotation)
    $wanted=@(90,117,540,63,75)
    for($i=0;$i -lt $actual.Count;$i++) {
        if ([Math]::Abs($wanted[$i]-$actual[$i]) -gt 0.15){throw "$ext 旋转后位置或角度错误：$actual"}
    }
}finally{$rotated.Close()}
$deleted = $powerpoint.Presentations.Open((Join-Path $env:AAW_PPT_RESULTS "删除后.$ext"),-1,0,0)
try {
    $remaining = @($deleted.Slides | ForEach-Object { $_.SlideID })
    if (($remaining -join ',') -ne ($expectedIds[1..2] -join ',')) {throw "$ext 删除后页数、标识或顺序异常"}
} finally { $deleted.Close() }
