#requires -Version 7.4
# 用独立 WebView2 配置运行本地合成页面，结果不依赖用户的浏览器数据。
param(
    [Parameter(Mandatory)][string]$Executable,
    [string]$OutputDirectory = (Join-Path $env:TEMP ('aaw-popup-' + [guid]::NewGuid().ToString('N'))),
    [ValidateSet('visible', 'hidden', 'windows', 'timing')][string[]]$Cases = @('visible', 'hidden', 'windows', 'timing')
)
$ErrorActionPreference = 'Stop'
$binary = (Resolve-Path -LiteralPath $Executable).Path
$root = New-Item -ItemType Directory -Path $OutputDirectory
foreach ($case in $Cases) {
    $folder = New-Item -ItemType Directory -Path (Join-Path $root.FullName $case)
    $out = Join-Path $folder.FullName 'result.json'
    if ($case -eq 'windows') {
        $bundle = Join-Path $folder.FullName 'popup-export.js'
        & "$PSScriptRoot/../node_modules/.bin/esbuild.cmd" "$PSScriptRoot/popup-export.jsx" --bundle --minify --jsx=automatic --platform=browser "--outfile=$bundle" --loader:.svg=dataurl --loader:.css=empty --loader:.webp=dataurl
        if ($LASTEXITCODE) { throw '诊断组件打包失败' }
    }
    $settings = @{
        AAW_POPUP_WINDOWS = if ($case -eq 'windows') { '1' } else { $null }
        AAW_WEBVIEW2_BENCH_PHASE = 'popup'
        AAW_WEBVIEW2_BENCH_ROOT = (Join-Path $folder.FullName 'profile')
        AAW_WEBVIEW2_BENCH_OUT = $out
        AAW_WEBVIEW2_BENCH_SESSIONS = '2'
        AAW_WEBVIEW2_SHARED_PROFILES = '1'
        AAW_POPUP_HIDDEN = if ($case -eq 'hidden') { '1' } else { $null }
        AAW_POPUP_TIMING = if ($case -eq 'timing') { '1' } else { $null }
    }
    $process = Start-Process -FilePath $binary -WindowStyle Hidden -Environment $settings -PassThru `
        -RedirectStandardOutput (Join-Path $folder.FullName 'stdout.log') `
        -RedirectStandardError (Join-Path $folder.FullName 'stderr.log')
    if (-not $process.WaitForExit(135000)) {
        $process.Kill()
        throw "$case 超时，结果目录 $($folder.FullName)"
    }
    $result = Get-Content -Raw -LiteralPath $out | ConvertFrom-Json
    if ($process.ExitCode -ne 0 -or $result.status -ne 'ok') {
        throw "$case 失败 $($result.error) $out"
    }
    if ($case -eq 'timing') {
        $samples = @($result.clickUs | Select-Object -Skip 1 | Sort-Object)
        if ($samples.Count -ne 20) { throw "点击样本数不符 $out" }
        Write-Output "P50 $($samples[9]/1000) ms, P95 $($samples[18]/1000) ms"
    } elseif ($case -eq 'windows') {
        if (-not ($result.manual -and $result.selectionFailure -and $result.eventLoss -and $result.exported -and $result.races.Count -eq 3)) { throw "Windows 验收缺项 $out" }
    } elseif (-not ($result.popup -and $result.takeover -and $result.registerTimeout -and $result.concurrent)) {
        throw "弹窗验收结果不完整 $out"
    }
    Write-Output "$case 通过 $out"
}
