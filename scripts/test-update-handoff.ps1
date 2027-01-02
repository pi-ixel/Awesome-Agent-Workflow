$ErrorActionPreference = 'Stop'
$global:handoffTest_events = [Collections.Generic.List[string]]::new()
$testRoot = Join-Path $PSScriptRoot '../src-tauri/target/helper-test'
New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
$global:handoffTest_readyPath = Join-Path $testRoot 'ready'
$global:handoffTest_installer = Join-Path $testRoot 'installer.exe'
[IO.File]::WriteAllBytes($global:handoffTest_installer, [Text.Encoding]::ASCII.GetBytes('abc'))
$installerHash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
$global:handoffTest_parent = [pscustomobject]@{Handle=1; HasExited=$false}
$global:handoffTest_parent | Add-Member ScriptMethod WaitForExit { param($timeout) if (!(Test-Path -LiteralPath $global:handoffTest_readyPath)) { throw 'missing acknowledgement before wait' }; $global:handoffTest_events.Add('parent-exited'); $this.HasExited=$true; return $true }
function Get-Process { param($Id, $ErrorAction) return $global:handoffTest_parent }
function Get-FileHash { throw 'Hashing must work without the PowerShell utility module' }
function Start-Process {
 param($FilePath,$ArgumentList,[switch]$PassThru,$WorkingDirectory)
 if ($FilePath -eq $global:handoffTest_installer) {
   if (!$global:handoffTest_parent.HasExited) { throw 'installer launched before parent exit' }
   if ($global:handoffTest_damage) {
     [IO.File]::WriteAllText($exe, 'broken')
     if ($global:handoffTest_writerPath) {
       [IO.File]::WriteAllText($global:handoffTest_writerPath, 'corrupted')
       $share = if ($global:handoffTest_writerLocked) { 'Read' } else { 'ReadWrite, Delete' }
       $global:handoffTest_writer = [IO.File]::Open($global:handoffTest_writerPath, 'Open', 'Write', $share)
     }
     [void][IO.Directory]::CreateDirectory((Join-Path $testRoot 'voice-input'))
     [IO.File]::WriteAllText((Join-Path $testRoot 'voice-input/aaw-voice.exe'), 'new')
     [void][IO.Directory]::CreateDirectory((Join-Path $testRoot 'bin'))
     [IO.File]::WriteAllText((Join-Path $testRoot 'bin/aaw.exe'), 'new')
   } elseif ($ArgumentList -ne '/P /UPDATE /D=C:\AAW Desktop') { throw 'incorrect arguments' }
   $global:handoffTest_events.Add('installer-started')
   $fake=[pscustomobject]@{ExitCode=$global:handoffTest_exitCode}
   $global:handoffTest_exitCode = 0
   $fake | Add-Member ScriptMethod WaitForExit { $global:handoffTest_events.Add('installer-finished') }
   return $fake
 }
 if ($env:AAW_UPDATE_TRANSACTION) {
    $ok=Join-Path (Split-Path -Parent $global:handoffTest_readyPath) "$env:AAW_UPDATE_TRANSACTION.ok"
    [IO.File]::WriteAllText($ok,$global:handoffTest_signal)
    if ($global:handoffTest_lockCleanup) {
      $global:handoffTest_hold=[IO.File]::Open($ok,'Open','Read','Read')
    }
 }
 if ($global:handoffTest_leasePath) {
    # 应用启动时的恢复要能拿到安装锁；拿不到会直接抛错。
    [IO.File]::Open($global:handoffTest_leasePath, 'Open', 'ReadWrite', 'None').Dispose()
 }
 $global:handoffTest_events.Add('desktop-restarted')
 $fake = [pscustomobject]@{Id=100; HasExited=$false}
 $fake | Add-Member ScriptMethod WaitForInputIdle { param($timeout) return $true }
 $fake | Add-Member ScriptMethod Refresh {}
 $fake | Add-Member ScriptMethod Kill { $this.HasExited=$true }
 $fake | Add-Member ScriptMethod WaitForExit {}
 return $fake
}
$exe=Join-Path $testRoot 'desktop.exe'
Set-Content -LiteralPath $exe -Value 'test'
$source = Get-Content "$PSScriptRoot/../src-tauri/src/update_handoff.ps1" -Raw -Encoding UTF8
$scriptPath = Join-Path $testRoot 'handoff-under-test.ps1'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseInput($source,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
$ui = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Show-UpdateFailure' }, $true)
$stub = 'function Show-UpdateFailure { param($Failure) $global:handoffTest_events.Add("failure"); if ($global:handoffTest_retry) { $global:handoffTest_retry = $false; return "Retry" }; return "Close" }'
$source = $source.Substring(0,$ui.Extent.StartOffset) + $stub + $source.Substring($ui.Extent.EndOffset)
[IO.File]::WriteAllText($scriptPath,$source,(New-Object Text.UTF8Encoding($true)))
$global:handoffTest_exitCode = 0
& $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination 'C:\AAW Desktop' -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash
if (($global:handoffTest_events -join ',') -ne 'parent-exited,installer-started,installer-finished,desktop-restarted') { throw 'wrong handoff sequence' }
if (Test-Path -LiteralPath $global:handoffTest_readyPath) { throw 'stale ready file' }
'PASS: acknowledgement, parent exit, installer wait, restart, path with spaces, cleanup'
$global:handoffTest_events.Clear()
& $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination 'C:\AAW Desktop' -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 ('b' * 64)
if (($global:handoffTest_events -join ',') -ne 'parent-exited,failure') { throw 'tampered package must not run or restart' }
'PASS: failed verification shows failure UI and never starts installer'
$global:handoffTest_events.Clear()
$global:handoffTest_exitCode = 2
$global:handoffTest_retry = $true
& $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination 'C:\AAW Desktop' -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash
if (($global:handoffTest_events -join ',') -ne 'parent-exited,installer-started,installer-finished,failure,parent-exited,installer-started,installer-finished,desktop-restarted') { throw 'retry must wait for installer success before restart' }
'PASS: failed installation can retry; failed attempt never launches Desktop'

$testRoot=Join-Path $testRoot ([guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($testRoot)
$exe=Join-Path $testRoot 'desktop.exe'
[IO.File]::WriteAllText($exe,'test')
$global:handoffTest_damage = $true
$global:handoffTest_exitCode = 2
$global:handoffTest_events.Clear()
& $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3'
if ([IO.File]::ReadAllText($exe).Trim() -ne 'test') { throw 'failed installation destroyed previous version' }

foreach ($sidecar in 'voice-input/aaw-voice.exe','bin/aaw.exe') {
  if (Test-Path -LiteralPath (Join-Path $testRoot $sidecar)) { throw "rollback retained a newly introduced sidecar: $sidecar" }
}

'PASS: installation failure rolls back the executable and new sidecar'

# 安装被占用的组件拦住后，关闭安装界面仍能还原已改写的主程序并重启旧版。
$browser = Join-Path $testRoot 'agent-browser\agent-browser.exe'
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($browser))
[IO.File]::WriteAllText($browser, 'unchanged')
$held = [IO.File]::Open($browser, 'Open', 'Read', 'Read')
try {
  $global:handoffTest_exitCode = 1
  $global:handoffTest_events.Clear()
  & $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3'
  if (!$global:handoffTest_events.Contains('desktop-restarted') -or
      [IO.File]::ReadAllText($exe) -ne 'test' -or [IO.File]::ReadAllText($browser) -ne 'unchanged') {
    throw 'An unchanged, locked sidecar prevented rollback'
  }
  'PASS: locked unchanged component does not prevent rollback and restart'
} finally { $held.Dispose() }

# 同长度但内容已变。写入者允许替换，独占读校验失败也不能跳过还原。
$global:handoffTest_writerPath = $browser
try {
  $global:handoffTest_exitCode = 1
  $global:handoffTest_events.Clear()
  & $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3'
} finally {
  $global:handoffTest_writerPath = $null
  if ($global:handoffTest_writer) { $global:handoffTest_writer.Dispose() }
}
if (!$global:handoffTest_events.Contains('desktop-restarted') -or [IO.File]::ReadAllText($browser) -ne 'unchanged') {
  throw 'Failed to restore a modified file that allows replacement'
}
'PASS: rollback replaces a modified component even when the optional comparison fails'
foreach ($signal in '1.2.2/100','1.2.3/99','1.2.3/100') {
  $global:handoffTest_signal=$signal
  $global:handoffTest_exitCode=0
  $global:handoffTest_events.Clear()
  & $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3' -Delta
  if ($signal -eq '1.2.3/100') {
    if ($global:handoffTest_events.Contains('failure')) { throw 'valid target was rejected' }
  } elseif (!$global:handoffTest_events.Contains('failure') -or [IO.File]::ReadAllText($exe) -ne 'test') {
    throw 'wrong handshake accepted'
  }
}
'PASS: startup handshake requires both the target version and the launched PID'

$global:handoffTest_signal='1.2.3/100'
$global:handoffTest_events.Clear()
$global:handoffTest_lockCleanup=$true
try {
  & $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3' -Delta
  if ($global:handoffTest_events.Contains('failure') -or [IO.File]::ReadAllText($exe) -ne 'broken') { throw 'cleanup failure rolled back a committed update' }
  'PASS: cleanup failure does not roll back confirmed installation'
} finally {
  if ($global:handoffTest_hold) { $global:handoffTest_hold.Dispose() }
  $global:handoffTest_lockCleanup=$false
}

# 回滚没做完时，“重试”要放开安装锁并打开应用，让启动时的恢复接着做。
$global:handoffTest_writerPath = $browser
$global:handoffTest_writerLocked = $true
$global:handoffTest_leasePath = Join-Path (Split-Path -Parent $global:handoffTest_readyPath) 'install.lock'
[IO.File]::WriteAllText($browser, 'unchanged')
[IO.File]::WriteAllText($exe, 'test')
try {
  foreach ($choice in 'Close','Retry') {
    $global:handoffTest_retry = $choice -eq 'Retry'
    $global:handoffTest_exitCode = 1
    $global:handoffTest_events.Clear()
    & $scriptPath -ParentPid 1 -Installer $global:handoffTest_installer -Destination $testRoot -Executable $exe -Ready $global:handoffTest_readyPath -Log (Join-Path $testRoot 'install.log') -ExpectedSha256 $installerHash -TargetVersion '1.2.3'
    $expected = 'parent-exited,installer-started,installer-finished,failure'
    if ($choice -eq 'Retry') { $expected += ',desktop-restarted' }
    if (($global:handoffTest_events -join ',') -ne $expected) { throw "incomplete rollback, $choice : $($global:handoffTest_events -join ',')" }
    $global:handoffTest_writer.Dispose()
    [IO.File]::WriteAllText($browser, 'unchanged')
  }
  'PASS: retry after an incomplete rollback reopens Desktop so recovery can finish'
} finally {
  $global:handoffTest_writerPath = $null
  $global:handoffTest_writerLocked = $false
  $global:handoffTest_leasePath = $null
  if ($global:handoffTest_writer) { $global:handoffTest_writer.Dispose() }
}
