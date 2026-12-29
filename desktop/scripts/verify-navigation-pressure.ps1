# Run in a fresh pwsh -File process. Without -Run only inspect inputs.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$AawRoot,
    [Parameter(Mandatory)][string]$AawList,
    [Parameter(Mandatory)][string]$RustRepo,
    [string]$HadoopRoot = $env:Q106_ROOT,
    [string]$HadoopList = $env:Q106_LIST,
    [string]$RuoYi = $env:AAW_RUOYI,
    [string]$CoreSha = '855a7ba1745aaf7f5a92cde8c2e2c03a709a0fff',
    [string]$WebSha = '2a19c75357a2fd0ea9fba5063e740c03a11e2424',
    [string]$RustSha = '72cc85a76bda74304fe2d1f645972eb446143550',
    [string]$JavaSha = 'b54ef9eae682f94a4ec30e2bc6bf5b7e357d936f',
    [string]$Output,
    [string]$TargetDir,
    [switch]$Run
)
$ErrorActionPreference = 'Stop'
$native = Join-Path $PSScriptRoot '../src-tauri'
$lock = (Get-Content -LiteralPath "$native/Cargo.lock" -Raw) -split '(?m)^\[\[package\]\]\r?$'
$pins = @{'hyper-lsp-core'=$CoreSha;'hyper-web-lsp'=$WebSha;'hyper-rust-lsp'=$RustSha;'hyper-java-lsp'=$JavaSha}
$blocked = @()
foreach ($name in $pins.Keys) {
    $entries = @($lock | Where-Object { $_ -match "(?m)^name = `"$name`"\r?$" })
    $sha = $pins[$name]
    if ($sha -cnotmatch '^[0-9a-f]{40}$' -or $entries.Count -ne 1 -or
        $entries[0] -cnotmatch "(?m)^source = `"git\+[^#]+#$sha`"\r?$") {
        $blocked += $name
    }
}
$names = @(Get-Content -LiteralPath $AawList -Encoding utf8)
if ($names.Count -ne 2498 -or @($names | Sort-Object -Unique).Count -ne 2498 -or
    @($names -cmatch '(^|/)vendor/.*\.min\.js$').Count -ne 3) { throw 'Unexpected AAW manifest' }
foreach ($name in $names) {
    if ($name -match '(^|/)\.\.(/|$)|^/|:|\\' -or !(Test-Path -LiteralPath (Join-Path $AawRoot $name) -PathType Leaf)) {
        throw "Invalid AAW input $name"
    }
}
if ($RustSha -cnotmatch '^[0-9a-f]{40}$') { throw 'Invalid Rust SHA' }
$rust = @(git -C $RustRepo ls-tree -r --name-only $RustSha -- src | Where-Object { $_ -clike '*.rs' })
if ($LASTEXITCODE -or !$rust.Count) { throw 'Missing Rust source snapshot' }
Write-Output "AAW 2498 inputs, 2495 selected, 3 excluded. Rust $($rust.Count) sources at $RustSha"
foreach ($path in @($HadoopRoot,$HadoopList,$RuoYi)) {
    if (!$path -or !(Test-Path -LiteralPath $path)) { $blocked += 'Hadoop/RuoYi inputs'; break }
}
if ($blocked.Count) {
    Write-Output "Release blocked by $($blocked -join ', ')"
    if ($Run) { throw 'Preflight failed before build' }
}
if (!$Run) { return }
if (!$IsWindows -or !$Output -or ![IO.Path]::IsPathFullyQualified($Output) -or (Test-Path -LiteralPath $Output)) {
    throw 'Use Windows PowerShell 7 with a new absolute -Output directory'
}
$null = New-Item -ItemType Directory -Path $Output
$env:CARGO_TARGET_DIR = if ($TargetDir) { (Resolve-Path -LiteralPath $TargetDir).Path } else { "$Output/target" }
# Same native-only configuration as the Windows CI job. No installer resources.
$env:TAURI_CONFIG = '{"bundle":{"resources":null}}'
$env:AAW_RUOYI = (Resolve-Path -LiteralPath $RuoYi).Path
$AawRoot = (Resolve-Path -LiteralPath $AawRoot).Path
$AawList = (Resolve-Path -LiteralPath $AawList).Path
$HadoopRoot = (Resolve-Path -LiteralPath $HadoopRoot).Path
$HadoopList = (Resolve-Path -LiteralPath $HadoopList).Path
$null = New-Item -ItemType Directory -Path "$Output/rust"
git -C $RustRepo archive --format=tar "-o" "$Output/source.tar" $RustSha Cargo.toml src
if ($LASTEXITCODE) { throw 'Rust archive failed' }
tar -xf "$Output/source.tar" -C "$Output/rust"
if ($LASTEXITCODE) { throw 'Rust extraction failed' }
$rust | Set-Content -LiteralPath "$Output/rust.txt" -Encoding utf8NoBOM
$pins | ConvertTo-Json | Set-Content "$Output/pins.json"
Push-Location $native
try {
    $exe = @(cargo test --release --lib --locked --no-run --message-format=json-render-diagnostics |
        ForEach-Object { $row = $_ | ConvertFrom-Json
            if ($row.executable -and $row.profile.test -and $row.target.name -eq 'desktop_lib') { $row.executable }
        })
    if ($LASTEXITCODE -or $exe.Count -ne 1) { throw 'Missing unique Release lib test executable' }
    $failures = [System.Collections.Generic.List[string]]::new()
    function Invoke-PressureCase([string]$Case,[switch]$Ignored) {
        $flags = @('--exact',$Case,'--nocapture','--test-threads=1')
        if ($Ignored) { $flags += '--ignored' }
        $log = "$Output/$env:AAW_PRESSURE_LANE-$env:AAW_PRESSURE_FIXTURE-$($Case.Split(':')[-1]).log"
        & $exe[0] @flags 2>&1 | Tee-Object -FilePath $log
        if ($LASTEXITCODE -or !(Select-String -LiteralPath $log -SimpleMatch 'test result: ok. 1 passed; 0 failed')) {
            $failures.Add("Failed or missing test $Case ($log)")
        }
    }
    $prefix = 'live_navigation::persistence_test'
    $env:AAW_PRESSURE_LANE = 'default'
    $env:AAW_PRESSURE_FIXTURE = 'native'
    Invoke-PressureCase "${prefix}::navigation_native_restart"
    Invoke-PressureCase "${prefix}::prepared::prepared_java_requires_continuous_coverage"
    foreach ($case in 'pressure_keeps_other_files_durable_and_allows_changed_source','release_between_attempts_recovers_without_skipping_or_double_counting') {
        Invoke-PressureCase "language_services::domain::rebuild::background_test::$case"
    }
    Invoke-PressureCase 'live_navigation::ruoyi_test::java_native_flow' -Ignored
    $timing = Get-Content "$Output/default-native-java_native_flow.log" -Raw
    if ($timing -notmatch 'arrows down=true [^\r\n]*ms=(\d+)' -or [long]$Matches[1] -gt 5000) { $failures.Add('RuoYi first relation over five seconds or missing') }
    if ($timing -notmatch 'p95_us=(\d+)' -or [long]$Matches[1] -gt 500000) { $failures.Add('RuoYi p95 gate') }
    foreach ($lane in 'control','candidate') {
        $env:AAW_PRESSURE_LANE = $lane
        $env:AAW_PRESSURE_FIXTURE = 'native'
        Invoke-PressureCase "${prefix}::pressure::navigation_pressure" -Ignored
        foreach ($fixture in @(@('aaw',$AawRoot,$AawList),@('rust',"$Output/rust","$Output/rust.txt"),@('hadoop',$HadoopRoot,$HadoopList))) {
            $env:AAW_PRESSURE_FIXTURE,$env:AAW_PRESSURE_ROOT,$env:AAW_PRESSURE_LIST = $fixture
            Invoke-PressureCase "${prefix}::pressure::saved_project_replay" -Ignored
        }
    }
    if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
} finally { Pop-Location }
