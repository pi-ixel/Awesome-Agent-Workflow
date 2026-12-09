param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixtures,
    [switch]$Edit,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Read-TemplateChartPartHashes([string]$Path) {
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

$previousCli = $env:AAW_SLIDES_EXE
if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
try {
    foreach ($owner in @('Master', 'Layout')) {
        $dir = (New-Item -ItemType Directory -Path (Join-Path $root $owner)).FullName
        $source = Join-Path $dir '模板普通图表.pptx'
        $app = New-Object -ComObject PowerPoint.Application
        $deck = if ($NativeFixtures) {
            $app.Presentations.Open((Join-Path $NativeFixtures "$owner.pptx"), -1, 0, 0)
        } else {
            $app.Presentations.Add(0)
        }
        try {
            if ($NativeFixtures) {
                $page = $deck.Slides.Item(1)
            } else {
                $deck.PageSetup.SlideWidth = 720
                $deck.PageSetup.SlideHeight = 405
                $page = $deck.Slides.Add(1, 12)
                $template = if ($owner -eq 'Master') { $deck.SlideMaster } else { $page.CustomLayout }
                $chart = $template.Shapes.AddChart2(-1, 51, 25, 35, 300, 230, $true)
                $chart.Name = 'Native template chart'
                $chart.Chart.HasTitle = $true
                $chart.Chart.ChartTitle.Text = 'Native template chart'
            }
            $page.DisplayMasterShapes = -1
            $page.CustomLayout.DisplayMasterShapes = -1
            $withoutTemplate = $deck.Slides.AddSlide(2, $page.CustomLayout)
            $withoutTemplate.DisplayMasterShapes = 0
            $deck.SaveAs($source, 24)
            $page.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1280, 720)
            $withoutTemplate.Export((Join-Path $dir 'reference-2.png'), 'PNG', 1280, 720)
        } finally {
            $deck.Close()
        }

        $original = (Get-FileHash -LiteralPath $source).Hash
        $mode = if ($Edit) { 'template-chart-edit' } else { 'template-charts' }
        $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $Edge $mode
        if ($LASTEXITCODE -ne 0) { throw '模板图表浏览器验收失败' }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $original) { throw '验收原件被写入' }
        $verified = $result | ConvertFrom-Json
        $before = Read-TemplateChartPartHashes $source
        $after = Read-TemplateChartPartHashes $verified.saved
        $removed = @($before.Keys | Where-Object { !$after.ContainsKey($_) })
        $added = @($after.Keys | Where-Object { !$before.ContainsKey($_) })
        $changed = @($before.Keys | Where-Object { $after.ContainsKey($_) -and $after[$_] -ne $before[$_] })
        if ($Edit) {
            if ($added.Count -or $removed.Count -or $changed.Count -ne 2 -or
                @($changed | Where-Object { $_ -match '^ppt/charts/chart[^/]*\.xml$' }).Count -ne 1 -or
                @($changed | Where-Object { $_ -match '^ppt/embeddings/[^/]*\.xlsx$' }).Count -ne 1) {
                throw "模板图表编辑保存修改了意外部件。修改 $changed，移除 $removed，新增 $added"
            }
            $app = New-Object -ComObject PowerPoint.Application
            $reopened = $app.Presentations.Open($verified.saved, -1, 0, 0)
            try {
                $page = $reopened.Slides.Item(1)
                $template = if ($owner -eq 'Master') { $reopened.SlideMaster } else { $page.CustomLayout }
                $shape = @($template.Shapes | Where-Object { $_.HasChart -eq -1 })[0]
                $series = $shape.Chart.SeriesCollection(1)
                if ($shape.Chart.ChartType -ne 51 -or $shape.Chart.ChartTitle.Text -ne '季度渠道' -or
                    $series.Name -ne 'Pipeline' -or @($series.Values)[0] -ne 7.25 -or
                    @($series.XValues)[1] -ne '优先渠道' -or
                    @($page.Shapes | Where-Object { $_.HasChart -eq -1 }).Count -ne 0) {
                    throw 'PowerPoint 重开后的模板图表数据、样式或继承关系不符'
                }
                $image = Join-Path $dir 'PowerPoint重开.png'
                $page.Export($image, 'PNG', 1280, 720)
                [pscustomobject]@{
                    Source = $source
                    Saved = $verified.saved
                    ChartType = 51
                    Reference = $image
                    Changed = $changed
                } | ConvertTo-Json -Compress
            } finally {
                $reopened.Close()
            }
            continue
        }
        $expectedChanged = @('[Content_Types].xml', $verified.sourcePart, $verified.targetPart)
        $expectedChanged += @($verified.sourcePart, $verified.targetPart) | ForEach-Object {
            $_ -replace '/([^/]+)$', '/_rels/$1.rels'
        }
        if (@(Compare-Object ($expectedChanged | Sort-Object) ($changed | Sort-Object)).Count -ne 0 -or
            $removed.Count -ne 5 -or @($removed | Where-Object { $_ -notmatch '^ppt/(charts|embeddings)/' }).Count) {
            throw "模板图表保存修改了意外部件。修改 $changed，移除 $removed"
        }
        $expectedAdded = if ($verified.kind -eq 'funnel') { 5 } else { 3 }
        if ($added.Count -ne $expectedAdded -or
            @($added | Where-Object { $_ -notmatch '^ppt/(charts|embeddings)/' }).Count -or
            @($added | Where-Object { $_ -match '^ppt/embeddings/.*\.xlsx$' }).Count -ne 1) {
            throw "模板图表的包关系或工作簿不符。新增 $added"
        }

        $app = New-Object -ComObject PowerPoint.Application
        $reopened = $app.Presentations.Open($verified.saved, -1, 0, 0)
        try {
            $page = $reopened.Slides.Item(1)
            $master = $reopened.SlideMaster
            $layout = $page.CustomLayout
            $target = if ($owner -eq 'Master') { $layout } else { $master }
            $origin = if ($owner -eq 'Master') { $master } else { $layout }
            $targetCharts = @($target.Shapes | Where-Object { $_.HasChart -eq -1 })
            $originCharts = @($origin.Shapes | Where-Object { $_.HasChart -eq -1 })
            $expectedType = if ($verified.kind -eq 'funnel') { 123 } else { 57 }
            if ($targetCharts.Count -ne 1 -or $originCharts.Count -ne 0 -or
                @($page.Shapes | Where-Object { $_.HasChart -eq -1 }).Count -ne 0 -or
                $reopened.Slides.Item(2).DisplayMasterShapes -ne 0 -or
                $targetCharts[0].Chart.ChartType -ne $expectedType -or
                [Math]::Abs($targetCharts[0].Left - 335) -gt 0.01 -or
                [Math]::Abs($targetCharts[0].Width - 355) -gt 0.01 -or
                $targetCharts[0].Chart.SeriesCollection(1).Points().Count -lt 2) {
                throw 'PowerPoint 重开后的图表类型、位置、数值或继承关系不符'
            }
            $image = Join-Path $dir 'PowerPoint重开.png'
            $page.Export($image, 'PNG', 1280, 720)
            [pscustomobject]@{
                Source = $source
                Saved = $verified.saved
                ChartType = $expectedType
                Reference = $image
                Changed = $changed
                Removed = $removed
                Added = $added
            } | ConvertTo-Json -Compress
        } finally {
            $reopened.Close()
        }
    }
} finally {
    $env:AAW_SLIDES_EXE = $previousCli
}
