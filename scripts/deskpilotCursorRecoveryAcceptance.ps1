param(
  [Parameter(Mandatory=$true)][int]$HostPid,
  [Parameter(Mandatory=$true)][string]$ExpectedHostPath,
  [string]$CdpPort = "9333",
  [string]$EvidencePath = "audit/dp-m07-current.json"
)

$ErrorActionPreference = "Stop"
$desktopRoot = Split-Path -Parent $PSScriptRoot
$sidecarPath = [IO.Path]::GetFullPath((Join-Path $desktopRoot "services/deskpilot/deskpilot.exe"))
$resolvedEvidence = [IO.Path]::GetFullPath((Join-Path $desktopRoot $EvidencePath))

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CursorRecoveryAcceptance {
  [StructLayout(LayoutKind.Sequential)] public struct ICONINFO { public bool icon; public int x; public int y; public IntPtr mask; public IntPtr color; }
  [DllImport("user32.dll", EntryPoint="LoadCursorW", CharSet=CharSet.Unicode)] public static extern IntPtr LoadCursor(IntPtr instance, int id);
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr cursor, out ICONINFO info);
  [DllImport("user32.dll")] public static extern bool SystemParametersInfo(uint action, uint param, IntPtr data, uint flags);
  [DllImport("gdi32.dll")] public static extern int GetBitmapBits(IntPtr bitmap, int count, byte[] bits);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr value);
}
"@
function Read-CursorSet {
  $rows = @()
  foreach ($id in 32512,32513,32514,32515,32516,32640,32641,32642,32643,32644,32645,32646,32648,32649,32650,32651) {
    $cursor = [CursorRecoveryAcceptance]::LoadCursor([IntPtr]::Zero, $id)
    if ($cursor -eq [IntPtr]::Zero) { continue }
    $info = New-Object CursorRecoveryAcceptance+ICONINFO
    if (-not [CursorRecoveryAcceptance]::GetIconInfo($cursor, [ref]$info)) { throw "GetIconInfo failed: $id" }
    $mask = New-Object byte[] 256
    $color = New-Object byte[] 256
    if ($info.mask -ne [IntPtr]::Zero) { [CursorRecoveryAcceptance]::GetBitmapBits($info.mask, 256, $mask) | Out-Null }
    if ($info.color -ne [IntPtr]::Zero) { [CursorRecoveryAcceptance]::GetBitmapBits($info.color, 256, $color) | Out-Null }
    if ($info.mask -ne [IntPtr]::Zero) { [CursorRecoveryAcceptance]::DeleteObject($info.mask) | Out-Null }
    if ($info.color -ne [IntPtr]::Zero) { [CursorRecoveryAcceptance]::DeleteObject($info.color) | Out-Null }
    $transparent = (@($mask[0..127] | Where-Object { $_ -ne 255 }).Count -eq 0) -and (@($color[0..127] | Where-Object { $_ -ne 0 }).Count -eq 0)
    $rows += [pscustomobject]@{ Id=$id; Bits=[BitConverter]::ToString($mask + $color); Transparent=$transparent }
  }
  return $rows
}
function Test-SameCursorSet($left, $right) {
  if ($left.Count -ne $right.Count) { return $false }
  for ($index = 0; $index -lt $left.Count; $index += 1) {
    if ($left[$index].Id -ne $right[$index].Id -or $left[$index].Bits -ne $right[$index].Bits) { return $false }
  }
  return $true
}

$evidence = [ordered]@{ schemaVersion=1; scenario="DP-M-07 host force kill"; hostPid=$HostPid; passed=$false }
try {
  $hostProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$HostPid"
  if (-not $hostProcess) { throw "Host process not found: $HostPid" }
  if ([IO.Path]::GetFullPath($hostProcess.ExecutablePath) -ne [IO.Path]::GetFullPath($ExpectedHostPath)) {
    throw "Refusing to kill unexpected host: $($hostProcess.ExecutablePath)"
  }
  $before = Read-CursorSet
  $evidence.beforeTransparentIds = @($before | Where-Object { $_.Transparent } | ForEach-Object { $_.Id })
  $env:AAW_CDP_PORT = $CdpPort
  Push-Location $desktopRoot
  try {
    & npx tsx scripts/deskpilotOverlayAcceptance.ts show | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Unable to activate overlay: $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
  Start-Sleep -Milliseconds 300
  $active = Read-CursorSet
  $evidence.activeAllTransparent = (@($active | Where-Object { -not $_.Transparent }).Count -eq 0)
  $killedAt = [DateTime]::UtcNow
  Stop-Process -Id $HostPid -Force
  Start-Sleep -Seconds 1
  $after = Read-CursorSet
  $evidence.afterMatchesBefore = (Test-SameCursorSet $before $after)
  $evidence.afterRemainingTransparentIds = @($after | Where-Object { $_.Transparent } | ForEach-Object { $_.Id })
  $evidence.recoveryObservedMs = [Math]::Round(([DateTime]::UtcNow - $killedAt).TotalMilliseconds, 3)
  $evidence.passed = ($evidence.activeAllTransparent -and $evidence.afterMatchesBefore)
  if (-not $evidence.passed) { throw "Host force kill left system cursors unrestored" }
} catch {
  $evidence.failure = $_.Exception.Message
  throw
} finally {
  [CursorRecoveryAcceptance]::SystemParametersInfo(0x57, 0, [IntPtr]::Zero, 0) | Out-Null
  Get-CimInstance Win32_Process -Filter "Name='deskpilot.exe'" |
    Where-Object { $_.ExecutablePath -eq $sidecarPath } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $evidence.manualFallbackExecuted = $true
  $evidence | ConvertTo-Json -Depth 4 | Set-Content -Path $resolvedEvidence -Encoding utf8
}
$evidence | ConvertTo-Json -Depth 4 -Compress
