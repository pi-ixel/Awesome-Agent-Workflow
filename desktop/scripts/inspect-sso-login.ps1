# 只读筛选 0.1.139 的本机诊断记录。禁止输出原始行、异常、Cookie 名称或身份字段。
[CmdletBinding()]
param(
    [string]$LogDirectory,
    [string]$OutputDirectory = [Environment]::GetFolderPath('DesktopDirectory'),
    [datetime]$Since = (Get-Date).AddDays(-1)
)

$ErrorActionPreference = 'Stop'
if (!$LogDirectory) {
    $root = Join-Path $env:LOCALAPPDATA 'com.aaw.desktop'
    $config = Join-Path $root 'storage-location.json'
    if (Test-Path -LiteralPath $config -PathType Leaf) {
        $active = (ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($config))).active
        if ($active) { $root = $active }
    }
    $LogDirectory = Join-Path $root 'logs\diagnostics'
}
$events = @{
    'auth/发起 SSO 认证' = '开始认证'
    'auth/SSO 登录窗口已关闭，结束本次认证' = '登录窗关闭'
    'auth/SSO 登录成功' = '认证成功'
    'auth/SSO 登录失败' = '认证失败'
    'auth/已取消 SSO 认证等待' = '取消等待'
    'auth/手动身份登录' = '手动登录'
    'sso-native/SSO 登录 cookie 就绪' = '原生读取非空'
    'auth/SSO 登录窗关闭失败' = '关闭登录窗失败'
    'auth/启动时刷新 SSO 资料失败' = '启动刷新失败'
    'w3-session/读取 W3 登录态备份失败' = '备份读取失败'
    'w3-session/恢复 W3 登录态备份失败' = '备份恢复失败'
    'w3-session/W3 登录态未保存' = '会话未保存'
}
function Get-SsoFailureCategory([string]$Message) {
    switch -Regex ($Message) {
        'SSO 认证接口返回 HTTP ([1-5][0-9]{2})' { return "HTTP $($Matches[1])" }
        '读取 SSO 登录 cookie 失败' { return '读取失败' }
        'SSO 网关请求失败|SSO 网关响应读取失败' { return '网关传输失败' }
        'SSO 响应不是|无法从 SSO 响应' { return '身份解析失败' }
        'SSO 宿主响应超时' { return '宿主超时' }
        'SSO 登录超时' { return '认证超时' }
        default { return '未分类' }
    }
}
$files = Get-ChildItem -LiteralPath $LogDirectory -File -Filter 'log-*.jsonl' -ErrorAction Stop |
    Where-Object { $_.LastWriteTime -ge $Since } | Sort-Object Name
$rows = [Collections.Generic.List[string]]::new()
$runs = @{}
$skipped = 0
foreach ($file in $files) {
    $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
    $stream = [IO.File]::Open($file.FullName, 'Open', 'Read', $share)
    $reader = [IO.StreamReader]::new($stream)
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line -notmatch '"channel"\s*:\s*"(auth|sso-native|w3-session)"') { continue }
            try {
                $entry = ConvertFrom-Json -InputObject $line -ErrorAction Stop
                $time = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$entry.at).LocalDateTime
                $eventName = $events["$($entry.channel)/$($entry.message)"]
                if (!$eventName -or $time -lt $Since) { continue }
                $detail = ''
                if ($eventName -eq '原生读取非空' -and $null -ne $entry.context.count -and $null -ne $entry.context.persistent) {
                    $detail = 'count={0} persistent={1}' -f [int]$entry.context.count, [int]$entry.context.persistent
                } elseif ($eventName -eq '认证失败') {
                    $detail = Get-SsoFailureCategory $entry.context.error
                }
                $run = [string]$entry.runId
                if (!$runs.ContainsKey($run)) { $runs[$run] = $runs.Count + 1 }
                $rows.Add(('{0:yyyy-MM-dd HH:mm:ss.fff}  run={1}  {2}  {3}' -f $time, $runs[$run], $eventName, $detail))
            } catch {
                $skipped++
                continue
            }
        }
    } finally {
        $reader.Dispose()
    }
}
if (!$rows.Count) {
    Write-Warning '未找到匹配的登录记录，请核对数据目录和时间。未生成报告。'
    return
}
if (!$OutputDirectory) { $OutputDirectory = $env:TEMP }
$output = Join-Path $OutputDirectory ('AAW-SSO-139-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.txt')
$rows.Insert(0, "AAW 0.1.139 SSO | local time | events=$($rows.Count) skipped=$skipped")
$rows | Out-File -LiteralPath $output -Encoding utf8 -NoClobber
Write-Host "已生成脱敏报告，请检查后私下提供文件：$output"
