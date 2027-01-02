param(
    [Parameter(Mandatory)]
    [string[]]$Pptx,
    [Parameter(Mandatory)]
    [string]$SchemaDirectory,
    [switch]$IncludeTemplates
)

$ErrorActionPreference = 'Stop'
$schemaPath = (Resolve-Path -LiteralPath (Join-Path $SchemaDirectory 'pml.xsd')).ProviderPath
$schemas = [System.Xml.Schema.XmlSchemaSet]::new()
$schemas.XmlResolver = [System.Xml.XmlUrlResolver]::new()
[void]$schemas.Add('http://schemas.openxmlformats.org/presentationml/2006/main', $schemaPath)
$schemas.Compile()

foreach ($file in $Pptx) {
    $path = (Resolve-Path -LiteralPath $file).ProviderPath
    $package = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $parts = @($package.Entries | Where-Object FullName -Match '^ppt/slides/slide[^/]*\.xml$')
        if (!$parts.Count) { throw "缺少幻灯片部件：$path" }
        if ($IncludeTemplates) {
            $parts += @($package.Entries | Where-Object FullName -Match '^ppt/(?:slideMasters/slideMaster|slideLayouts/slideLayout)[^/]*\.xml$')
        }
        foreach ($part in $parts) {
            $settings = [Xml.XmlReaderSettings]::new()
            $settings.Schemas = $schemas
            $settings.ValidationType = [Xml.ValidationType]::Schema
            $settings.ValidationFlags = [Xml.Schema.XmlSchemaValidationFlags]::AllowXmlAttributes
            $issues = [Collections.Generic.List[string]]::new()
            $settings.add_ValidationEventHandler([Xml.Schema.ValidationEventHandler]{
                param($sender, $event)
                $issues.Add($event.Message)
            })
            $stream = $part.Open()
            try {
                $reader = [Xml.XmlReader]::Create($stream, $settings)
                try { while ($reader.Read()) {} }
                finally { $reader.Dispose() }
            } finally { $stream.Dispose() }
            if ($issues.Count) {
                throw "$path · $($part.FullName)：$($issues -join '；')"
            }
        }
        "$path · $($parts.Count) 个演示文稿部件通过 XML Schema 校验"
    } finally { $package.Dispose() }
}
