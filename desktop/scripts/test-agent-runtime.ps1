<#
.SYNOPSIS
运行 Desktop 的接入方式回归及原生 SDK 回环测试，输出可分享的脱敏结果。
.EXAMPLE
.\scripts\test-agent-runtime.ps1
.EXAMPLE
.\scripts\test-agent-runtime.ps1 -RealCodeAgent -BinaryPath 'D:\Programs\codeagent.bat'
.DESCRIPTION
默认仅用模拟服务。指定 -RealCodeAgent 才调用本机 CodeAgent，两条独立会话共六次
短请求，可能消耗模型额度。使用空白临时配置和工作目录，不复制账户密钥或历史。
如果本机登录不能用于隔离目录，真实验收将失败，不回退到用户数据目录。
-RealCodeAgent -MultiDirectory 仅跑三次多目录模型请求，在本次临时目录内补写
新生成的 ACP 会话头、读取随机短串并重开原会话。不改变 Desktop 的版本放行状态。
#>
[CmdletBinding()]
param(
    [switch]$RealCodeAgent,
    [switch]$MultiDirectory,
    [string]$BinaryPath,
    [string]$ReportDirectory = (Join-Path $PSScriptRoot '..\src-tauri\target\runtime-reports')
)

if ($MultiDirectory -and !$RealCodeAgent) { throw '多目录实测需同时指定 -RealCodeAgent。' }
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$report = [ordered]@{
    timeUtc = [DateTime]::UtcNow.ToString('o')
    revision = '未识别'
    localChanges = $false
    durationSeconds = 0
    contract = '未运行'
    nativeMock = '未运行'
    realCodeAgent = '未运行'
    unverified = @('真实 WebView 交互', '真实模型与附件、审批、断流', '远程工具隔离', '安装包与性能基线')
}
$names = @('AAW_CODEAGENT_BINARY','AAW_CODEAGENT_DISCOVERY','AAW_CODEAGENT_LAUNCH','AAW_RUNTIME_CHECK','AAW_RUNTIME_CHECK_ACP')
$elapsed = [Diagnostics.Stopwatch]::StartNew()

function Read-AppliedRuntimePaths {
    # 仅在显式真实验收时读取已生效的路径。未应用的草稿、密钥和提示不进入报告。
    $paths = @{ acp = 'codeagent'; sdk = 'codeagent' }
    $base = Join-Path $env:LOCALAPPDATA 'com.aaw.desktop'
    $location = Join-Path $base 'storage-location.json'
    if (Test-Path -LiteralPath $location -PathType Leaf) {
        $active = (Get-Content -LiteralPath $location -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties['active']
        if ($active -and $active.Value) { $base = $active.Value }
    }
    $prefs = Join-Path $base 'configuration\preferences.json'
    if (!(Test-Path -LiteralPath $prefs -PathType Leaf)) { return $paths }
    $record = (Get-Content -LiteralPath $prefs -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties['aaw-desktop.settings.v1']
    if (!$record -or !$record.Value) { return $paths }
    $settings = ($record.Value | ConvertFrom-Json).PSObject.Properties['agentSettings']
    if (!$settings -or !$settings.Value) { return $paths }
    $vendor = $settings.Value.PSObject.Properties['codeagent']
    if (!$vendor -or !$vendor.Value) { return $paths }
    $acp = $vendor.Value.PSObject.Properties['executablePath']
    $sdk = $vendor.Value.PSObject.Properties['sdkExecutablePath']
    if ($acp -and $acp.Value) { $paths.acp = $acp.Value }
    if (!$sdk) { $paths.sdk = $paths.acp }
    elseif ($sdk.Value) { $paths.sdk = $sdk.Value }
    return $paths
}

$previous = @{}
foreach ($name in $names) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
}
$destination = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($ReportDirectory)).FullName
$file = Join-Path $destination ('agent-runtime-' + [Guid]::NewGuid().ToString('N') + '.json')
Push-Location (Join-Path $PSScriptRoot '..')
try {
    $revision = git rev-parse --verify HEAD
    if ($revision -match '^[0-9a-f]{40}$') { $report.revision = $revision }
    $report.localChanges = [bool](git status --porcelain -- .)
    $report.contract = '失败'
    Write-Host '正在执行能力契约、会话切换和恢复回归…'
    & npm.cmd test -- tests/plugins/agentRuntime tests/plugins/codeagentSdk tests/plugins/project/sessions/runtimeSource.test.ts tests/architecture/codeagentSdkBoundary.test.ts tests/architecture/runtimeCapabilityCoverage.test.ts tests/architecture/cordisArchitecture.test.ts --no-fsModuleCache --testTimeout=60000 --hookTimeout=30000 --maxWorkers=2 *> $null
    if ($LASTEXITCODE -ne 0) { throw '接入层回归未通过。' }
    $report.contract = '通过'
    $report.nativeMock = '失败'
    Write-Host '正在验证本机 SDK 服务的启动、事件流和关闭…'
    & (Join-Path $PSScriptRoot 'verify-codeagent-sdk.ps1') -Mock *> $null
    $report.nativeMock = '通过'
    if ($RealCodeAgent) {
        if ($MultiDirectory) {
            Write-Host '隔离 A+B 验收，三次模型请求。补写范围仅限本次创建的临时会话。'
        } else {
            Write-Host '即将使用本机 CodeAgent，最多六次模型请求，使用独立临时项目和配置。'
        }
        if ($BinaryPath) {
            $paths = @{ acp = $BinaryPath; sdk = $BinaryPath }
        } else {
            try { $paths = Read-AppliedRuntimePaths }
            catch { throw '无法读取已应用的程序路径，请用 -BinaryPath 指定。' }
        }
        $env:AAW_CODEAGENT_BINARY = $paths.sdk
        $env:AAW_RUNTIME_CHECK_ACP = $paths.acp
        $env:AAW_CODEAGENT_DISCOVERY = $null
        $env:AAW_CODEAGENT_LAUNCH = $null
        $env:AAW_RUNTIME_CHECK = 'isolated'
        $report.realCodeAgent = '失败'
        $test = if ($MultiDirectory) { 'codeagent_sdk::verification::continuity::isolated_multi_roundtrip' } else { 'codeagent_sdk::verification::continuity::real_roundtrip' }
        $lines = @(& cargo test --locked --manifest-path src-tauri/Cargo.toml --lib $test -- --ignored --exact --nocapture 2>&1)
        if ($LASTEXITCODE -ne 0 -or !($lines -match '^test result: ok\. 1 passed;')) {
            $reason = '请确认安装、隔离环境登录和模型权限'
            if ($lines -match '未声明恢复能力') { $reason = '当前 ACP 版本没有声明恢复能力' }
            elseif ($lines -match '消息接口格式不兼容') { $reason = 'SDK 消息接口格式不兼容，需要包含 data 和 cursor 的响应' }
            elseif ($lines -match '消息分页') { $reason = 'SDK 消息分页未通过，请检查会话归属、游标和消息顺序' }
            elseif ($lines -match '历史标记丢失或重复') { $reason = '原会话没有完整回放或历史重复' }
            elseif ($lines -match '续聊未能回忆上一轮标记') { $reason = '切换后回复未包含上一轮随机标记' }
            elseif ($lines -match '身份或目录不一致') { $reason = '原会话身份或目录不一致' }
            elseif ($lines -match '非目标旧会话|隔离样本补绑失败|关联目录未核实|重开后原件') { $reason = '隔离样本未通过会话头、目录或身份复核' }
            elseif ($lines -match '关联目录短串|关联目录工具回执') { $reason = '未核实关联目录的真实读取或工具回执' }
            elseif ($lines -match '无法定位 CodeAgent') { $reason = '未找到程序，请用 -BinaryPath 指定' }
            $report.realCodeAgent = $reason
            throw "双向续聊未通过。$reason"
        }
        $report.realCodeAgent = if ($MultiDirectory) {
            '隔离 A+B 样本通过原 ID、补绑重开、B 读取和双向续聊。仍需 Desktop 验收和无 B 对照。'
        } else {
            'ACP → SDK → ACP 与 SDK → ACP → SDK 均通过，原 ID、分页游标、历史和跨协议上下文已核验'
        }
    }
} finally {
    foreach ($name in $names) {
        [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')
    }
    Pop-Location
    $report.durationSeconds = [Math]::Round($elapsed.Elapsed.TotalSeconds, 2)
    $json = $report | ConvertTo-Json -Depth 5
    if ($json -match '(?i)[a-z]:[\\/]|https?://|bearer |-----BEGIN |token=|password=') {
        throw '检测到疑似敏感字段，已阻止报告写入。'
    }
    $json | Set-Content -LiteralPath $file -Encoding utf8
    $markdown = [IO.Path]::ChangeExtension($file, '.md')
    @(
        '# Desktop 运行时验收'
        ''
        "| 项目 | 结果 |"
        "| --- | --- |"
        "| 基线提交 | $($report.revision) |"
        "| 含本地改动 | $($report.localChanges) |"
        "| 契约与架构 | $($report.contract) |"
        "| 本机模拟进程 | $($report.nativeMock) |"
        "| 真实双向续聊 | $($report.realCodeAgent) |"
        "| 耗时（秒） | $($report.durationSeconds) |"
        ''
        "脚本未覆盖 $($report.unverified -join '、')。"
    ) | Set-Content -LiteralPath $markdown -Encoding utf8
    Write-Host "脱敏报告 $file"
    $report | Format-List
}
