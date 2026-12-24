param(
  [Parameter(Mandatory=$true)][ValidateSet('click','type','wheel','focus','origin','cursor','inspect','capsule-shot','classes')][string]$Action,
  [int]$X = 0,
  [int]$Y = 0,
  [int]$Delta = 0,
  [string]$Text = '',
  [string]$ProcessName = 'desktop'
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AawNativeInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT {
    public uint type;
    public DATA data;
  }
  [StructLayout(LayoutKind.Explicit)] public struct DATA {
    [FieldOffset(0)] public MOUSEINPUT mouse;
    [FieldOffset(0)] public KEYBDINPUT keyboard;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint flags; public uint time; public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort vk; public ushort scan; public uint flags; public uint time; public UIntPtr extra;
  }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, System.Text.StringBuilder name, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SetActiveWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string windowName);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@

function Send-Mouse([uint32]$flags, [uint32]$data = 0) {
  [AawNativeInput]::mouse_event($flags, 0, 0, $data, [UIntPtr]::Zero)
}

function Send-Key([uint16]$scan, [bool]$keyUp) {
  $input = New-Object AawNativeInput+INPUT
  $input.type = 1
  $input.data.keyboard.scan = $scan
  $input.data.keyboard.flags = 0x0004 -bor $(if ($keyUp) { 0x0002 } else { 0 })
  $sent = [AawNativeInput]::SendInput(1, @($input), [Runtime.InteropServices.Marshal]::SizeOf($input))
  if ($sent -ne 1) { throw "SEND_INPUT_KEY_FAILED:$sent" }
}

function Get-AawWindowHandle($process) {
  $handle = [AawNativeInput]::FindWindow($null, 'Tauri App')
  if ($handle -eq 0) { return $process.MainWindowHandle }
  return $handle
}

switch ($Action) {
  'focus' {
    $process = Get-Process -Name $ProcessName -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
    if (-not $process) { throw 'AAW_WINDOW_NOT_FOUND' }
    $handle = Get-AawWindowHandle $process
    [void][AawNativeInput]::ShowWindow($handle, 9)
    $positionResult = [AawNativeInput]::SetWindowPos($handle, [IntPtr]::new(-1), 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0010)
    Write-Output "SetWindowPos=$positionResult"
    [void][AawNativeInput]::BringWindowToTop($handle)
    [void][AawNativeInput]::SetActiveWindow($handle)
    [void][AawNativeInput]::SwitchToThisWindow($handle, $true)
    $foregroundResult = [AawNativeInput]::SetForegroundWindow($handle)
    Write-Output "SetForegroundWindow=$foregroundResult"
    if ([AawNativeInput]::GetForegroundWindow() -ne $handle) {
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.SendKeys]::SendWait('%{TAB}')
    }
    Start-Sleep -Milliseconds 200
    Write-Output $handle
  }
  'origin' {
    $process = Get-Process -Name $ProcessName -ErrorAction Stop | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
    if (-not $process) { throw 'AAW_WINDOW_NOT_FOUND' }
    $handle = Get-AawWindowHandle $process
    $point = New-Object AawNativeInput+POINT
    $rect = New-Object AawNativeInput+RECT
    if (-not [AawNativeInput]::GetClientRect($handle, [ref]$rect)) { throw 'CLIENT_RECT_FAILED' }
    if (-not [AawNativeInput]::ClientToScreen($handle, [ref]$point)) { throw 'CLIENT_ORIGIN_FAILED' }
    @{ x = $point.X; y = $point.Y; dpi = [AawNativeInput]::GetDpiForWindow($handle) } | ConvertTo-Json -Compress
  }
  'cursor' {
    $point = New-Object AawNativeInput+POINT
    if (-not [AawNativeInput]::GetCursorPos([ref]$point)) { throw 'GET_CURSOR_FAILED' }
    @{ x = $point.X; y = $point.Y } | ConvertTo-Json -Compress
  }
  'classes' {
    $items = @()
    $callback = [AawNativeInput+EnumWindowsProc]{
      param($hwnd, $lParam)
      $name = New-Object System.Text.StringBuilder 256
      [void][AawNativeInput]::GetClassName($hwnd, $name, $name.Capacity)
      if ($name.ToString() -match 'AAW|Browser|Agent') {
        $script:items += @{ hwnd = $hwnd.ToInt64(); class = $name.ToString() }
      }
      return $true
    }
    [void][AawNativeInput]::EnumWindows($callback, [IntPtr]::Zero)
    $items | ConvertTo-Json -Compress
  }
  'capsule-shot' {
    $handle = 0
    for ($attempt = 0; $attempt -lt 20 -and $handle -eq 0; $attempt++) {
      $script:items = @()
      $callback = [AawNativeInput+EnumWindowsProc]{
        param($hwnd, $lParam)
        $name = New-Object System.Text.StringBuilder 256
        [void][AawNativeInput]::GetClassName($hwnd, $name, $name.Capacity)
        if ($name.ToString() -eq 'AAWBrowserAgentGlass') {
          $script:items += $hwnd
        }
        return $true
      }
      [void][AawNativeInput]::EnumWindows($callback, [IntPtr]::Zero)
      if ($items.Count -gt 0) { $handle = $items[-1] }
      if ($handle -eq 0) { Start-Sleep -Milliseconds 500 }
    }
    if ($handle -eq 0) { throw 'CAPSULE_NOT_FOUND' }
    if (-not [AawNativeInput]::IsWindowVisible($handle)) { throw 'CAPSULE_NOT_VISIBLE' }
    $rect = New-Object AawNativeInput+RECT
    if (-not [AawNativeInput]::GetWindowRect($handle, [ref]$rect)) { throw 'WINDOW_RECT_FAILED' }
    $width = $rect.Right - $rect.Left
    $height = $rect.Bottom - $rect.Top
    Add-Type -AssemblyName System.Drawing
    $bitmap = New-Object System.Drawing.Bitmap $width, $height
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    try {
      $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bitmap.Size)
      $path = 'C:\code\workspace\Awesome-Agent-Workflow\audit\shots\041-capsule-screen.png'
      $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
      Write-Output $path
    } finally {
      $graphics.Dispose()
      $bitmap.Dispose()
    }
  }
  'inspect' {
    $point = New-Object AawNativeInput+POINT
    $point.X = $X; $point.Y = $Y
    $hwnd = [AawNativeInput]::WindowFromPoint($point)
    $name = New-Object System.Text.StringBuilder 256
    [void][AawNativeInput]::GetClassName($hwnd, $name, $name.Capacity)
    $pidValue = 0
    [void][AawNativeInput]::GetWindowThreadProcessId($hwnd, [ref]$pidValue)
    $process = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
    @{ hwnd = $hwnd.ToInt64(); class = $name.ToString(); pid = $pidValue; process = $process.ProcessName } | ConvertTo-Json -Compress
  }
  'click' {
    if (-not [AawNativeInput]::SetCursorPos($X, $Y)) { throw 'SET_CURSOR_FAILED' }
    Send-Mouse 0x0001
    Start-Sleep -Milliseconds 60
    Send-Mouse 0x0002
    Start-Sleep -Milliseconds 50
    Send-Mouse 0x0004
    Start-Sleep -Milliseconds 120
  }
  'type' {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.SendKeys]::SendWait($Text)
    Start-Sleep -Milliseconds 120
  }
  'wheel' {
    if (-not [AawNativeInput]::SetCursorPos($X, $Y)) { throw 'SET_CURSOR_FAILED' }
    Start-Sleep -Milliseconds 60
    if ($Delta -lt 0) { $wheelData = [uint32]([int64]$Delta + 4294967296) } else { $wheelData = [uint32]$Delta }
    Send-Mouse 0x0800 $wheelData
    Start-Sleep -Milliseconds 150
  }
}
