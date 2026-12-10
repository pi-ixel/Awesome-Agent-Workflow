param(
    [Parameter(Mandatory)][string]$Baseline,
    [Parameter(Mandatory)][string]$Candidate,
    [ValidateSet(100,1000)][int]$Cycles = 1000
)
$ErrorActionPreference = 'Stop'
$out = Join-Path $env:RUNNER_TEMP 'aaw-wry-memory'
New-Item -ItemType Directory -Path $out -Force | Out-Null
$builds = @{baseline = (Resolve-Path $Baseline).Path; candidate = (Resolve-Path $Candidate).Path}
$rows = [System.Collections.Generic.List[object]]::new()
foreach ($rep in 1..3) {
    $order = if ($rep % 2) { @('baseline','candidate') } else { @('candidate','baseline') }
    foreach ($sessions in @(1,3,0)) {
        $phase = if ($sessions -eq 0) { 'wry-retention' } else { 'perf' }
        foreach ($arm in $order) {
            $dir = Join-Path $out "r$rep-$phase-$sessions-$arm"
            New-Item -ItemType Directory -Path $dir | Out-Null
            $env:AAW_WEBVIEW2_BENCH_OUT = Join-Path $dir 'result.json'
            $env:AAW_WEBVIEW2_BENCH_ROOT = Join-Path $dir 'profile'
            $env:AAW_WEBVIEW2_BENCH_PHASE = $phase
            $env:AAW_WEBVIEW2_BENCH_SESSIONS = [string][Math]::Max(1,$sessions)
            $env:AAW_WEBVIEW2_BENCH_CYCLES = [string]$Cycles
            $env:AAW_WEBVIEW2_SHARED_PROFILES = '1'
            $env:AAW_WEBVIEW2_BENCH_SETTLE_MS = '3000'
            Remove-Item Env:WEBVIEW2_USER_DATA_FOLDER -ErrorAction SilentlyContinue
            $process = Start-Process -FilePath $builds[$arm] -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dir 'stdout.txt') -RedirectStandardError (Join-Path $dir 'stderr.txt')
            if (-not $process.WaitForExit(1210000)) {
                Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
                throw "$arm $phase timed out"
            }
            if (!(Test-Path -LiteralPath $env:AAW_WEBVIEW2_BENCH_OUT)) {
                Get-Content (Join-Path $dir 'stderr.txt') | Write-Host
                throw "$arm $phase produced no output; exit $($process.ExitCode)"
            }
            $result = Get-Content -LiteralPath $env:AAW_WEBVIEW2_BENCH_OUT -Raw | ConvertFrom-Json
            if ($process.ExitCode -ne 0 -or $result.status -ne 'ok') {
                throw "$arm ${phase}: $($result.error) (exit $($process.ExitCode))"
            }
            if ($phase -eq 'wry-retention' -and ($result.cycles -ne $Cycles -or $result.samples[-1].closed -ne $Cycles)) {
                throw "$arm incomplete retention samples"
            }
            $row = [pscustomobject]@{arm=$arm; wry=($(if ($arm -eq 'baseline') {'0.57.0'} else {'0.57.4'})); replicate=$rep; phase=$phase; sessions=$sessions; result=$result}
            $rows.Add($row)
            Write-Host ('AAW_WRY_RESULT ' + ($row | ConvertTo-Json -Compress -Depth 10))
            Start-Sleep -Seconds 2
        }
    }
}
$versions = @($rows | ForEach-Object {$_.result.webview2Version} | Sort-Object -Unique)
if ($versions.Count -ne 1 -or !$versions[0]) { throw "WebView2 changed between arms: $versions" }
$rows | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $out 'summary.json') -Encoding utf8
