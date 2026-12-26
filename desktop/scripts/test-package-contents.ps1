param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$Frontend,
    [string]$SevenZip = '7z',
    [string]$OpsSidecar,
    [string]$SlidesBinary,
    [string]$ComponentCache,
    [switch]$Delta
)

$ErrorActionPreference = 'Stop'
$setup = Get-Item -LiteralPath $Installer
if ($setup.Length -gt 512MB) { throw "Installer exceeds the updater limit." }

# Full offline installer budget: 192 MB in decimal bytes.
if (!$Delta -and $setup.Length -gt 192000000) {
    throw "Full installer exceeds 192 MB size budget: $($setup.Length) > 192000000 bytes."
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
& {
    $archive = $setup
    $listing = & $SevenZip l -ba -slt -- $archive.FullName
    if ($LASTEXITCODE -ne 0) { throw "Cannot inspect $($archive.Name)" }
    $entries = @($listing | Where-Object { $_ -like 'Path = *' } | ForEach-Object { $_.Substring(7) })
    if ($ComponentCache) {
        if ($Delta) { throw "Unexpected nested components in delta" }
        $inner = '$PLUGINSDIR\components.exe'
        if (@($entries -eq $inner).Count -ne 1 -or
            (Get-ArchiveEntrySHA256 $archive.FullName $inner) -cne (Get-FileHash $ComponentCache).Hash) {
            throw "Incorrect component archive"
        }
        $paths = @{
            'aaw-slides.exe' = 'presentation/aaw-slides.exe'
            'workflow_service.exe' = 'workflow-engine/workflow_service.exe'
            'question-tracker.exe' = 'workflow-engine/question-tracker.exe'
            'aaw-voice.exe' = 'voice-input/aaw-voice.exe'
        }
        $nested = & $SevenZip l -ba -slt -- $ComponentCache
        if ($LASTEXITCODE) { throw "Cannot inspect components" }
        foreach ($line in $nested) {
            if ($line -notlike 'Path = *') { continue }
            $name = $line.Substring(7).Replace('\','/')
            if ($paths.ContainsKey($name)) { $entries += $paths[$name] }
            elseif ($name -in 'onnxruntime.dll','sherpa-onnx-c-api.dll','senseready/model.int8.onnx','senseready/tokens.txt') {
                $entries += '$R8/voice-input/' + $name
            } else { throw "Unexpected nested entry $name" }
        }
    }
    if (-not ($entries -match '(^|[/\\])desktop\.exe$')) { throw "Missing desktop.exe in $($archive.Name)" }
    if (@($entries -match '(^|[/\\])bin[/\\]aaw\.exe$').Count -ne 1) { throw "Missing bin/aaw.exe in $($archive.Name)" }
    foreach ($workflowEntry in @('workflow_service\.exe', 'question-tracker\.exe', 'workflows[/\\][^/\\]+[/\\]workflow\.yaml')) {
        if (-not ($entries -match "(^|[/\\])workflow-engine[/\\]$workflowEntry$")) {
            throw "Missing workflow-engine resource ($workflowEntry) in $($archive.Name)"
        }
    }
    $editors = @($entries -match '(^|[/\\])aaw-slides\.exe$')
    if ($editors.Count -ne 1 -or $editors[0] -notmatch '(^|[/\\])presentation[/\\]aaw-slides\.exe$') {
        throw "Expected exactly one presentation/aaw-slides.exe in $($archive.Name)"
    }
    $slidesArchive = if ($ComponentCache) { $ComponentCache } else { $archive.FullName }
    $slidesEntry = if ($ComponentCache) { 'aaw-slides.exe' } else { $editors[0] }
    if ($builtSlidesHash -and
        (Get-ArchiveEntrySHA256 $slidesArchive $slidesEntry) -cne $builtSlidesHash) {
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
    # 完整包通过 SetOutPath "$R8" 暂存可复用资源，7-Zip 会保留变量目录名。
    $voiceFiles = @($entries | ForEach-Object { $_.Replace("\","/") } | Where-Object { $_ -match '^(?:\$R8/)?voice-input/' })
    $required = @("voice-input/aaw-voice.exe","voice-input/LICENSE.pinyin")
    if ($Delta) {
        if ($archive.Length -gt 40MB) { throw "Delta exceeds 40 MiB" }
        if ($voiceFiles.Count -ne 2) { throw "Unexpected voice resources in delta" }
        if ($listing -contains 'Solid = +' -or $listing -notcontains 'Method = LZMA:23') { throw "Unexpected delta compression" }
        if ($entries -notcontains '$PLUGINSDIR\verify-resources.exe' -or $entries -contains '$PLUGINSDIR\verify-resources.ps1') { throw "Missing base verification" }
    } else {
        foreach ($file in @("onnxruntime.dll","sherpa-onnx-c-api.dll","senseready/model.int8.onnx","senseready/tokens.txt")) {
            $required += '$R8/voice-input/' + $file
        }
    }
    foreach ($file in $required) {
        if ($voiceFiles -notcontains $file) { throw "Missing $file" }
    }
    Assert-CleanPaths $archive.Name $entries
    Write-Output "$($archive.Name): $($archive.Length) bytes"
}

# Vite assets are embedded into desktop.exe before NSIS packaging.
$assets = Get-Item -LiteralPath (Join-Path $Frontend 'index.html')
$root = $assets.Directory.FullName
$paths = Get-ChildItem -LiteralPath $root -Recurse | ForEach-Object { $_.FullName.Substring($root.Length + 1) }
Assert-CleanPaths $root $paths
