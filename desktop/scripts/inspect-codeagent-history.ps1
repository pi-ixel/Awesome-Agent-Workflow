<#
.SYNOPSIS
只读诊断 #737。打开原会话后运行，或用 -SessionFile 指定某一条本机 JSONL。
.DESCRIPTION
只复制这一份历史到临时目录。用独立的 CodeAgent serve 读取全部消息页，不发提示、
不处理审批、不改 Desktop 设置。退出时删除临时副本。输出只含诊断阶段及计数。
.EXAMPLE
powershell -NoProfile -File .\inspect-codeagent-history.ps1
.EXAMPLE
.\inspect-codeagent-history.ps1 -BinaryPath 'D:\Apps\codeagent.bat' -SessionFile 'D:\Sample\demo.jsonl'
#>
[CmdletBinding()]
param([string]$BinaryPath, [string]$SessionFile)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$summary = [ordered]@{
    ok = $false; stage = 'desktop'; pages = 0; messages = 0; parts = 0
    mergedParts = 0; crossSession = 0; missingSourceSession = 0
    malformed = 0; text = 0; reasoning = 0; tools = 0; duplicates = 0
    cleaned = $true
}
function Get-LocalEntry([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/]') { throw 'local' }
    $entry = Get-Item -LiteralPath $Path -Force
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
    return $entry
}
function Find-CodeAgent([string]$Path) {
    if (!$Path -or $Path -eq 'codeagent') {
        $Path = (Get-Command codeagent,codeagentcli -CommandType Application -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -match '\\codeagent(cli)?\.(bat|cmd|exe)$' -and [IO.Path]::GetDirectoryName($_.Source) -ne $PWD.Path } |
            Select-Object -First 1).Source
    }
    $app = Get-LocalEntry $Path
    if (!$app.PSIsContainer -and $app.Name -match '^codeagent(cli)?\.exe$') { return $app.FullName }
    if (!$app.PSIsContainer -and $app.Name -notmatch '^codeagent(\.bat|\.cmd)?$') { throw 'binary' }
    $root = if ($app.PSIsContainer) { $app.FullName } else { $app.DirectoryName }
    $manifest = Join-Path $root 'current.json'
    if (Test-Path -LiteralPath $manifest -PathType Leaf) {
        $current = [IO.File]::ReadAllText((Get-LocalEntry $manifest).FullName) | ConvertFrom-Json
        if ($current.version -notmatch '^[0-9][a-z0-9_.+-]*$' -or
            $current.path.Replace('\','/') -cne ('versions/' + $current.version)) { throw 'manifest' }
        return (Get-LocalEntry (Join-Path $root ($current.path + '/bin/codeagentcli.exe'))).FullName
    }
    foreach ($name in 'bin\codeagentcli.exe','codeagentcli.exe','codeagent.exe') {
        $file = Join-Path $root $name
        if (Test-Path -LiteralPath $file -PathType Leaf) { return (Get-LocalEntry $file).FullName }
    }
    throw 'binary'
}
function Read-Page([string]$Url) {
    $response = $client.GetAsync($Url).GetAwaiter().GetResult()
    try {
        if (!$response.IsSuccessStatusCode) { throw 'http' }
        $raw = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
        if (!$raw.TrimStart().StartsWith('{')) { throw 'object' }
        return ($raw | ConvertFrom-Json)
    } finally { $response.Dispose() }
}
function Test-StringId($Value) { return $Value -is [string] -and $Value.Length -gt 0 }
function Inspect-Row($Row) {
    if (!(Test-StringId $Row.info.id) -or $Row.info.role -cnotin 'user','assistant' -or
        $Row.parts -isnot [array]) { $summary.malformed++; return }
    if ($Row.info.sessionID -cne $sid) { $summary.crossSession++; return }
    if (!$messages.Add($Row.info.id)) { $summary.duplicates++; return }
    $summary.messages++
    foreach ($part in $Row.parts) {
        $summary.parts++
        if (!(Test-StringId $part.id) -or !(Test-StringId $part.type)) { $summary.malformed++; continue }
        if ($part.PSObject.Properties['sessionID'] -and $part.sessionID -cne $sid) {
            $summary.crossSession++; continue
        }
        if ($part.PSObject.Properties['messageID']) {
            if (!(Test-StringId $part.messageID)) { $summary.malformed++; continue }
            if ($part.messageID -cne $Row.info.id) {
                if ($part.sessionID -cne $sid) { $summary.missingSourceSession++; continue }
                $summary.mergedParts++
            }
        }
        switch ($part.type) {
            'text' { $summary.text++ }
            'reasoning' { $summary.reasoning++ }
            'tool' { $summary.tools++ }
        }
    }
}

$child = $client = $scratch = $null
try {
    if (!$SessionFile -or !$BinaryPath) {
        $base = Join-Path $env:LOCALAPPDATA 'com.aaw.desktop'
        $location = Join-Path $base 'storage-location.json'
        if (Test-Path -LiteralPath $location) {
            $active = ([IO.File]::ReadAllText($location) | ConvertFrom-Json).active
            if ($active) { $base = (Get-LocalEntry $active).FullName }
        }
        $prefs = Join-Path $base 'configuration\preferences.json'
        if (Test-Path -LiteralPath $prefs) {
            $saved = [IO.File]::ReadAllText($prefs) | ConvertFrom-Json
            if (!$BinaryPath -and $saved.'aaw-desktop.settings.v1') {
                $settings = ($saved.'aaw-desktop.settings.v1' | ConvertFrom-Json).agentSettings.codeagent
                foreach ($key in 'sdkExecutableDraft','sdkExecutablePath','executablePath') {
                    if ($settings.$key -is [string]) { $BinaryPath = $settings.$key.Trim(); break }
                }
            }
        }
    }
    $summary.stage = 'select-session'
    if (!$SessionFile) {
        $resume = $saved.'aaw-desktop/layout/workbench-resume.v1' | ConvertFrom-Json
        $sid = $resume.session.id
        if ($resume.session.agentId -ne 'codeagent' -or $sid -notmatch '^[a-zA-Z0-9_-]+$') { throw 'selection' }
        $projects = Get-LocalEntry (Join-Path $env:USERPROFILE '.cac\projects')
        $found = @(Get-ChildItem -LiteralPath $projects.FullName -Directory -Force |
            Where-Object { !($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
            ForEach-Object { Join-Path $_.FullName ($sid + '.jsonl') } |
            Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
        if ($found.Count -ne 1) { throw 'ambiguous' }
        $SessionFile = $found[0]
    }
    $file = Get-LocalEntry $SessionFile
    $sid = $file.BaseName
    if ($file.Extension -ne '.jsonl' -or $sid -notmatch '^[a-zA-Z0-9_-]+$') { throw 'file' }
    $summary.stage = 'binary'
    $exe = Find-CodeAgent $BinaryPath
    $summary.stage = 'snapshot'
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    $target = Join-Path $temp ('aaw-history-' + [guid]::NewGuid().ToString('N'))
    $scratch = (New-Item -Path $target -ItemType Directory).FullName
    $summary.cleaned = $false
    $config = Join-Path $scratch '.cac'
    $folder = Join-Path $config ('projects\' + $file.Directory.Name)
    [void][IO.Directory]::CreateDirectory($folder)
    $copy = Join-Path $folder $file.Name
    [IO.File]::Copy($file.FullName, $copy)
    $reader = [IO.File]::OpenText($copy)
    try { $header = $reader.ReadLine() | ConvertFrom-Json } finally { $reader.Dispose() }
    if ($header.type -cne 'system' -or $header.subtype -cne 'init' -or
        $header.sessionId -cne $sid -or $header.cwd -notmatch '^[a-z]:[\\/]') { throw 'identity' }

    $summary.stage = 'serve'
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $exe
    $start.WorkingDirectory = $config
    $start.Arguments = 'serve --host 127.0.0.1 --port 0 --config-dir "' + $config + '"'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $start.RedirectStandardError = $start.RedirectStandardInput = $true
    foreach ($key in 'CODEAGENT_CONFIG_DIR','AAW_CODEAGENT_DISCOVERY','AAW_CODEAGENT_LAUNCH','HTTP_PROXY','HTTPS_PROXY') {
        $start.EnvironmentVariables.Remove($key)
    }
    foreach ($key in 'USERPROFILE','HOME','APPDATA','LOCALAPPDATA','TEMP','TMP') {
        $start.EnvironmentVariables[$key] = $scratch
    }
    $child = [Diagnostics.Process]::Start($start)
    $child.StandardInput.Close()
    $drain = $child.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $task = $child.StandardOutput.ReadLineAsync()
        if (!$task.Wait([Math]::Max(1, [int](30000 - $watch.ElapsedMilliseconds))) -or
            $watch.ElapsedMilliseconds -gt 30000 -or $null -eq $task.Result) { throw 'timeout' }
        try { $ready = $task.Result | ConvertFrom-Json } catch { $ready = $null }
    } until ($ready.type -ceq 'codeagent.server.ready')
    $drainOut = $child.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
    if ($ready.pid -ne $child.Id -or $ready.auth.scheme -ne 'bearer' -or
        $ready.auth.token -notmatch '^[!-~]+$' -or
        $ready.base_url -notmatch '^http://127\.0\.0\.1:[0-9]{1,5}(/api/v2)?/?$') { throw 'ready' }
    $origin = $ready.base_url.TrimEnd('/')
    if (!$origin.EndsWith('/api/v2')) { $origin += '/api/v2' }
    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object Net.Http.HttpClientHandler
    $handler.UseProxy = $handler.AllowAutoRedirect = $handler.UseCookies = $false
    $client = New-Object Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(30)
    $client.DefaultRequestHeaders.Authorization = New-Object Net.Http.Headers.AuthenticationHeaderValue('Bearer', $ready.auth.token)
    $summary.stage = 'session'
    $endpoint = $origin + '/session/' + $sid
    $query = '?directory=' + [uri]::EscapeDataString($header.cwd)
    $info = Read-Page ($endpoint + $query)
    if ($info.id -cne $sid -or $info.directory.Replace('/','\').TrimEnd('\') -ne $header.cwd.Replace('/','\').TrimEnd('\')) { throw 'identity' }
    $cursors = New-Object 'System.Collections.Generic.HashSet[string]'
    $messages = New-Object 'System.Collections.Generic.HashSet[string]'
    $before = $null
    do {
        $summary.stage = 'read-page'
        $url = $endpoint + '/message' + $query + '&limit=100'
        if ($before) { $url += '&before=' + [uri]::EscapeDataString($before) }
        $page = Read-Page $url
        $summary.pages++
        $summary.stage = 'cursor'
        if ($page.data -isnot [array] -or !$page.cursor.PSObject.Properties['previous'] -or
            !$page.cursor.PSObject.Properties['next'] -or ($before -and !$page.data.Length)) { throw 'page' }
        $prev = $page.cursor.previous
        $next = $page.cursor.next
        if ($null -ne $prev -and (!(Test-StringId $prev) -or $prev -cne $page.data[0].info.id -or !$cursors.Add($prev))) { throw 'previous' }
        if ($null -ne $next -and (!(Test-StringId $next) -or !$before -or $next -cne $page.data[-1].info.id)) { throw 'next' }
        $summary.stage = 'parts'
        foreach ($row in $page.data) { Inspect-Row $row }
        $before = $prev
    } while ($null -ne $before)
    if (!$summary.messages) { $summary.stage = 'empty'; throw 'empty' }
    if ($summary.crossSession -or $summary.missingSourceSession -or $summary.malformed) { throw 'parts' }
    $summary.stage = 'complete'
    $summary.ok = $true
} catch {
    # 原始异常可能包含用户目录、URL 或消息内容，不将其写入输出。
    $summary.ok = $false
} finally {
    if ($client) { $client.Dispose() }
    try {
        if ($child) {
            if (!$child.HasExited) { $child.Kill(); [void]$child.WaitForExit(5000) }
            $child.Dispose()
        }
        if ($scratch) {
            $resolved = (Get-LocalEntry $scratch).FullName
            if ($resolved -cne $target -or [IO.Path]::GetDirectoryName($resolved) -ne $temp -or
                [IO.Path]::GetFileName($resolved) -notmatch '^aaw-history-[0-9a-f]{32}$') { throw 'temp' }
            Remove-Item -LiteralPath $resolved -Recurse -Force
            $summary.cleaned = $true
        }
    } catch { $summary.stage = 'cleanup'; $summary.ok = $false }
}
$summary | ConvertTo-Json -Compress
if (!$summary.ok) { exit 1 }
