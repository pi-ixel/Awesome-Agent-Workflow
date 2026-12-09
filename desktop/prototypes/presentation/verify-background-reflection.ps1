param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'verify-chart-reference-helpers.ps1')
$folder = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $folder 'background-reflection.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
Add-Type -AssemblyName System.Drawing

function New-Reflection([hashtable]$Overrides = @{}) {
    $attributes = [ordered]@{
        blurRad = 0; dist = 0; dir = 0; stA = 100000; endA = 0
        stPos = 0; endPos = 100000; fadeDir = 5400000
        sx = 100000; sy = -100000; algn = 'ctr'; rotWithShape = 0
    }
    foreach ($key in $Overrides.Keys) { $attributes[$key] = $Overrides[$key] }
    $xml = foreach ($entry in $attributes.GetEnumerator()) {
        '{0}="{1}"' -f $entry.Key, $entry.Value
    }
    '<a:reflection ' + ($xml -join ' ') + '/>'
}

$outer = '<a:outerShdw blurRad="0" dist="381000" dir="0"><a:srgbClr val="FF5510"><a:alpha val="60000"/></a:srgbClr></a:outerShdw>'
$constant = New-Reflection @{ stA = 80000; endA = 80000 }
$effects = @(
    ''
    (New-Reflection)
    (New-Reflection @{ sy = 100000 })
    (New-Reflection @{ fadeDir = 16200000 })
    (New-Reflection @{ fadeDir = 0 })
    (New-Reflection @{ fadeDir = 2700000 })
    (New-Reflection @{ stA = 80000; endA = 20000; stPos = 20000; endPos = 60000 })
    (New-Reflection @{ dist = 1143000; dir = 5400000 })
    (New-Reflection @{ sx = 75000; sy = -50000; dist = 762000 })
    ($outer + $constant)
    ($constant + '<a:softEdge rad="304800"/>')
    ('<a:blur rad="304800" grow="0"/>' + $constant)
    (New-Reflection @{ blurRad = 304800; dist = 1143000; dir = 5400000 })
)

Invoke-ChartReferencePowerPoint {
    param($app)
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        foreach ($index in 1..$effects.Count) {
            $slide = $deck.Slides.Add($index, 12)
            $slide.FollowMasterBackground = 0
            $slide.Background.Fill.Solid()
            $slide.Background.Fill.ForeColor.RGB = 0x9A6618
            $shape = $slide.Shapes.AddShape(1, 180, 210, 100, 65)
            $shape.Fill.ForeColor.RGB = 0x4478C9
            $shape.Line.Visible = 0
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
}

$package = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
try {
    foreach ($index in 1..$effects.Count) {
        $part = "ppt/slides/slide$index.xml"
        $entry = $package.GetEntry($part)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $original = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $fill = '<a:solidFill><a:srgbClr val="18669A"><a:alpha val="50000"/></a:srgbClr></a:solidFill>'
        $background = '<p:bg><p:bgPr>' + $fill + '<a:effectLst>' + $effects[$index - 1] + '</a:effectLst></p:bgPr></p:bg>'
        $pattern = [regex]::new('<p:bg(?:\s[^>]*)?>.*?</p:bg>', [Text.RegularExpressions.RegexOptions]::Singleline)
        $updated = $pattern.Replace($original, $background, 1)
        if ($updated -eq $original) { throw "Missing original background on slide $index" }
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($package.CreateEntry($part).Open(), [Text.UTF8Encoding]::new($false))
        try { $writer.Write($updated) } finally { $writer.Dispose() }
    }
} finally { $package.Dispose() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$output = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $folder $edge background-reflection
if ($LASTEXITCODE) { throw 'Background reflection editing regression failed' }
$report = $output | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }

$metrics = Invoke-ChartReferencePowerPoint {
    param($app)
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        foreach ($index in 1..$effects.Count) {
            $actual = [Drawing.Bitmap]::new($report.pictures[$index - 1])
            try {
                $ref = Join-Path $folder "powerpoint-$index.png"
                $deck.Slides.Item($index).Export($ref, 'PNG', $actual.Width, $actual.Height)
                $expected = [Drawing.Bitmap]::new($ref)
                try {
                    $errors = foreach ($x in @(0.03, 0.12, 0.23, 0.41, 0.54, 0.73, 0.86, 0.98)) {
                        foreach ($y in @(0.03, 0.12, 0.23, 0.41, 0.54, 0.73, 0.86, 0.98)) {
                            $px = [Math]::Floor($x * $actual.Width)
                            $py = [Math]::Floor($y * $actual.Height)
                            $a = $actual.GetPixel($px, $py)
                            $b = $expected.GetPixel($px, $py)
                            [Math]::Max([Math]::Abs($a.R - $b.R), [Math]::Max([Math]::Abs($a.G - $b.G), [Math]::Abs($a.B - $b.B)))
                        }
                    }
                    $stats = $errors | Measure-Object -Average -Maximum
                    [pscustomobject]@{ Slide = $index; Maximum = $stats.Maximum; Average = [Math]::Round($stats.Average, 2) }
                } finally { $expected.Dispose() }
            } finally { $actual.Dispose() }
        }
    } finally { $deck.Close() }
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $saved.Slides.Item(2).Export((Join-Path $folder 'powerpoint-saved.png'), 'PNG', 1280, 720)
    } finally { $saved.Close() }
}
if ($metrics | Where-Object { $_.Average -gt 6 -or $_.Maximum -gt 24 }) {
    throw ('Native reflection comparison failed ' + ($metrics | ConvertTo-Json -Compress))
}
[pscustomobject]@{ Saved = $report.saved; Comparisons = @($metrics) } | ConvertTo-Json -Depth 4 -Compress
