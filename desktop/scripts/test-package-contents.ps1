param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Portable,
    [Parameter(Mandatory)][string]$Frontend,
    [string]$SevenZip = '7z'
)

$ErrorActionPreference = 'Stop'
$setup = Get-Item -LiteralPath $Installer
if ($setup.Length -gt 20MB) {
    throw "Installer is $($setup.Length) bytes. Limit: 20971520 bytes."
}

function Assert-CleanPaths([string]$Source, [string[]]$Paths) {
    $legacy = '(^|[/\\])(?:office(?:[-_.]|[/\\]|$)|pptist(?:[-_.]|[/\\]|$)|@(?:univerjs(?:-pro)?|fortune-sheet|docx-editor\.dev)(?:[/\\]|$)|(?:pdfjs-dist|pdf-lib|exceljs)(?:[/\\]|$)|node\.exe$)'
    foreach ($path in $Paths) {
        if ($path -match $legacy) { throw "Unexpected Office resource in ${Source}: $path" }
    }
}

foreach ($archive in @($setup, (Get-Item -LiteralPath $Portable))) {
    $listing = & $SevenZip l -ba -slt -- $archive.FullName
    if ($LASTEXITCODE -ne 0) { throw "Cannot inspect $($archive.Name)" }
    $entries = @($listing | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7) })
    if (-not ($entries -match '(^|[/\\])desktop\.exe$')) { throw "Missing desktop.exe in $($archive.Name)" }
    Assert-CleanPaths $archive.Name $entries
    Write-Output "$($archive.Name): $($archive.Length) bytes"
}

# Vite assets are embedded into desktop.exe before NSIS or ZIP packaging.
$assets = Get-Item -LiteralPath (Join-Path $Frontend 'index.html')
$root = $assets.Directory.FullName
$paths = Get-ChildItem -LiteralPath $root -Recurse | ForEach-Object { $_.FullName.Substring($root.Length + 1) }
Assert-CleanPaths $root $paths
