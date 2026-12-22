param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Portable,
    [Parameter(Mandatory)][string]$Frontend,
    [string]$SevenZip = '7z',
    [string]$OpsSidecar,
    [switch]$FullOffline,
    [string]$SlidesBinary
)

$ErrorActionPreference = 'Stop'
$setup = Get-Item -LiteralPath $Installer
# 内置 agent-browser.exe（压缩后约 7.2 MiB）使 NSIS 安装包增至约 26.8 MiB，上限由 20 MiB 调整为 30 MiB。
if ($FullOffline -and $setup.Length -gt 512MB) { throw "Full offline installer exceeds the updater limit." }
if (!$FullOffline -and $setup.Length -gt 30MB) {
    throw "Installer is $($setup.Length) bytes. Limit: 31457280 bytes."
}

function Assert-CleanPaths([string]$Source, [string[]]$Paths) {
    $legacy = '(^|[/\\])(?:office(?:[-_.]|[/\\]|$)|pptist(?:[-_.]|[/\\]|$)|@(?:univerjs(?:-pro)?|fortune-sheet|docx-editor\.dev)(?:[/\\]|$)|(?:pdfjs-dist|pdf-lib|exceljs)(?:[/\\]|$)|node\.exe$)'
    foreach ($path in $Paths) {
        if ($path -match $legacy) { throw "Unexpected Office resource in ${Source}: $path" }
    }
}

function Get-ArchiveEntrySHA256([string]$Archive, [string]$Entry) {
    $info = [System.Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $SevenZip
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    foreach ($argument in @('x', '-so', '-bsp0', '--', $Archive, $Entry)) {
        $info.ArgumentList.Add($argument)
    }
    $process = [System.Diagnostics.Process]::Start($info)
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try {
        $hash = $algorithm.ComputeHash($process.StandardOutput.BaseStream)
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "Cannot extract $Entry from $Archive" }
        return [Convert]::ToHexString($hash)
    } finally {
        $algorithm.Dispose()
        $process.Dispose()
    }
}

$builtSidecarHash = if ($OpsSidecar) {
    (Get-FileHash -LiteralPath $OpsSidecar -Algorithm SHA256).Hash
}
$builtSlidesHash = if ($SlidesBinary) {
    (Get-FileHash -LiteralPath $SlidesBinary -Algorithm SHA256).Hash
}
foreach ($archive in @($setup, (Get-Item -LiteralPath $Portable))) {
    $listing = & $SevenZip l -ba -slt -- $archive.FullName
    if ($LASTEXITCODE -ne 0) { throw "Cannot inspect $($archive.Name)" }
    $entries = @($listing | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7) })
    if (-not ($entries -match '(^|[/\\])desktop\.exe$')) { throw "Missing desktop.exe in $($archive.Name)" }
    foreach ($workflowEntry in @('workflow_service\.exe', 'question-tracker\.exe', 'workflows[/\\][^/\\]+[/\\]workflow\.yaml')) {
        if (-not ($entries -match "(^|[/\\])workflow-engine[/\\]$workflowEntry$")) {
            throw "Missing workflow-engine resource ($workflowEntry) in $($archive.Name)"
        }
    }
    $editors = @($entries -match '(^|[/\\])aaw-slides\.exe$')
    if ($editors.Count -ne 1 -or $editors[0] -notmatch '(^|[/\\])presentation[/\\]aaw-slides\.exe$') {
        throw "Expected exactly one presentation/aaw-slides.exe in $($archive.Name)"
    }
    if ($builtSlidesHash -and
        (Get-ArchiveEntrySHA256 $archive.FullName $editors[0]) -cne $builtSlidesHash) {
        throw "PPTX editor in $($archive.Name) does not match the staged build"
    }
    if ($builtSidecarHash) {
        $sidecars = @($entries -match '(^|[/\\])ops-sidecar\.exe$')
        if ($sidecars.Count -ne 1 -or $sidecars[0] -notmatch '(^|[/\\])ops-sidecar[/\\]ops-sidecar\.exe$') {
            throw "Expected exactly one ops-sidecar/ops-sidecar.exe in $($archive.Name)"
        }
        if ((Get-ArchiveEntrySHA256 $archive.FullName $sidecars[0]) -cne $builtSidecarHash) {
            throw "Ops sidecar in $($archive.Name) does not match the staged build"
        }
    }
    $voiceFiles = @($entries | ForEach-Object { $_.Replace("\","/") } | Where-Object { $_ -match "^voice-input/" })
    if ($FullOffline) {
        foreach ($file in "aaw-voice.exe","onnxruntime.dll","sherpa-onnx-c-api.dll","senseready/model.int8.onnx","senseready/tokens.txt"){
            if ($voiceFiles -notcontains "voice-input/$file") { throw "Missing voice-input/$file" }
        }
    } elseif ($voiceFiles.Count) { throw "Unexpected voice resources in standard package" }
    Assert-CleanPaths $archive.Name $entries
    Write-Output "$($archive.Name): $($archive.Length) bytes"
}

# Vite assets are embedded into desktop.exe before NSIS or ZIP packaging.
$assets = Get-Item -LiteralPath (Join-Path $Frontend 'index.html')
$root = $assets.Directory.FullName
$paths = Get-ChildItem -LiteralPath $root -Recurse | ForEach-Object { $_.FullName.Substring($root.Length + 1) }
Assert-CleanPaths $root $paths
