# Exercise the actual rollback functions with a private HKCU subtree and disposable shortcuts.
$ErrorActionPreference='Stop'
$base = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($base)
$prefix = "Software\AAW-010-test-$([guid]::NewGuid().ToString('N'))"
$body = Get-Content "$PSScriptRoot/../src-tauri/src/update_handoff.ps1" -Raw -Encoding utf8
$body = $body.Replace('Software\',"$prefix\").Replace("[Environment]::GetFolderPath('DesktopDirectory')",'$base').Replace("[Environment]::GetFolderPath('Programs')",'$base')
$recovery = Join-Path $base 'rescue.ps1'
$cut = $body.IndexOf('# The exclusive handle')
$child = $body.Substring(0,$cut) + 'function Start-Process {param($FilePath,$WorkingDirectory) [IO.File]::WriteAllText("$base/restarted",$FilePath)}' + [Environment]::NewLine + $body.Substring($cut)
$child = $child.Replace("$([char]36)ErrorActionPreference = 'Stop'","$([char]36)base = $([char]36)PSScriptRoot; $([char]36)ErrorActionPreference = 'Stop'")
[IO.File]::WriteAllText($recovery,$child,[Text.UTF8Encoding]::new($true))
$body = $body.Substring(0,$cut).Replace('$PSCommandPath','$recovery')
$script = Join-Path $base 'fixture.ps1'
[IO.File]::WriteAllText($script,$body,[Text.UTF8Encoding]::new($true))
$Ready = Join-Path $base 'fixture.ready'
$app = Join-Path $base 'app'
[void][IO.Directory]::CreateDirectory($app)
$exe = Join-Path $app 'desktop.exe'
[IO.File]::WriteAllText($exe,'old')
try {
  . $script -Destination $app -Executable $exe -Ready $Ready -Log (Join-Path $base 'log') -TargetVersion '1.2.3' -ExpectedSha256 ('a'*64) -InstalledShell
  if (!$uninstall.StartsWith($prefix) -or !$links[0].StartsWith($base)) {throw 'fixture isolation failed'}
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($uninstall)
  $key.SetValue('DisplayVersion','1.2.2')
  [IO.File]::WriteAllText($links[0],'old link')
  $root = Save-Application
  if (!(Test-Path -LiteralPath (Rescue-Link $root))) { throw 'missing rescue link' }
  $key.SetValue('DisplayVersion','1.2.3')
  [IO.File]::WriteAllText($links[0],'new link')
  [IO.File]::Delete($exe)
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Rescue-Link $root))
  if (!$shortcut.Arguments.Contains($recovery)) {throw 'wrong rescue script'}
  $child = Start-Process -FilePath $shortcut.TargetPath -ArgumentList $shortcut.Arguments -WindowStyle Hidden -PassThru -Wait
  if ($child.ExitCode -or !(Test-Path -LiteralPath "$base/restarted")) {throw 'standalone recovery failed'}
  if ($key.GetValue('DisplayVersion') -ne '1.2.2' -or [IO.File]::ReadAllText($links[0]) -ne 'old link' -or [IO.File]::ReadAllText($exe) -ne 'old') {throw 'rollback incomplete'}
  if (Test-Path -LiteralPath (Rescue-Link $root)) { throw 'rescue link remains' }
  'PASS: isolated registry, shortcuts and missing executable'
} finally {
  if ($key) { $key.Dispose() }
  [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($prefix,$false)
  if ($base -match '\\[a-f0-9]{32}$') { [IO.Directory]::Delete($base,$true) }
}
