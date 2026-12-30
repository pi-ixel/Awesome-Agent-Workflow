param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$LineStyles,[switch]$ThemeReference,[switch]$Gradient,[switch]$TiledGradient,[ValidateSet('circle','rect','shape')][string]$PathKind='circle')
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '表格边线.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $page=$deck.Slides.Add(1,12)
    [void]$page.Shapes.AddTable(6,3,120,60,540,300)
    $deck.SaveAs($sample,24)
} finally { $deck.Close() }

$namespace='http://schemas.openxmlformats.org/drawingml/2006/main'
$Gradient = $Gradient -or $TiledGradient
$LineStyles = $LineStyles -or $ThemeReference -or $Gradient
$zip=[IO.Compression.ZipFile]::Open($sample,'Update')
try {
    function Read-Part([string]$name) {
        $reader=[IO.StreamReader]::new($zip.GetEntry($name).Open())
        try { return [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
    }
    function Write-Part([string]$name,[xml]$xml) {
        $zip.GetEntry($name).Delete()
        $stream=$zip.CreateEntry($name).Open()
        try { $xml.Save($stream) } finally { $stream.Dispose() }
    }
    $slidePart='ppt/slides/slide1.xml'
    $doc=Read-Part $slidePart
    $ns=[Xml.XmlNamespaceManager]::new($doc.NameTable)
    $ns.AddNamespace('a',$namespace)
    $table=$doc.SelectSingleNode('//a:tbl',$ns)
    $table.SelectSingleNode('a:tblPr',$ns).RemoveAll()
    $rows=@($table.SelectNodes('a:tr',$ns) | ForEach-Object {
        ,@($_.SelectNodes('a:tc',$ns))
    })
    foreach($row in $rows) {
        foreach($cell in $row) {
            $props=$cell.SelectSingleNode('a:tcPr',$ns)
            $props.RemoveAll()
            [void]$props.AppendChild($doc.CreateElement('a','noFill',$namespace))
        }
    }
    function Set-Edge($cell,[string]$tag,[int]$points,[string]$color,[int]$opacity=100000) {
        $props=$cell.SelectSingleNode('a:tcPr',$ns)
        $edge=$doc.CreateElement('a',$tag,$namespace)
        $edge.SetAttribute('w',($points*12700).ToString())
        [void]$props.InsertBefore($edge,$props.SelectSingleNode('a:noFill',$ns))
        if (!$color) {
            [void]$edge.AppendChild($doc.CreateElement('a','noFill',$namespace))
        } else {
            $fill=$edge.AppendChild($doc.CreateElement('a','solidFill',$namespace))
            $rgb=$fill.AppendChild($doc.CreateElement('a','srgbClr',$namespace))
            $rgb.SetAttribute('val',$color)
            if ($opacity -ne 100000) {
                $alpha=$rgb.AppendChild($doc.CreateElement('a','alpha',$namespace))
                $alpha.SetAttribute('val',$opacity.ToString())
            }
        }
    }

    $rows[0][0].SetAttribute('rowSpan','2')
    $rows[1][0].SetAttribute('vMerge','1')
    $rows[2][0].SetAttribute('gridSpan','2')
    $rows[2][1].SetAttribute('hMerge','1')
    Set-Edge $rows[0][0] lnR 2 FF0000
    Set-Edge $rows[0][1] lnL 4 0000FF
    Set-Edge $rows[0][1] lnR 2 ''
    Set-Edge $rows[0][2] lnL 4 0000FF
    Set-Edge $rows[1][0] lnR 2 00FF00
    Set-Edge $rows[1][1] lnL 4 0000FF
    Set-Edge $rows[1][2] lnL 4 0000FF
    Set-Edge $rows[2][0] lnR 2 FF0000
    Set-Edge $rows[2][1] lnR 2 00FF00
    Set-Edge $rows[2][2] lnL 4 0000FF
    Set-Edge $rows[3][0] lnB 2 FF0000
    Set-Edge $rows[4][0] lnT 4 0000FF
    Set-Edge $rows[4][0] lnB 2 ''
    Set-Edge $rows[4][1] lnR 2 00FF00 50000
    Set-Edge $rows[4][2] lnL 4 FF0000
    Set-Edge $rows[5][0] lnT 4 0000FF
    if ($LineStyles) {
        Set-Edge $rows[0][0] lnT 4 FF0000
        $dash=$rows[0][0].SelectSingleNode('a:tcPr/a:lnT',$ns)
        $preset=$dash.AppendChild($doc.CreateElement('a','prstDash',$namespace))
        $preset.SetAttribute('val','dash')
        Set-Edge $rows[0][1] lnT 9 0000FF
        $rows[0][1].SelectSingleNode('a:tcPr/a:lnT',$ns).SetAttribute('cmpd','dbl')
        Set-Edge $rows[0][2] lnT 4 884400
        $custom=$rows[0][2].SelectSingleNode('a:tcPr/a:lnT',$ns).AppendChild($doc.CreateElement('a','custDash',$namespace))
        foreach ($length in 300000,100000) {
            $stop=$custom.AppendChild($doc.CreateElement('a','ds',$namespace))
            $stop.SetAttribute('d',$length.ToString())
            $stop.SetAttribute('sp','200000')
        }
        Set-Edge $rows[3][1] lnTlToBr 4 00AA00
        Set-Edge $rows[3][2] lnBlToTr 4 9900DD
        Set-Edge $rows[2][0] lnTlToBr 4 BB6600
        if (!$Gradient) {
            $widths = 15,15,18
            $types = 'thinThick','thickThin','tri'
            for ($col=0; $col -lt 3; $col++) {
                Set-Edge $rows[5][$col] lnB $widths[$col] 005599
                $rows[5][$col].SelectSingleNode('a:tcPr/a:lnB',$ns).SetAttribute('cmpd',$types[$col])
            }
            $caps = 'rnd','sq'
            $capRows = 1,4
            for ($i=0; $i -lt 2; $i++) {
                $cell = $rows[$capRows[$i]][2]
                Set-Edge $cell lnR 6 AB3100
                $edge = $cell.SelectSingleNode('a:tcPr/a:lnR',$ns)
                $edge.SetAttribute('cap',$caps[$i])
                $customCap=$edge.AppendChild($doc.CreateElement('a','custDash',$namespace))
                $segment=$customCap.AppendChild($doc.CreateElement('a','ds',$namespace))
                $segment.SetAttribute('d','300000')
                $segment.SetAttribute('sp','300000')
            }
        }
    }
    if ($ThemeReference) {
        Set-Edge $rows[1][1] lnR 1 000000
        $sourceLine=$rows[0][2].SelectSingleNode('a:tcPr/a:lnT',$ns)
        $themePart='ppt/theme/theme1.xml'
        $theme=Read-Part $themePart
        $list=$theme.SelectSingleNode('//a:lnStyleLst',$ns)
        $line=$theme.CreateElement('a','ln',$namespace)
        $line.SetAttribute('w',$sourceLine.GetAttribute('w'))
        $line.InnerXml='<a:solidFill xmlns:a="'+$namespace+'"><a:schemeClr val="phClr"/></a:solidFill>'
        [void]$line.AppendChild($theme.ImportNode($custom,$true))
        [void]$list.ReplaceChild($line,$list.FirstChild)
        Write-Part $themePart $theme
        $stylesPart='ppt/tableStyles.xml'
        $styles=Read-Part $stylesPart
        $styleId='{39264C20-448E-4934-9D4F-7ECDDBA0B062}'
        $style=$styles.DocumentElement.AppendChild($styles.CreateElement('a','tblStyle',$namespace))
        $style.SetAttribute('styleId',$styleId)
        $style.SetAttribute('styleName','Reference test')
        $style.InnerXml='<a:wholeTbl xmlns:a="'+$namespace+'"><a:tcStyle/></a:wholeTbl><a:firstRow xmlns:a="'+$namespace+'"><a:tcStyle><a:tcBdr><a:top><a:lnRef idx="1"><a:srgbClr val="884400"/></a:lnRef></a:top></a:tcBdr></a:tcStyle></a:firstRow>'
        Write-Part $stylesPart $styles
        $props=$table.SelectSingleNode('a:tblPr',$ns)
        $props.SetAttribute('firstRow','1')
        $props.AppendChild($doc.CreateElement('a','tableStyleId',$namespace)).InnerText=$styleId
        [void]$sourceLine.ParentNode.RemoveChild($sourceLine)
    }
    if ($Gradient) {
        $linear='<a:gsLst><a:gs pos="0"><a:srgbClr val="CF2820"/></a:gs><a:gs pos="100000"><a:srgbClr val="204CD7"/></a:gs></a:gsLst><a:lin ang="0" scaled="0"/>'
        if ($TiledGradient) { $linear+='<a:tileRect l="15000" r="10000"/>' }
        foreach ($col in 0,1) {
            Set-Edge $rows[5][$col] lnB 6 CF2820
            $rows[5][$col].SelectSingleNode('a:tcPr/a:lnB',$ns).InnerXml='<a:gradFill xmlns:a="'+$namespace+'">'+$linear+'</a:gradFill>'
        }
        Set-Edge $rows[5][2] lnB 6 CF2820
        $path=$linear.Replace('<a:lin ang="0" scaled="0"/>',"<a:path path='$PathKind'><a:fillToRect l='50000' t='50000' r='50000' b='50000'/></a:path>")
        $rows[5][2].SelectSingleNode('a:tcPr/a:lnB',$ns).InnerXml='<a:gradFill xmlns:a="'+$namespace+'">'+$path+'</a:gradFill>'
    }
    Write-Part $slidePart $doc
} finally { $zip.Dispose() }

$lines=@(
    @(300,85,'#FF0000',2,1),
    @(480,85,$null,0,1),
    @(300,135,'#0000FF',4,1),
    @(480,135,'#000000',1,1),
    @(300,185,$null,0,1),
    @(480,185,'#FF0000',2,1),
    @(240,260,'#FF0000',2,1),
    @(240,310,$null,0,1),
    @(480,285,'#00FF00',2,0.5)
)
$expectations=@(foreach($line in $lines) {
    @{
        point=@(($line[0]*4/3),($line[1]*4/3))
        color=$line[2]
        width=$line[3]*4/3
        opacity=$line[4]
    }
})
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$file=$sample
$dest=Split-Path $file
$digest=(Get-FileHash -LiteralPath $file).Hash
$deck=$app.Presentations.Open($file,-1,0,0)
try { $deck.Slides.Item(1).Export((Join-Path $dest 'reference-1.png'),'PNG',1920,1080) } finally { $deck.Close() }
ConvertTo-Json -InputObject $expectations -Depth 3 | Set-Content (Join-Path $dest 'segments.json') -Encoding utf8NoBOM
if ($LineStyles) { Set-Content (Join-Path $dest 'line-styles') -Value '' }
if ($ThemeReference) { Set-Content (Join-Path $dest 'theme-reference') -Value '' }
if ($Gradient) {
    $case = if ($TiledGradient) { 'tiled' } else { 'plain' }
    Set-Content (Join-Path $dest 'gradient-border') -Value $case
    Set-Content (Join-Path $dest 'gradient-path-kind') -Value $PathKind
}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dest $edge 'table-borders'
if ($LASTEXITCODE) { throw "共享边线原生渲染对照失败 $file" }
if ((Get-FileHash -LiteralPath $file).Hash -ne $digest) { throw '表格样本原件发生变化' }
if ($LineStyles) {
    $saved=Join-Path ($result|ConvertFrom-Json).work (Split-Path $file -Leaf)
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try {
        $table=$deck.Slides.Item(1).Shapes.Item(1).Table
        if ($table.Cell(6,3).Shape.TextFrame.TextRange.Text -ne 'Updated' -or
            $table.Cell(1,1).Borders.Item(1).DashStyle -ne 4 -or
            $table.Cell(1,2).Borders.Item(1).Style -ne 2 -or
            $table.Cell(4,2).Borders.Item(5).Visible -ne -1 -or
            $table.Cell(4,3).Borders.Item(6).Visible -ne -1) {
            throw 'PowerPoint 重开后的表格边线或相邻格文字不符'
        }
        if ($ThemeReference) {
            $line=$table.Cell(1,3).Borders.Item(1)
            if ($line.ForeColor.RGB -ne 0x004488 -or [Math]::Abs($line.Weight - 4) -gt 0.01) {
                throw 'PowerPoint 未读回引用边线的颜色与线宽'
            }
        }
    } finally { $deck.Close() }
    if (!$Gradient) {
        $zip=[IO.Compression.ZipFile]::OpenRead($saved)
        try {
            $reopened=Read-Part $slidePart
            $query='//a:tcPr/*[@cap or @cmpd]'
            $savedEdges=$reopened.SelectNodes($query,$ns)
            $originalEdges=$doc.SelectNodes($query,$ns)
            if ($savedEdges.Count -ne 6 -or $savedEdges.Count -ne $originalEdges.Count) {
                throw '保存单元格文字后丢失了复合线型或虚线端帽'
            }
            for ($i=0; $i -lt $savedEdges.Count; $i++) {
                if ($savedEdges[$i].OuterXml -ne $originalEdges[$i].OuterXml) {
                    throw '保存单元格文字后复合线型或虚线端帽发生变化'
                }
            }
        } finally { $zip.Dispose() }
    }
    if ($Gradient) {
        $zip=[IO.Compression.ZipFile]::OpenRead($saved)
        try {
            $reopened=Read-Part $slidePart
            $borders=$reopened.SelectNodes('//a:tcPr/a:lnB/a:gradFill',$ns)
            $expected=$doc.SelectNodes('//a:tcPr/a:lnB/a:gradFill',$ns)
            if ($borders.Count -ne 3 -or $borders.Count -ne $expected.Count) {
                throw '保存后未完整保留相邻渐变边线'
            }
            for ($i=0; $i -lt $borders.Count; $i++) {
                if ($borders[$i].OuterXml -ne $expected[$i].OuterXml) { throw '保存后渐变色标或类型发生变化' }
            }
        } finally { $zip.Dispose() }
    }
}
$result
