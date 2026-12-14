<#
.SYNOPSIS
通过 Desktop Rust 宿主、Tauri Channel 和本机 HTTP/SSE 验证 CodeAgent SDK。
.DESCRIPTION
-Mock 在独立目录启动 Node 模拟进程，并检查没有提前创建会话或重放写入。
真实模式默认只检查健康、列表和订阅。-ExerciseSession 会在临时项目下创建一条
真实会话并发送一次短消息，可能消耗模型额度并在指定配置中留下验收历史。
使用 -LaunchArgs 时仅接受由运维确认的参数数组。子进程应在服务就绪后原子写入
AAW_CODEAGENT_DISCOVERY 指向的文件。在 args 中也可使用 {discovery}、{configDir}。
外部实例记录的 baseUrl 应含 API 前缀，token 用于 Bearer 认证。不要在参数中放令牌。
.EXAMPLE
./scripts/verify-codeagent-sdk.ps1 -Mock
.EXAMPLE
./scripts/verify-codeagent-sdk.ps1 -BinaryPath $exe -ConfigDir $isolatedConfig -DiscoveryPath $record
.EXAMPLE
./scripts/verify-codeagent-sdk.ps1 -BinaryPath $exe -ConfigDir $isolatedConfig -LaunchArgs $confirmedArgs -ExerciseSession
#>
[CmdletBinding()]
param(
    [switch]$Mock,
    [string]$BinaryPath = $env:AAW_CODEAGENT_BINARY,
    [string]$ConfigDir = $env:AAW_CODEAGENT_CONFIG_DIR,
    [string]$DiscoveryPath = $env:AAW_CODEAGENT_DISCOVERY,
    [string[]]$LaunchArgs,
    [switch]$ExerciseSession,
    [string]$SshHost,
    [string]$TempRoot = [IO.Path]::GetTempPath()
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$hasArgs = $PSBoundParameters.ContainsKey('LaunchArgs')
if ($Mock -and ($ExerciseSession -or $hasArgs)) {
    throw '模拟模式不能指定真实会话或启动参数。'
}
if (!$Mock -and $hasArgs -and $PSBoundParameters.ContainsKey('DiscoveryPath')) {
    throw '请指定外部记录或受管启动参数中的一种。'
}
if (!$Mock -and (!$BinaryPath -or !$ConfigDir -or (!$DiscoveryPath -and !$hasArgs -and !$env:AAW_CODEAGENT_LAUNCH))) {
    Write-Warning '未测　真实 SDK 需要指定 BinaryPath、ConfigDir 和 DiscoveryPath 或已确认的 LaunchArgs。模拟验收请使用 -Mock。'
    return
}

$base = (Get-Item -LiteralPath $TempRoot).FullName
$runName = 'aaw-sdk-verify-' + [Guid]::NewGuid().ToString('N')
$run = (New-Item -ItemType Directory -Path (Join-Path $base $runName)).FullName
$old = @{}
foreach ($name in @('TEMP', 'TMP', 'TMPDIR', 'AAW_CODEAGENT_LAUNCH', 'AAW_CODEAGENT_DISCOVERY',
        'AAW_CODEAGENT_BINARY', 'AAW_CODEAGENT_CONFIG_DIR', 'AAW_CODEAGENT_MOCK_LOG',
        'AAW_CODEAGENT_VERIFY_PROJECT', 'AAW_CODEAGENT_VERIFY_MODE')) {
    $old[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
    $env:TEMP = $run
    $env:TMP = $run
    $env:TMPDIR = $run
    $env:AAW_CODEAGENT_VERIFY_PROJECT = (New-Item -ItemType Directory -Path (Join-Path $run 'project')).FullName
    $env:AAW_CODEAGENT_DISCOVERY = $null
    $env:AAW_CODEAGENT_MOCK_LOG = $null
    if ($Mock) {
        $env:AAW_CODEAGENT_VERIFY_MODE = 'mock'
        $env:AAW_CODEAGENT_MOCK_LOG = Join-Path $run 'requests.ndjson'
        $BinaryPath = (Get-Command node -CommandType Application | Select-Object -First 1).Source
        $ConfigDir = (New-Item -ItemType Directory -Path (Join-Path $run 'config')).FullName
        $LaunchArgs = @((Join-Path $PSScriptRoot 'mock-codeagent-sdk.mjs'))
        $hasArgs = $true
    }
    elseif ($ExerciseSession) {
        $env:AAW_CODEAGENT_VERIFY_MODE = 'exercise'
    }
    else {
        $env:AAW_CODEAGENT_VERIFY_MODE = 'read'
    }
    $env:AAW_CODEAGENT_BINARY = (Get-Item -LiteralPath $BinaryPath).FullName
    $env:AAW_CODEAGENT_CONFIG_DIR = (Get-Item -LiteralPath $ConfigDir).FullName
    if ($hasArgs) {
        $env:AAW_CODEAGENT_LAUNCH = @{
            binaryPath = $env:AAW_CODEAGENT_BINARY
            configDir = $env:AAW_CODEAGENT_CONFIG_DIR
            args = @($LaunchArgs)
        } | ConvertTo-Json -Compress -Depth 4
    }
    elseif ($DiscoveryPath) {
        $env:AAW_CODEAGENT_LAUNCH = $null
        $env:AAW_CODEAGENT_DISCOVERY = (Get-Item -LiteralPath $DiscoveryPath).FullName
    }
    $manifest = Join-Path $PSScriptRoot '../src-tauri/Cargo.toml'
    $test = 'codeagent_sdk::verification::probe'
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $lines = @(& cargo test --manifest-path $manifest --locked --lib $test -- --exact --ignored --nocapture)
    $code = $LASTEXITCODE
    $lines | ForEach-Object { Write-Host $_ }
    if ($code -ne 0 -or !($lines -match '^test result: ok\. 1 passed;')) {
        throw 'SDK 验收未通过或未找到验收用例。'
    }
    if ($Mock) {
        $requests = @(Get-Content -LiteralPath $env:AAW_CODEAGENT_MOCK_LOG -Encoding utf8 | ForEach-Object { ConvertFrom-Json -InputObject $_ })
        $http = @($requests | Where-Object { $_.PSObject.Properties['path'] })
        $creates = @($http | Where-Object { $_.method -eq 'POST' -and $_.path -eq '/session' })
        $prompts = @($http | Where-Object { $_.path -like '*/prompt_async' })
        $processes = @($requests | Select-Object -ExpandProperty pid -Unique)
        if ($processes.Count -ne 1 -or $creates.Count -ne 1 -or $prompts.Count -ne 6 -or $http[0].path -ne '/global/health' -or $http[1].method -ne 'GET' -or $http[1].path -ne '/session') {
            throw '模拟服务的进程数、预热或派发次数与预期不符。'
        }
        if (Get-Process -Id $processes[0] -ErrorAction SilentlyContinue) {
            throw '验收结束后仍存在模拟服务进程。'
        }
        Write-Host "通过　单个受管进程、零预建会话、6 次单次派发、宿主关闭后进程退出。共 $($http.Count) 个 HTTP 请求。"
        Write-Host '未测　真实服务启动参数、鉴权、账号和模型。'
    }
    Write-Host "验收耗时 $($timer.ElapsedMilliseconds) ms，含编译与测试进程启动。"
    Write-Host '未测　WebView 界面、ACP 双向续聊、性能基线与 SSH 会话级工具隔离。'
    if ($SshHost) { Write-Host '已收到 SSH 参数。SDK 会话级 MCP 尚未确认，未连接远端。' }
}
finally {
    foreach ($name in $old.Keys) {
        [Environment]::SetEnvironmentVariable($name, $old[$name], 'Process')
    }
    $target = Get-Item -LiteralPath $run -ErrorAction SilentlyContinue
    if ($target -and $target.Parent.FullName -eq $base -and $target.Name -ceq $runName -and !($target.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Remove-Item -LiteralPath $target.FullName -Recurse -Force
    }
}
