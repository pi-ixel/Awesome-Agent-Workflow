param(
  [int]$ParentPid,
  [string]$Installer,
  [string]$Destination,
  [string]$Executable,
  [string]$Ready,
  [string]$Log,
  [string]$ExpectedSha256,
  [string]$TargetVersion,
  [switch]$Delta,
  [string]$RecoverId,
  [switch]$InstalledShell
)
$ErrorActionPreference = 'Stop'
function Write-UpdateLog([string]$Message) {
  Add-Content -LiteralPath $Log -Value "$(Get-Date -Format o) $Message" -Encoding UTF8
}

function Get-InstallerSha256([string]$Path = $Installer) {
  # The updater can inherit a PowerShell module path from a different host.
  $sha256 = [Security.Cryptography.SHA256]::Create()
  try {
    $stream = [IO.File]::OpenRead($Path)
    try {
      return [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '')
    } finally {
      $stream.Dispose()
    }
  } finally {
    $sha256.Dispose()
  }
}

function Show-UpdateFailure([string]$Failure) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $form = New-Object Windows.Forms.Form
  $form.Text = 'AAW Desktop 更新'
  $form.ClientSize = New-Object Drawing.Size(520, 246)
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.BackColor = [Drawing.Color]::FromArgb(24,24,24)
  $form.ForeColor = [Drawing.Color]::FromArgb(245,245,245)
  $form.Font = New-Object Drawing.Font('Microsoft YaHei UI', 10)
  $form.Tag = 'Close'
  try { $form.Icon = [Drawing.Icon]::ExtractAssociatedIcon($Installer) } catch {}
  $heading = New-Object Windows.Forms.Label
  $heading.Text = '更新未完成'
  $heading.Font = New-Object Drawing.Font('Microsoft YaHei UI', 16, [Drawing.FontStyle]::Bold)
  $heading.ForeColor = [Drawing.Color]::FromArgb(239,178,169)
  $heading.SetBounds(24,24,472,36)
  $form.Controls.Add($heading)
  $description = New-Object Windows.Forms.Label
  $description.Text = "请重试，或打开日志查看原因。`n$Failure"
  $description.SetBounds(24,76,472,95)
  $description.ForeColor = [Drawing.Color]::FromArgb(181,181,181)
  $form.Controls.Add($description)
  $logs = New-Object Windows.Forms.Button
  $logs.Text = '查看日志'
  $logs.FlatStyle = 'Flat'
  $logs.SetBounds(24,194,100,32)
  $logs.Add_Click({ Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $Log + '"') })
  $form.Controls.Add($logs)
  $close = New-Object Windows.Forms.Button
  $close.Text = '关闭'
  $close.FlatStyle = 'Flat'
  $close.SetBounds(280,194,100,32)
  $close.Add_Click({ $form.Close() })
  $form.Controls.Add($close)
  $retry = New-Object Windows.Forms.Button
  $retry.Text = '重试'
  $retry.FlatStyle = 'Flat'
  $retry.UseVisualStyleBackColor = $false
  $retry.BackColor = [Drawing.Color]::FromArgb(245,245,245)
  $retry.ForeColor = [Drawing.Color]::FromArgb(23,23,23)
  $retry.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(245,245,245)
  $retry.FlatAppearance.MouseOverBackColor = [Drawing.Color]::White
  $retry.FlatAppearance.MouseDownBackColor = [Drawing.Color]::FromArgb(220,220,220)
  $retry.SetBounds(392,194,104,32)
  $retry.Add_Click({ $form.Tag = 'Retry'; $form.Close() })
  $form.Controls.Add($retry)
  foreach ($button in @($logs, $close)) {
    $button.UseVisualStyleBackColor = $false
    $button.BackColor = [Drawing.Color]::FromArgb(34,34,34)
    $button.ForeColor = [Drawing.Color]::FromArgb(245,245,245)
    $button.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(60,60,60)
    $button.FlatAppearance.MouseOverBackColor = [Drawing.Color]::FromArgb(48,48,48)
    $button.FlatAppearance.MouseDownBackColor = [Drawing.Color]::FromArgb(60,60,60)
  }
  $form.AcceptButton = $retry
  $form.CancelButton = $close
  $null = $form.ShowDialog()
  $result = $form.Tag
  $form.Dispose()
  return $result
}


# 仅备份安装器管理的文件，不扫描用户工作区。增量安装不写四个大资源。

# Only snapshot values written by the current-user NSIS installer.
$uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\AAW Desktop'
$verb = 'Software\Classes\Directory\shell\AAWDesktop.OpenProject'
$keys = @{
  $uninstall = @('DisplayVersion','DisplayName','DisplayIcon','Publisher','MainBinaryName','InstallLocation','UninstallString','NoModify','NoRepair','EstimatedSize','URLInfoAbout','URLUpdateInfo','HelpLink')
  'Software\aaw\AAW Desktop' = @('','Installer Language')
  $verb = @('','Icon','MultiSelectModel')
  "$verb\command" = @('')
}
$links = @(
  (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'AAW Desktop.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'AAW Desktop.lnk')
)
function Save-Shell($root) {
  $registry = @{}
  foreach ($path in $keys.Keys) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($path)
    $values = @{}
    if ($key) {
      try {
        foreach ($name in $keys[$path]) {
          if ($key.GetValueNames() -contains $name) {
            $values[$name] = @{ value=$key.GetValue($name); type=$key.GetValueKind($name).ToString() }
          }
        }
      } finally { $key.Dispose() }
    }
    $registry[$path] = $values
  }
  $shortcuts = @{}
  foreach ($file in $links) {
    if ([IO.File]::Exists($file)) { $shortcuts[$file] = [IO.File]::ReadAllBytes($file) }
  }
  @{ registry=$registry; shortcuts=$shortcuts } | Export-Clixml -LiteralPath "$root.shell" -Depth 8
}
function Restore-Shell($root) {
  $state = Import-Clixml -LiteralPath "$root.shell"
  foreach ($path in $keys.Keys) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($path)
    try {
      foreach ($name in $keys[$path]) {
        $old = $state.registry[$path][$name]
        if ($null -eq $old) { $key.DeleteValue($name,$false) }
        else { $key.SetValue($name,$old.value,[Microsoft.Win32.RegistryValueKind]$old.type) }
      }
    } finally { $key.Dispose() }
  }
  foreach ($file in $links) {
    if ($state.shortcuts.ContainsKey($file)) { [IO.File]::WriteAllBytes($file,$state.shortcuts[$file]) }
    elseif ([IO.File]::Exists($file)) {
      $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
      if ($shortcut.TargetPath -eq $Executable) { [IO.File]::Delete($file) }
    }
  }
}
function Rescue-Link($root) {
  Join-Path ([Environment]::GetFolderPath('Programs')) "AAW Desktop 恢复更新 $([IO.Path]::GetFileName($root).Substring(0,8)).lnk"
}
function New-RescueLink($root) {
  $id = [IO.Path]::GetFileName($root)
  $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Rescue-Link $root))
  $link.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $link.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""$PSCommandPath"" -RecoverId $id -Destination ""$Destination"" -Executable ""$Executable"" -Ready ""$root.ready"" -Log ""$Log"""
  $link.Save()
}
function Complete-Transaction($root) {
  # The caller has already committed. Cleanup failures cannot trigger rollback.
  try {
    if ([IO.File]::Exists("$root.pending")) { [IO.File]::Move("$root.pending","$root.committed") }
    if ([IO.File]::Exists("$root.shell")) { [IO.File]::Delete((Rescue-Link $root)) }
    foreach ($suffix in 'launched','ok','setup','shell','ready') { [IO.File]::Delete("$root.$suffix") }
    if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root,$true) }
    [IO.File]::Delete("$root.committed")
  } catch { Write-UpdateLog 'Backup cleanup deferred.' }
}

function Save-Application {
  $root = Join-Path ([IO.Path]::GetDirectoryName($Ready)) ([guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($root)
  $hashes = [Collections.Generic.List[string]]::new()
  $pending = [Collections.Generic.Queue[string]]::new()
  foreach ($name in @('desktop.exe','uninstall.exe','voice-input','workflow-engine','ops-sidecar','presentation','agent-browser','bin')) {
    $pending.Enqueue($name)
  }
  while ($pending.Count) {
    $name = $pending.Dequeue()
    $path = Join-Path $Destination $name
    if (!(Test-Path -LiteralPath $path)) { continue }
    $item = Get-Item -LiteralPath $path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "安装目录包含链接，已中止安装。" }
    if ($item.PSIsContainer) {
      foreach ($entry in $item.EnumerateFileSystemInfos()) { $pending.Enqueue((Join-Path $name $entry.Name)) }
      continue
    }
    if ($Delta -and $name -in @('voice-input\senseready\model.int8.onnx','voice-input\senseready\tokens.txt','voice-input\onnxruntime.dll','voice-input\sherpa-onnx-c-api.dll')) { continue }
    $copy = Join-Path $root $name
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($copy))
    [IO.File]::Copy($path,$copy)
    $hashes.Add("$(Get-InstallerSha256 $copy) $name")
  }
  if (![IO.File]::Exists((Join-Path $root 'desktop.exe'))) { throw '无法备份旧版本。' }
  if ($InstalledShell) {
    Save-Shell $root
    $hashes.Add("$(Get-InstallerSha256 "$root.shell") @shell")
    New-RescueLink $root
  }
  [IO.File]::WriteAllLines("$root.stage", [string[]](@($Destination,$TargetVersion,$ExpectedSha256,[int]$Delta.IsPresent) + $hashes.ToArray()))
  [IO.File]::Move("$root.stage","$root.pending")
  return $root
}

function Assert-ManagedPath($file) {
  $path = [IO.Path]::GetFullPath($file)
  $base = [IO.Path]::GetFullPath($Destination).TrimEnd('\')
  if (!$path.StartsWith("$base\",[StringComparison]::OrdinalIgnoreCase)) { throw '恢复目标越界。' }
  while ($path -and $path -ne $base) {
    if ((Test-Path -LiteralPath $path) -and ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) {
      throw '恢复目标包含重解析点。'
    }
    $path = [IO.Path]::GetDirectoryName($path)
  }
}

function Restore-Application($root) {
  # 仅移除旧版本原本不存在的受管程序。不能删除用户文件或沿重解析点写入。
  $managed = @('voice-input\aaw-voice.exe','presentation\aaw-slides.exe','agent-browser\agent-browser.exe','ops-sidecar\ops-sidecar.exe','workflow-engine\question-tracker.exe','workflow-engine\workflow_service.exe','bin\aaw.exe')
  if (!$Delta) { $managed += @('voice-input\onnxruntime.dll','voice-input\sherpa-onnx-c-api.dll','voice-input\senseready\model.int8.onnx','voice-input\senseready\tokens.txt') }
  foreach ($name in $managed) {
    $target = Join-Path $Destination $name
    if ([IO.File]::Exists((Join-Path $root $name)) -or ![IO.File]::Exists($target)) { continue }
    Assert-ManagedPath $target
    [IO.File]::Delete($target)
  }
  foreach ($file in [IO.Directory]::EnumerateFiles($root,'*','AllDirectories')) {
    $target = Join-Path $Destination $file.Substring($root.Length+1)
    Assert-ManagedPath $target
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
    # 预检可能因文件被占用而停止。内容未变时不用再次请求替换权限。
    if ([IO.File]::Exists($target)) {
      $currentHash = $null
      try {
        if ([IO.FileInfo]::new($target).Length -eq [IO.FileInfo]::new($file).Length) {
          $currentHash = Get-InstallerSha256 $target
        }
      } catch [IO.IOException], [UnauthorizedAccessException] {
        # 无法读取不一定禁止替换，继续尝试原有的还原流程。
      }
      if ($currentHash -and $currentHash -eq (Get-InstallerSha256 $file)) { continue }
    }
    $staged = "$target.$([guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::Copy($file,$staged)
    if ([IO.File]::Exists($target)) {
      [IO.File]::Replace($staged,$target,"$staged.previous")
      [IO.File]::Delete("$staged.previous")
    } else { [IO.File]::Move($staged,$target) }
  }
  if ($InstalledShell) { Restore-Shell $root }
  [IO.File]::WriteAllText((Join-Path ([IO.Path]::GetDirectoryName($Ready)) 'failed-version'),$TargetVersion)
  Write-UpdateLog 'Previous application files restored.'
}


# The exclusive handle is released by Windows even when the helper is killed.
$cache = [IO.Path]::GetDirectoryName($Ready)
$lease = [IO.File]::Open((Join-Path $cache 'install.lock'),'OpenOrCreate','ReadWrite','None')
if ($RecoverId) {
  try {
    if ($RecoverId -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid transaction' }
    $root = Join-Path $cache $RecoverId
    $record = [IO.File]::ReadAllLines("$root.pending")
    if ($record.Length -lt 5 -or $record[0] -ne $Destination -or
        $record[1] -notmatch '^\d+\.\d+\.\d+$' -or $record[2] -notmatch '^[a-f0-9]{64}$' -or
        $record[3] -notmatch '^[01]$') { throw 'Invalid update record' }
    $TargetVersion = $record[1]
    $Delta = $record[3] -eq '1'
    $confirmed = $false
    if ([IO.File]::Exists("$root.launched") -and [IO.File]::Exists("$root.ok")) {
      $launched = [IO.File]::ReadAllText("$root.launched")
      $confirmed = $launched -match '^[1-9]\d*$' -and [IO.File]::ReadAllText("$root.ok") -ceq "$TargetVersion/$launched"
    }
    if (!$confirmed) {
      if ([IO.File]::Exists("$root.setup")) {
        $installerId = [int][IO.File]::ReadAllText("$root.setup")
        $running = Get-Process -Id $installerId -ErrorAction SilentlyContinue
        if ($running -and !$running.WaitForExit(60000)) { throw 'Installer still running' }
      }
      if (![IO.File]::Exists((Join-Path $root 'desktop.exe'))) { throw 'Missing backup' }
      $expected = @{}
      foreach ($line in $record[4..($record.Length-1)]) {
        if ($line -notmatch '^([a-f0-9]{64}) (.+)$' -or $expected.ContainsKey($Matches[2])) { throw 'Invalid backup inventory' }
        $expected[$Matches[2]] = $Matches[1]
      }
      if ($expected.ContainsKey('@shell')) {
        if ($expected['@shell'] -ne (Get-InstallerSha256 "$root.shell")) { throw 'Damaged shell snapshot' }
        $InstalledShell = $true
        $expected.Remove('@shell')
      }
      $queue = [Collections.Generic.Queue[string]]::new()
      $queue.Enqueue($root)
      while ($queue.Count) {
        $item = Get-Item -LiteralPath $queue.Dequeue() -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe backup link' }
        if ($item.PSIsContainer) {
          foreach ($entry in $item.EnumerateFileSystemInfos()) { $queue.Enqueue($entry.FullName) }
        } else {
          $relative = $item.FullName.Substring($root.Length+1)
          if ($relative -notmatch '^(desktop\.exe$|uninstall\.exe$|(voice-input|workflow-engine|ops-sidecar|presentation|agent-browser|bin)\\)') { throw 'Unexpected backup file' }
          Assert-ManagedPath (Join-Path $Destination $relative)
          if ($expected[$relative] -ne (Get-InstallerSha256 $item.FullName)) { throw 'Damaged backup' }
          $expected.Remove($relative)
        }
      }
      if ($expected.Count) { throw 'Incomplete backup' }
    }
    $parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
    [IO.File]::WriteAllText($Ready, 'ready')
    if ($ParentPid -and $parent -and !$parent.WaitForExit(60000)) { throw 'Desktop still running' }
    if (!$confirmed) { Restore-Application $root }
    [IO.File]::Move("$root.pending","$root.committed")
    Write-UpdateLog "Recovered interrupted transaction $RecoverId confirmed=$confirmed"
    if ($Executable) { Start-Process -FilePath $Executable -WorkingDirectory $Destination }
    Complete-Transaction $root
  } finally {
    $lease.Dispose()
  }
  return
}

$backup = $null
$parentProcess = $null
$installed = $false
$started = $null
try {
  $parentProcess = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue
  if ($parentProcess) { $null = $parentProcess.Handle }
  Write-UpdateLog 'Update helper ready; waiting for Desktop to exit.'
  [IO.File]::WriteAllText($Ready, 'ready')
  while ($true) {
    try {
      if ($parentProcess -and -not $parentProcess.WaitForExit(60000)) {
        throw '应用尚未退出，未开始安装。请关闭应用后重试。'
      }
      if (!$installed) {
        if ($ExpectedSha256 -notmatch '^[a-fA-F0-9]{64}$' -or
          (Get-InstallerSha256) -ne $ExpectedSha256) {
          throw '安装包校验失败，请重新下载更新。'
        }
        # /D must be last and unquoted. The helper alone owns restart (no /R).
        if ($TargetVersion) { $backup = Save-Application }
        Write-UpdateLog 'Starting verified installer.'
        $setup = Start-Process -FilePath $Installer -ArgumentList "/P /UPDATE /D=$Destination" -PassThru
        if ($backup -and $setup.Id) { [IO.File]::WriteAllText("$backup.setup",[string]$setup.Id) }
        $setup.WaitForExit()
        if ($backup) { [IO.File]::Delete("$backup.setup") }
        Write-UpdateLog "Installer exit code: $($setup.ExitCode)"
        if ($setup.ExitCode -ne 0) { throw "安装未完成（退出码 $($setup.ExitCode)）。" }
        $installed = $true
      }
      if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) {
        $installed = $false
        throw '未找到安装后的程序，请重试安装。'
      }
      if (!$started -or $started.HasExited) {
        if ($backup) { $env:AAW_UPDATE_TRANSACTION = [IO.Path]::GetFileName($backup) }
        $started = Start-Process -FilePath $Executable -WorkingDirectory $Destination -PassThru
      }
      if ($backup) { [IO.File]::WriteAllText("$backup.launched",[string]$started.Id) }
      if (-not $started.WaitForInputIdle(30000)) { throw '安装已完成，但应用启动超时。' }
      $started.Refresh()
      if ($started.HasExited) { throw '安装已完成，但应用启动后退出。' }
      if ($backup) {
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        while (![IO.File]::Exists("$backup.ok")) {
          if ($started.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw '新版本启动未确认。' }
          Start-Sleep -Milliseconds 250
        }
        if ([IO.File]::ReadAllText("$backup.ok") -ne "$TargetVersion/$($started.Id)") { throw '新版本启动标识不匹配。' }
        $committed = $backup
        $backup = $null
        Complete-Transaction $committed
      }
      Write-UpdateLog "Desktop started; process $($started.Id) is accepting input."
      break
    } catch {
      $failure = $_.Exception.Message
      Write-UpdateLog "FAILED: $failure"
      if ($backup) {
        if ($started -and !$started.HasExited) { $started.Kill(); $started.WaitForExit() }
        Restore-Application $backup
        [IO.File]::Move("$backup.pending","$backup.committed")
        Complete-Transaction $backup
        $backup = $null
        $installed = $false
        $started = $null
        $env:AAW_UPDATE_TRANSACTION = $null
        if ((Show-UpdateFailure $failure) -ne 'Retry') {
          Start-Process -FilePath $Executable -WorkingDirectory $Destination
          break
        }
        continue
      }
      if ((Show-UpdateFailure $failure) -ne 'Retry') { break }
    }
  }
} catch {
  $failure = $_.Exception.Message
  Write-UpdateLog "FAILED: $failure"
  # Restore access to the old application when the installer failed before replacing it.
  if (!$backup -and (!$parentProcess -or $parentProcess.HasExited) -and (Test-Path -LiteralPath $Executable -PathType Leaf)) {
    Start-Process -FilePath $Executable -WorkingDirectory $Destination
  }
  # 回滚没做完时不能当作旧版可用。重试交给应用启动时的恢复接着做，它要先拿到安装锁。
  if ((Show-UpdateFailure $failure) -eq 'Retry' -and $backup) {
    $lease.Dispose()
    Start-Process -FilePath $Executable -WorkingDirectory $Destination
  }
  exit 1
} finally {
  $lease.Dispose()
  if (Test-Path -LiteralPath $Ready) { Remove-Item -LiteralPath $Ready -Force }
}
