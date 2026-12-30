function Invoke-ChartReferencePowerPoint([scriptblock]$Action) {
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        try {
            & $Action (New-Object -ComObject PowerPoint.Application)
            return
        } catch {
            if ($attempt -or $_.ToString() -notmatch '0x800706BA') { throw }
            Start-Sleep -Milliseconds 350
        }
    }
}

function Update-XmlPart($Archive, [string]$Name, [scriptblock]$Edit) {
    $entry = $Archive.GetEntry($Name)
    if (!$entry) { throw "缺少图表样本部件 $Name" }
    $document = [xml]::new()
    $document.PreserveWhitespace = $true
    $stream = $entry.Open()
    try { $document.Load($stream) } finally { $stream.Dispose() }
    & $Edit $document
    $entry.Delete()
    $stream = $Archive.CreateEntry($Name).Open()
    try { $document.Save($stream) } finally { $stream.Dispose() }
}

function Get-NativeChartExPart($Archive) {
    $parts = @($Archive.Entries | Where-Object FullName -Match '^ppt/charts/chartEx\d+\.xml$')
    if ($parts.Count -ne 1) { throw '图表样本应包含一个原生 ChartEx 部件' }
    $parts[0].FullName
}

function Set-ChartExReferenceData([string]$File, $Case, [string]$WorkbookName) {
    # Link a worksheet matching the ChartEx cache while keeping Office's native styling and slide fallback.
    $lastRow = $Case.values.Count + 1
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $chartPart = Get-NativeChartExPart $archive
        Update-XmlPart $archive $chartPart {
            param($document)
            $cx = $document.DocumentElement.NamespaceURI
            $rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
            $ns = [Xml.XmlNamespaceManager]::new($document.NameTable)
            $ns.AddNamespace('cx', $cx)
            $data = $document.SelectSingleNode('//cx:chartData', $ns)
            $external = $document.CreateElement('cx', 'externalData', $cx)
            [void]$external.SetAttribute('id', $rel, 'rIdWorkbook')
            [void]$data.PrependChild($external)
            foreach ($dimension in @(@('strDim', 'A'), @('numDim', 'B'))) {
                $node = $data.SelectSingleNode("cx:data/cx:$($dimension[0])", $ns)
                $formula = $document.CreateElement('cx', 'f', $cx)
                $formula.InnerText = 'Sheet1!${0}$2:${0}${1}' -f $dimension[1], $lastRow
                [void]$node.PrependChild($formula)
            }
            $series = $document.SelectSingleNode('//cx:series', $ns)
            $title = $document.CreateElement('cx', 'tx', $cx)
            $title.InnerXml = '<cx:txData xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><cx:f>Sheet1!$B$1</cx:f><cx:v>Volume</cx:v></cx:txData>'
            [void]$series.PrependChild($title)
            $categories = @($document.SelectNodes('//cx:strDim[@type="cat"]/cx:lvl/cx:pt', $ns))
            $values = @($document.SelectNodes('//cx:numDim[@type="val"]/cx:lvl/cx:pt', $ns))
            for ($index = 0; $index -lt $Case.values.Count; $index++) {
                $categories[$index].InnerText = $Case.categories[$index]
                if ($null -eq $Case.values[$index]) { [void]$values[$index].ParentNode.RemoveChild($values[$index]) }
                else { $values[$index].InnerText = [string]$Case.values[$index] }
            }
        }
        $rows = @(for ($index = 0; $index -lt $Case.values.Count; $index++) {
            ,@($Case.categories[$index], $Case.values[$index])
        })
        Add-ChartReferenceWorkbook $archive $chartPart $WorkbookName @('Stage', 'Volume') $rows
    } finally { $archive.Dispose() }
}

function Add-ChartReferenceWorkbook($Archive, [string]$ChartPart, [string]$WorkbookName, $Headers, $DataRows) {
    Update-XmlPart $Archive ('ppt/charts/_rels/' + [IO.Path]::GetFileName($ChartPart) + '.rels') {
        param($document)
        $entry = $document.CreateElement('Relationship', $document.DocumentElement.NamespaceURI)
        $entry.SetAttribute('Id', 'rIdWorkbook')
        $entry.SetAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package')
        $entry.SetAttribute('Target', "../embeddings/$WorkbookName.xlsx")
        [void]$document.DocumentElement.AppendChild($entry)
    }
    Update-XmlPart $Archive '[Content_Types].xml' {
        param($document)
        $entry = $document.CreateElement('Override', $document.DocumentElement.NamespaceURI)
        $entry.SetAttribute('PartName', "/ppt/embeddings/$WorkbookName.xlsx")
        $entry.SetAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        [void]$document.DocumentElement.AppendChild($entry)
    }
    $stream = $Archive.CreateEntry("ppt/embeddings/$WorkbookName.xlsx").Open()
    try { Write-ChartReferenceWorkbook $stream $Headers $DataRows } finally { $stream.Dispose() }
}

function Write-ChartReferenceWorkbook($Stream, $Headers, $DataRows) {
    $s = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    $r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    $rels = 'http://schemas.openxmlformats.org/package/2006/relationships'
    $rows = $(for ($index = 0; $index -le $DataRows.Count; $index++) {
        $row = $index + 1
        $values = if ($index -eq 0) { ,$Headers } else { ,$DataRows[$index - 1] }
        $cells = $(for ($column = 0; $column -lt $values.Count; $column++) {
            $value = $values[$column]
            if ($null -eq $value) { continue }
            $position = [string][char](65 + $column) + $row
            if ($value -is [string]) {
                '<c r="{0}" t="inlineStr"><is><t>{1}</t></is></c>' -f $position, [Security.SecurityElement]::Escape($value)
            } else {
                '<c r="{0}"><v>{1}</v></c>' -f $position, ([string]$value)
            }
        }) -join ''
        '<row r="{0}">{1}</row>' -f $row, $cells
    }) -join ''
    $parts = [ordered]@{
        '[Content_Types].xml' = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'
        '_rels/.rels' = '<Relationships xmlns="{0}"><Relationship Id="rId1" Type="{1}/officeDocument" Target="xl/workbook.xml"/></Relationships>' -f $rels, $r
        'xl/_rels/workbook.xml.rels' = '<Relationships xmlns="{0}"><Relationship Id="rId1" Type="{1}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>' -f $rels, $r
        'xl/workbook.xml' = '<workbook xmlns="{0}" xmlns:r="{1}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>' -f $s, $r
        'xl/worksheets/sheet1.xml' = '<worksheet xmlns="{0}"><sheetData>{1}</sheetData></worksheet>' -f $s, $rows
    }
    $book = [IO.Compression.ZipArchive]::new($Stream, [IO.Compression.ZipArchiveMode]::Create, $true)
    try {
        foreach ($name in $parts.Keys) {
            $entry = $book.CreateEntry($name)
            $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
            $writer = [IO.StreamWriter]::new($entry.Open(), [Text.UTF8Encoding]::new($false))
            try { $writer.Write($parts[$name]) } finally { $writer.Dispose() }
        }
    } finally { $book.Dispose() }
}

