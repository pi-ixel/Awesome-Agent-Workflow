param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixture,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $root '连接到普通直线.pptx'
if ($NativeFixture) {
    Copy-Item -LiteralPath $NativeFixture -Destination $source
} else {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        $slide = $deck.Slides.Add(1, 12)
        $baseline = $slide.Shapes.AddLine(80, 65, 268, 158)
        $baseline.Name = 'Baseline line'
        $baseline.Rotation = 23
        $shape = $slide.Shapes.AddShape(1, 380, 235, 60, 45)
        $shape.Name = 'Destination box'
        for ($site = 1; $site -le 2; $site++) {
            $branch = $slide.Shapes.AddConnector($site + 1, 300, 170, 385, 258)
            $branch.Name = "Branch $site"
            $branch.ConnectorFormat.BeginConnect($baseline, $site)
            $branch.ConnectorFormat.EndConnect($shape, $site + 1)
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Read-PartHashes([string]$Path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $hashes = @{}
        foreach ($entry in $archive.Entries) {
            $stream = $entry.Open()
            try { $hashes[$entry.FullName] = (Get-FileHash -InputStream $stream).Hash }
            finally { $stream.Dispose() }
        }
        $hashes
    } finally { $archive.Dispose() }
}

$initial = (Get-FileHash -LiteralPath $source).Hash
$previousCli = $env:AAW_SLIDES_EXE
try {
    if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $root $Edge 'plain-line-ports'
    if ($LASTEXITCODE -ne 0) { throw '普通直线连接点浏览器验收失败' }
} finally { $env:AAW_SLIDES_EXE = $previousCli }
if ((Get-FileHash -LiteralPath $source).Hash -ne $initial) { throw '验收原件被改写' }
$saved = ($result | ConvertFrom-Json).saved
$before = Read-PartHashes $source
$after = Read-PartHashes $saved
$changed = @($before.Keys | Where-Object { $before[$_] -ne $after[$_] })
if ($changed.Count -ne 1 -or $changed[0] -ne 'ppt/slides/slide1.xml' -or
    @(Compare-Object ($before.Keys | Sort-Object) ($after.Keys | Sort-Object)).Count -ne 0) {
    throw "调整连接点改写了其他部件：$changed"
}

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $baseline = $shapes.Item('Baseline line')
    if ($baseline.ConnectionSiteCount -ne 2) { throw '普通直线连接点未保留' }
    for ($site = 1; $site -le 2; $site++) {
        $branch = $shapes.Item("Branch $site").ConnectorFormat
        if ($branch.Type -ne $site + 1 -or $branch.BeginConnectionSite -ne $site -or
            $branch.BeginConnectedShape.Id -ne $baseline.Id -or
            $branch.EndConnectedShape.Name -ne 'Destination box' -or $branch.EndConnectionSite -ne $site + 1) {
            throw "PowerPoint 重开的第 $site 条连线绑定或类型不符"
        }
    }
    [pscustomobject]@{Saved=$saved; ConnectionSites=$baseline.ConnectionSiteCount; Parts=$changed} | ConvertTo-Json -Compress
} finally { $deck.Close() }
