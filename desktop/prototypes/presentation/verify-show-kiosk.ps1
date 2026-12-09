param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixture,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $root '展台放映.pptx'
Add-Type -AssemblyName System.IO.Compression.FileSystem

if ($NativeFixture) {
    Copy-Item -LiteralPath $NativeFixture -Destination $source
} else {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        for ($index = 1; $index -le 3; $index++) {
            $slide = $deck.Slides.Add($index, 12)
            $shape = $slide.Shapes.AddTextbox(1, 60, 45, 250, 50)
            $shape.TextFrame.TextRange.Text = "展台样本 $index"
            $link = $slide.Shapes.AddShape(1, 70, 165, 210, 65)
            $link.TextFrame.TextRange.Text = '链接到下一页'
            $link.ActionSettings.Item(1).Action = 1
            $transition = $slide.SlideShowTransition
            $transition.AdvanceOnClick = -1
            $transition.AdvanceOnTime = -1
            $transition.AdvanceTime = 1.1
            if ($index -eq 2) {
                $effect = $slide.TimeLine.MainSequence.AddEffect($shape, 10, 0, 1)
                $effect.Timing.Duration = 0.35
            }
        }
        $deck.SlideShowSettings.ShowType = 3
        $deck.SlideShowSettings.AdvanceMode = 2
        $deck.SlideShowSettings.LoopUntilStopped = -1
        $deck.SaveAs($source,24)
    } finally {
        $deck.Close()
    }
}

function Read-ShowPartHashes([string]$Path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $hashes = @{}
        foreach ($entry in $archive.Entries) {
            $stream = $entry.Open()
            try { $hashes[$entry.FullName] = (Get-FileHash -InputStream $stream).Hash }
            finally { $stream.Dispose() }
        }
        return $hashes
    } finally {
        $archive.Dispose()
    }
}

$original = (Get-FileHash -LiteralPath $source).Hash
$previousCli = $env:AAW_SLIDES_EXE
try {
    if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
    $verification = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $root $Edge 'show-kiosk'
    if ($LASTEXITCODE -ne 0) { throw '展台浏览器放映验收失败' }
} finally {
    $env:AAW_SLIDES_EXE = $previousCli
}
if ((Get-FileHash -LiteralPath $source).Hash -ne $original) { throw '验收原件被写入' }
$result = $verification | ConvertFrom-Json
$saved = $result.saved
$before = Read-ShowPartHashes $source
$after = Read-ShowPartHashes $saved
$changed = @($before.Keys | Where-Object { $before[$_] -ne $after[$_] })
if ($changed.Count -ne 1 -or $changed[0] -ne 'ppt/presProps.xml' -or
    @(Compare-Object ($before.Keys | Sort-Object) ($after.Keys | Sort-Object)).Count -ne 0) {
    throw "放映方式改写了其他部件：$changed"
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $settings = $deck.SlideShowSettings
    if ($settings.ShowType -ne 2 -or $settings.AdvanceMode -ne 1 -or $settings.LoopUntilStopped -ne -1 -or
        $deck.Slides.Item(2).TimeLine.MainSequence.Item(1).Timing.TriggerType -ne 1 -or
        $deck.Slides.Item(1).Shapes.Item(2).ActionSettings.Item(1).Action -ne 1) {
        throw 'PowerPoint 重开的放映方式、计时或交互对象不符'
    }
    [pscustomobject]@{ Saved=$saved; ShowType=$settings.ShowType; AdvanceMode=$settings.AdvanceMode; Parts=$changed } | ConvertTo-Json -Compress
} finally {
    $deck.Close()
}
