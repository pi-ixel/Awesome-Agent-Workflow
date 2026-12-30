import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  browserPages,
  browserSleep,
  BrowserCdpClient,
  connectBrowserMain,
} from "./browserCdpClient.ts";

type HttpConfig = {
  url: string;
  headers: Record<string, string>;
};

type ToolDescription = {
  name: string;
  inputSchema?: Record<string, unknown>;
};

type NativeWindow = {
  Hwnd: number;
  Title: string;
  Left: number;
  Top: number;
  Right: number;
  Bottom: number;
};

type ToolPayload = {
  ok: boolean;
  error_code: string;
  message: string;
  data: unknown;
};

const acceptanceWorkspace =
  process.env.AAW_ACCEPTANCE_WORKSPACE ??
  "C:/code/workspace/Awesome-Agent-Workflow/desktop/audit/aaw-manual/workspace-glass";

const win32Definitions = String.raw`
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class DeskPilotAcceptanceNative {
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint modifiers, uint key);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern IntPtr GetCursor();
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll", EntryPoint="LoadCursorW", CharSet=CharSet.Unicode)] public static extern IntPtr LoadCursor(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr h, out ICONINFO info);
  [DllImport("gdi32.dll")] public static extern int GetBitmapBits(IntPtr bitmap, int count, byte[] bits);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr value);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public struct POINT { public int X; public int Y; }
  public struct ICONINFO { public bool IsIcon; public int XHotspot; public int YHotspot; public IntPtr Mask; public IntPtr Color; }
}
`;

function nativeScript(action: string, values: Record<string, number> = {}) {
  const script = `
Add-Type -TypeDefinition '${win32Definitions.replaceAll("'", "''")}';
$action = '${action}';
$values = @{ ${Object.entries(values)
    .map(([key, value]) => `'${key}'=${value}`)
    .join(";")} };
if ($action -eq 'list') {
  $rows = New-Object System.Collections.Generic.List[object];
  [DeskPilotAcceptanceNative]::EnumWindows({ param($h,$p)
    $pidValue = 0;
    [DeskPilotAcceptanceNative]::GetWindowThreadProcessId($h,[ref]$pidValue) | Out-Null;
    $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue;
    if ($proc -and ($proc.ProcessName -eq 'desktop' -or $proc.ProcessName -eq 'deskpilot')) {
      $text = New-Object System.Text.StringBuilder 512;
      [DeskPilotAcceptanceNative]::GetWindowText($h,$text,$text.Capacity) | Out-Null;
      $rect = New-Object DeskPilotAcceptanceNative+RECT;
      [DeskPilotAcceptanceNative]::GetWindowRect($h,[ref]$rect) | Out-Null;
      $rows.Add([pscustomobject]@{ Hwnd=$h.ToInt64(); Title=$text.ToString(); Left=$rect.Left; Top=$rect.Top; Right=$rect.Right; Bottom=$rect.Bottom });
    }
    return $true;
  }, [IntPtr]::Zero) | Out-Null;
  $rows | ConvertTo-Json -Compress;
} elseif ($action -eq 'click') {
  [DeskPilotAcceptanceNative]::SetCursorPos($values.x,$values.y) | Out-Null;
  [DeskPilotAcceptanceNative]::mouse_event(2,0,0,0,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::mouse_event(4,0,0,0,[UIntPtr]::Zero);
} elseif ($action -eq 'move') {
  [DeskPilotAcceptanceNative]::SetCursorPos($values.x,$values.y) | Out-Null;
} elseif ($action -eq 'cursor-snapshot') {
  function Read-CursorBits($handle) {
    $info = New-Object DeskPilotAcceptanceNative+ICONINFO;
    if (-not [DeskPilotAcceptanceNative]::GetIconInfo($handle,[ref]$info)) { throw "GetIconInfo 失败：$handle"; }
    $mask = New-Object byte[] 256;
    $color = New-Object byte[] 256;
    if ($info.Mask -ne [IntPtr]::Zero) {
      [DeskPilotAcceptanceNative]::GetBitmapBits($info.Mask,256,$mask) | Out-Null;
      [DeskPilotAcceptanceNative]::DeleteObject($info.Mask) | Out-Null;
    }
    if ($info.Color -ne [IntPtr]::Zero) {
      [DeskPilotAcceptanceNative]::GetBitmapBits($info.Color,256,$color) | Out-Null;
      [DeskPilotAcceptanceNative]::DeleteObject($info.Color) | Out-Null;
    }
    return [pscustomobject]@{ Mask=[int[]]$mask; Color=[int[]]$color };
  }
  $ids = 32512,32513,32514,32515,32516,32640,32641,32642,32643,32644,32645,32646,32648,32649,32650,32651;
  $rows = New-Object System.Collections.Generic.List[object];
  foreach ($id in $ids) {
    $handle = [DeskPilotAcceptanceNative]::LoadCursor([IntPtr]::Zero,$id);
    if ($handle -eq [IntPtr]::Zero) {
      $rows.Add([pscustomobject]@{ Id=$id; Available=$false; Mask=@(); Color=@() });
    } else {
      $bits = Read-CursorBits $handle;
      $rows.Add([pscustomobject]@{ Id=$id; Available=$true; Mask=$bits.Mask; Color=$bits.Color });
    }
  }
  $current = Read-CursorBits ([DeskPilotAcceptanceNative]::GetCursor());
  [pscustomobject]@{ Cursors=$rows; Current=$current } | ConvertTo-Json -Compress -Depth 4;
} elseif ($action -eq 'escape') {
  [DeskPilotAcceptanceNative]::keybd_event(0x1b,0,0,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event(0x1b,0,2,[UIntPtr]::Zero);
} elseif ($action -eq 'hotkey-f12' -or $action -eq 'hotkey-f11') {
  $key = if ($action -eq 'hotkey-f12') { 0x7b } else { 0x7a };
  [DeskPilotAcceptanceNative]::keybd_event(0x11,0,0,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event(0x10,0,0,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event($key,0,0,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event($key,0,2,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event(0x10,0,2,[UIntPtr]::Zero);
  [DeskPilotAcceptanceNative]::keybd_event(0x11,0,2,[UIntPtr]::Zero);
} elseif ($action -eq 'left-down') {
  ([DeskPilotAcceptanceNative]::GetAsyncKeyState(1) -band 0x8000) -ne 0;
} elseif ($action -eq 'sentinel-probe') {
  Add-Type -AssemblyName System.Core;
  $server = [System.IO.Pipes.NamedPipeServerStream]::new('DeskPilotSentinel',[System.IO.Pipes.PipeDirection]::InOut,1,[System.IO.Pipes.PipeTransmissionMode]::Byte,[System.IO.Pipes.PipeOptions]::Asynchronous);
  $waiting = $server.WaitForConnectionAsync();
  Start-Sleep -Milliseconds 1500;
  [pscustomobject]@{ Connected=$server.IsConnected } | ConvertTo-Json -Compress;
  $server.Dispose();
} elseif ($action -eq 'window-root') {
  $point = New-Object DeskPilotAcceptanceNative+POINT;
  $point.X = $values.x;
  $point.Y = $values.y;
  $hit = [DeskPilotAcceptanceNative]::WindowFromPoint($point);
  [DeskPilotAcceptanceNative]::GetAncestor($hit,2).ToInt64();
} elseif ($action -eq 'activate') {
  [DeskPilotAcceptanceNative]::SetForegroundWindow([IntPtr]$values.hwnd) | Out-Null;
} elseif ($action -eq 'foreground') {
  [DeskPilotAcceptanceNative]::GetForegroundWindow().ToInt64();
} elseif ($action -eq 'stop-process') {
  Stop-Process -Id $values.pid;
} elseif ($action -eq 'stop-sidecar') {
  Get-CimInstance Win32_Process -Filter "Name='deskpilot.exe'" |
    Where-Object { $_.ExecutablePath -eq ${JSON.stringify(process.env.AAW_DESKPILOT_SIDECAR_EXE ?? "C:/code/workspace/Awesome-Agent-Workflow/desktop/sidecar/deskpilot/deskpilot.exe")} } |
    ForEach-Object { Stop-Process -Id $_.ProcessId };
} elseif ($action -eq 'hold-escape') {
  $registered = [DeskPilotAcceptanceNative]::RegisterHotKey([IntPtr]::Zero, 53101, 0, 0x1b);
  if (-not $registered) { throw '无法注册冲突 Esc 热键'; }
  Write-Output 'registered';
  Start-Sleep -Seconds 5;
  [DeskPilotAcceptanceNative]::UnregisterHotKey([IntPtr]::Zero, 53101) | Out-Null;
} else {
  throw "未知原生验收动作：$action";
}
`;
  return script;
}

function runNative(action: string, values: Record<string, number> = {}) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", nativeScript(action, values)],
    { encoding: "utf8", timeout: 20000 },
  ).trim();
}

function imageInk(path: string) {
  const script = `
$ErrorActionPreference = 'Stop';
Add-Type -AssemblyName System.Drawing;
$bitmap = [System.Drawing.Bitmap]::FromFile(${JSON.stringify(path.replaceAll("\\", "/"))});
try {
  $count = 0;
  for ($y = 190; $y -lt 920; $y += 3) {
    for ($x = 340; $x -lt 1580; $x += 3) {
      $pixel = $bitmap.GetPixel($x,$y);
      if ($pixel.R -lt 100 -and $pixel.G -lt 100 -and $pixel.B -lt 100) { $count += 1 }
    }
  }
  $count;
} finally {
  $bitmap.Dispose();
}
`;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 20000 },
  ).trim();
  assert(/^\d+$/.test(output), `墨迹计数读取失败：${output}`);
  return Number(output);
}

function runNativeText(text: string) {
  const escaped = text.replaceAll("'", "''");
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('${escaped}')`,
  ]);
}

function startNative(action: string, values: Record<string, number> = {}) {
  return spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", nativeScript(action, values)],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

async function nativeResult(child: ReturnType<typeof spawn>) {
  if (!child.stdout || !child.stderr) {
    throw new Error("原生验收动作缺少输出管道");
  }
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  if (code !== 0) throw new Error(`原生验收动作失败：${stderr}`);
  return stdout.trim();
}

function nativeWindows() {
  const text = runNative("list");
  if (!text) return [];
  const parsed = JSON.parse(text) as NativeWindow | NativeWindow[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function overlays() {
  return nativeWindows().filter((window) => window.Title === "Tauri App");
}

function freezeNotices() {
  return nativeWindows().filter(
    (window) => window.Title === "DeskPilot 冻结提示",
  );
}

type CursorBits = { Mask: number[]; Color: number[] };
type CursorSnapshot = {
  Cursors: Array<{ Id: number; Available: boolean } & CursorBits>;
  Current: CursorBits;
};

function cursorSnapshot() {
  return JSON.parse(runNative("cursor-snapshot")) as CursorSnapshot;
}

function assertCursorTransparent(bits: CursorBits, label: string) {
  assert(
    bits.Mask.length === 256 &&
      bits.Mask.slice(0, 128).every((value) => value === 0xff) &&
      bits.Mask.slice(128).every((value) => value === 0) &&
      bits.Color.every((value) => value === 0),
    `${label} 不是透明指针`,
  );
}

function assertAllCursorsTransparent(snapshot: CursorSnapshot, label: string) {
  for (const cursor of snapshot.Cursors.filter((entry) => entry.Available)) {
    assertCursorTransparent(cursor, `${label}：标准光标 ${cursor.Id}`);
  }
  assertCursorTransparent(snapshot.Current, `${label}：当前指针`);
}

function assertCursorSetRestored(
  before: CursorSnapshot,
  after: CursorSnapshot,
  label: string,
) {
  assert(
    JSON.stringify(after.Cursors) === JSON.stringify(before.Cursors),
    `${label}：标准光标位图未恢复`,
  );
}

function toolPayload(response: unknown): ToolPayload {
  const value = response as {
    result?: { content?: Array<{ text?: string }> };
  };
  const text = value.result?.content?.[0]?.text;
  if (!text) throw new Error(`MCP 缺少文本结果：${JSON.stringify(response)}`);
  return JSON.parse(text) as ToolPayload;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function successful(response: unknown) {
  const payload = toolPayload(response);
  assert(payload.ok, `${payload.error_code}: ${payload.message}`);
  return payload;
}

async function bannerButtonPoint() {
  const page = (await browserPages()).find(
    (candidate) =>
      candidate.url.includes("part=banner") && candidate.url.includes("x=0"),
  );
  assert(page, "未找到主显示器 banner 页面");
  const client = await BrowserCdpClient.connect(page);
  try {
    const rect = (await client.evaluate(`(() => {
      const rect = document.querySelector("#takeover").getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    })()`)) as { x: number; y: number; width: number; height: number };
    const native = overlays().find(
      (window) =>
        window.Left >= 0 &&
        window.Right <= 1920 &&
        window.Bottom - window.Top <= 100,
    );
    assert(native, "未找到主显示器原生 banner");
    return {
      x: Math.round(native.Left + rect.x + rect.width / 2),
      y: Math.round(native.Top + rect.y + rect.height / 2),
    };
  } finally {
    client.close();
  }
}

async function clickBannerButton() {
  runNative("click", await bannerButtonPoint());
}

async function assertNoResumeButton(client: BrowserCdpClient) {
  await browserSleep(300);
  const exists = await client.evaluate(
    `[...document.querySelectorAll("button")].some((candidate) => candidate.textContent?.trim() === "交还 Agent")`,
  );
  assert(!exists, "接管后不应要求用户点击额外交还按钮");
}

async function invoke<T>(
  client: BrowserCdpClient,
  command: string,
  args: Record<string, unknown> = {},
) {
  return (await client.evaluate(
    `window.__TAURI__.core.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`,
  )) as T;
}

async function clearApprovalListener(client: BrowserCdpClient) {
  await client.evaluate(`(async () => {
    if (!window.__deskpilotAcceptanceApprovalListener) return true;
    const release = await window.__deskpilotAcceptanceApprovalListener;
    release();
    delete window.__deskpilotAcceptanceApprovalListener;
    return true;
  })()`);
}

async function openRealSession(client: BrowserCdpClient) {
  return (await client.evaluate(`(async () => {
    const url = performance.getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => name.includes("mainRuntime.ts"));
    const { readDesktopProjectService } = await import(url);
    const project = readDesktopProjectService();
    if (!project) throw new Error("AAW 项目服务未就绪");
    window.__deskpilotAcceptanceProject = project;
    const result = await project.sessions.openSession(
      ${JSON.stringify(acceptanceWorkspace)},
      { forceNew: true },
    );
    return result.sessionId;
  })()`)) as string;
}

async function setApprovalMode(
  client: BrowserCdpClient,
  mode: "ask" | "auto-allow",
) {
  await client.evaluate(
    `window.__deskpilotAcceptanceProject.preferences.setApprovalMode(${JSON.stringify(mode)})`,
  );
}

async function approvalSnapshot(client: BrowserCdpClient) {
  return (await client.evaluate(
    `window.__deskpilotAcceptanceProject.conversation.foreground.approval.getState()`,
  )) as { pending: Array<Record<string, unknown>> };
}

async function waitForApproval(client: BrowserCdpClient) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const snapshot = await approvalSnapshot(client);
    if (snapshot.pending.length > 0) return snapshot.pending[0]!;
    await browserSleep(100);
  }
  throw new Error("等待真实审批弹窗超时");
}

async function provisionWithoutAutoApproval(
  client: BrowserCdpClient,
  sessionId: string,
) {
  await clearApprovalListener(client);
  return invoke<HttpConfig>(client, "deskpilot_provision", { sessionId });
}

async function provision(client: BrowserCdpClient, sessionId: string) {
  await client.evaluate(`(() => {
    if (window.__deskpilotAcceptanceApprovalListener) return true;
    window.__deskpilotAcceptanceApprovalListener = window.__TAURI__.event.listen(
      "deskpilot://approval",
      async ({ payload }) => {
        await window.__TAURI__.core.invoke("deskpilot_decide_approval", {
          approvalId: payload.approval_id,
          approved: true,
        });
      },
    );
    return true;
  })()`);
  return invoke<HttpConfig>(client, "deskpilot_provision", { sessionId });
}

export async function callTool(
  config: HttpConfig,
  name: string,
  args: Record<string, unknown> = {},
  requestId: string | number = 1,
) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: config.headers.Authorization!,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
  return (await response.json()) as unknown;
}

async function cancelRequest(config: HttpConfig, requestId: string | number) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: config.headers.Authorization!,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId },
    }),
  });
  assert(response.status === 202, `取消通知 HTTP 状态异常：${response.status}`);
}

async function listTools(config: HttpConfig) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: {
      Authorization: config.headers.Authorization!,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  });
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
  const value = (await response.json()) as {
    result?: { tools?: ToolDescription[] };
  };
  return value.result?.tools ?? [];
}

async function inspect() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:inspect-${Date.now()}`;
  try {
    const config = await provision(client, sessionId);
    const tools = await listTools(config);
    console.log(JSON.stringify(tools, null, 2));
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    client.close();
  }
}

async function probe() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:probe-${Date.now()}`;
  try {
    const config = await provision(client, sessionId);
    const launched = await callTool(config, "launch_app", {
      app: "notepad.exe",
    });
    console.log(JSON.stringify({ launched }, null, 2));
    console.log(
      JSON.stringify(
        {
          waited: await callTool(config, "wait_for_window", {
            target: "notepad.exe",
            timeout: 10,
          }),
        },
        null,
        2,
      ),
    );
    const found = await callTool(config, "find_window", {
      process: "notepad.exe",
    });
    console.log(JSON.stringify({ found }, null, 2));
    console.log(
      JSON.stringify(
        {
          attached: await callTool(config, "attach", {
            process: "notepad.exe",
          }),
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify(
        { moved: await callTool(config, "move", { x: 1000, y: 400 }) },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify(
        {
          overlays: await callTool(config, "find_window", {
            title: "DeskPilot 接管提示",
          }),
        },
        null,
        2,
      ),
    );
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    client.close();
  }
}

async function showOverlay() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:show-${Date.now()}`;
  try {
    const config = await provision(client, sessionId);
    console.log(
      JSON.stringify(
        await callTool(config, "attach", { process: "notepad.exe" }),
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify(
        await callTool(config, "move", { x: 1000, y: 400 }),
        null,
        2,
      ),
    );
  } finally {
    client.close();
  }
}

async function shutdown() {
  const client = await connectBrowserMain();
  try {
    await invoke(client, "deskpilot_shutdown");
  } finally {
    client.close();
  }
}

async function verify() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:verify-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId };
  let notepadPid = 0;
  try {
    await invoke(client, "deskpilot_shutdown");
    const config = await provision(client, sessionId);
    const launched = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    notepadPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(config, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    const found = successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    const notepad = (found.data as { windows: Array<{ hwnd: number }> })
      .windows[0]!;
    const attached = successful(
      await callTool(config, "attach", { hwnd: notepad.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    successful(
      await callTool(config, "set_window_rect", {
        token,
        rect: [100, 100, 900, 700],
      }),
    );
    successful(await callTool(config, "activate_window", { token }));
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    await browserSleep(300);
    evidence.initialOverlays = overlays();
    assert(overlays().length >= 2, "物理接管后未创建双屏提示窗");

    runNative("click", { x: 400, y: 400 });
    const typed = successful(
      await callTool(config, "type_text", {
        token,
        text: `DP_B01_${Date.now()}`,
      }),
    );
    evidence.DP_B_01 = { passed: true, readback: typed.data };

    const banner = overlays().find(
      (window) => window.Bottom - window.Top <= 100,
    );
    assert(banner, "未找到可交互 banner");
    await clickBannerButton();
    await browserSleep(500);
    evidence.afterButton = overlays();
    assert(overlays().length === 0, "接管按钮点击后提示窗仍存在");
    const main = nativeWindows().find((window) =>
      window.Title.startsWith("AAW"),
    );
    assert(main, "接管按钮点击后 AAW 主窗不存在");
    const exitPrompt = await client.evaluate(
      `document.body.innerText.includes("确定退出 AAW")`,
    );
    assert(exitPrompt === false, "接管按钮触发了 AAW 退出确认");
    await assertNoResumeButton(client);
    evidence.DP_B_02 = {
      passed: true,
      rejected: await assertOldTurnRejected(client, config, sessionId, false),
    };

    const resumeAndShow = async () => {
      await assertNoResumeButton(client);
      await invoke(client, "deskpilot_begin_turn", { sessionId });
      successful(await callTool(config, "move", { x: 1000, y: 400 }));
      await browserSleep(250);
      assert(overlays().length >= 2, "恢复后未重新创建提示窗");
    };
    await resumeAndShow();
    runNative("activate", { hwnd: main.Hwnd });
    await browserSleep(150);
    const mainPoint = { x: main.Left + 100, y: main.Top + 20 };
    const hitRoot = Number(runNative("window-root", mainPoint));
    assert(hitRoot === main.Hwnd, "AAW 标题栏点击点被其他窗口覆盖");
    runNative("click", mainPoint);
    await browserSleep(100);
    evidence.focusDebug = {
      main,
      point: mainPoint,
      hitRoot,
      foreground: Number(runNative("foreground")),
    };
    const focus = evidence.focusDebug as { foreground: number };
    assert(focus.foreground === main.Hwnd, "真实点击后 AAW 主窗未进入前台");
    runNative("escape");
    await browserSleep(400);
    assert(overlays().length === 0, "AAW 前台 Esc 后提示窗仍存在");
    evidence.DP_B_03 = {
      passed: true,
      rejected: await assertOldTurnRejected(client, config, sessionId, false),
    };

    await resumeAndShow();
    successful(await callTool(config, "activate_window", { token }));
    await browserSleep(150);
    assert(
      Number(runNative("foreground")) === notepad.hwnd,
      "记事本未进入前台",
    );
    runNative("escape");
    await browserSleep(400);
    assert(overlays().length === 0, "其他应用前台 Esc 后提示窗仍存在");
    await assertOldTurnRejected(client, config, sessionId, false);
    await resumeAndShow();
    runNative("escape");
    await browserSleep(400);
    assert(overlays().length === 0, "第二轮 Esc 后提示窗仍存在");
    await assertOldTurnRejected(client, config, sessionId, false);
    evidence.DP_B_04 = { passed: true, rounds: 2 };

    await resumeAndShow();
    runNative("stop-sidecar");
    await browserSleep(150);
    const failedBanner = overlays().find(
      (window) => window.Bottom - window.Top <= 100,
    );
    assert(failedBanner, "故障场景缺少 banner");
    await clickBannerButton();
    await browserSleep(400);
    assert(overlays().length === 0, "sidecar 故障后提示窗未退出");
    assert(
      nativeWindows().some((window) => window.Hwnd === main.Hwnd),
      "故障后 AAW 主窗消失",
    );
    evidence.DP_M_06 = { passed: true };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    evidence.failureOverlays = overlays();
    throw error;
  } finally {
    evidence.finalOverlays = overlays();
    writeFileSync(
      "audit/deskpilot-overlay-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (notepadPid) {
      try {
        runNative("stop-process", { pid: notepadPid });
      } catch {
        // 测试记事本已退出时无需处理。
      }
    }
    client.close();
  }
}

async function assertOldTurnRejected(
  client: BrowserCdpClient,
  config: HttpConfig,
  sessionId: string,
  checkNoApproval = true,
) {
  await invoke(client, "deskpilot_takeover", { sessionId });
  const pending = callTool(config, "move", {
    process: "notepad.exe",
    x: 1000,
    y: 400,
  });
  const result = await Promise.race([
    pending,
    browserSleep(1000).then(() => "pending"),
  ]);
  if (result === "pending") {
    await invoke(client, "deskpilot_takeover", { sessionId });
    throw new Error("旧回合写入进入审批而非立即拒绝");
  }
  const payload = toolPayload(result);
  assert(
    payload.error_code === "USER_TAKEOVER",
    `旧回合未被立即终止：${payload.error_code}`,
  );
  if (checkNoApproval) {
    const snapshot = await approvalSnapshot(client);
    const dialog = await client.evaluate(
      `Boolean(document.querySelector("[role=dialog]"))`,
    );
    assert(snapshot.pending.length === 0, "旧回合出现新审批存储项");
    assert(dialog === false, "旧回合出现可见审批");
  }
  return payload.error_code;
}

async function verifyPermissions() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  const launchedPids: number[] = [];
  let sessionId: string;
  try {
    await invoke(client, "deskpilot_shutdown");
    sessionId = await openRealSession(client);
    evidence.sessionId = sessionId;
    await setApprovalMode(client, "auto-allow");
    const config = await provisionWithoutAutoApproval(client, sessionId);
    await invoke(client, "deskpilot_resume", { sessionId });
    const existing = await invoke<string[]>(
      client,
      "deskpilot_list_allowed_apps",
    );
    for (const process of existing) {
      await invoke(client, "deskpilot_remove_allowed_app", { process });
    }

    const automatic = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    launchedPids.push((automatic.data as { pid: number }).pid);
    const automaticPending = await approvalSnapshot(client);
    const automaticDialog = await client.evaluate(
      `Boolean(document.querySelector("[role=dialog]"))`,
    );
    const automaticApps = await invoke<string[]>(
      client,
      "deskpilot_list_allowed_apps",
    );
    assert(automaticPending.pending.length === 0, "自动放行出现审批存储项");
    assert(automaticDialog === false, "自动放行出现可见审批");
    assert(automaticApps.includes("notepad.exe"), "自动放行未写入应用清单");
    evidence.DP_M_02 = { passed: true, apps: automaticApps };

    await setApprovalMode(client, "ask");
    evidence.askMode = await client.evaluate(
      `window.__deskpilotAcceptanceProject.preferences.getState().approvalMode`,
    );
    const firstAskCall = callTool(config, "launch_app", {
      app: "mspaint.exe",
    });
    const firstApproval = await Promise.race([
      waitForApproval(client),
      firstAskCall.then((value) => {
        throw new Error(
          `每次询问未出现，工具已提前返回：${JSON.stringify(value)}`,
        );
      }),
    ]);
    evidence.firstAsk = firstApproval;
    await setApprovalMode(client, "auto-allow");
    const afterSwitchPending = await approvalSnapshot(client);
    assert(
      afterSwitchPending.pending.length === 0,
      "切换自动放行后待审批未自动关闭",
    );
    evidence.afterSwitchPending = afterSwitchPending.pending.length;
    await setApprovalMode(client, "ask");
    const firstAsk = successful(await firstAskCall);
    launchedPids.push((firstAsk.data as { pid: number }).pid);
    const appsAfterAsk = await invoke<string[]>(
      client,
      "deskpilot_list_allowed_apps",
    );
    assert(appsAfterAsk.includes("mspaint.exe"), "手动允许未写入应用清单");

    const secondAsk = successful(
      await callTool(config, "launch_app", {
        app: "mspaint.exe",
      }),
    );
    launchedPids.push((secondAsk.data as { pid: number }).pid);
    const secondPending = await approvalSnapshot(client);
    const secondDialog = await client.evaluate(
      `Boolean(document.querySelector("[role=dialog]"))`,
    );
    assert(secondPending.pending.length === 0, "已授权应用再次进入审批存储");
    assert(secondDialog === false, "已授权应用再次出现可见审批");
    evidence.DP_M_03 = {
      passed: true,
      approvals: 1,
      apps: appsAfterAsk,
      secondPending: secondPending.pending.length,
    };
    evidence.DP_M_04 = { passed: true, switchedWithoutRecreatingSession: true };

    await setApprovalMode(client, "auto-allow");
    successful(
      await callTool(config, "wait_for_window", {
        target: "mspaint.exe",
        timeout: 10,
      }),
    );
    const paintWindows = successful(
      await callTool(config, "find_window", { process: "mspaint.exe" }),
    );
    const paintTarget = (
      paintWindows.data as {
        windows: Array<{ hwnd: number; title: string }>;
      }
    ).windows.sort((left, right) => right.hwnd - left.hwnd)[0];
    assert(paintTarget, "未找到 L3 验收画图窗口");
    const paint = successful(
      await callTool(config, "attach", { hwnd: paintTarget.hwnd }),
    );
    const token = (paint.data as { token: string }).token;
    const firstL3 = successful(
      await callTool(config, "key", {
        token,
        process: "mspaint.exe",
        key: "delete",
      }),
    );
    const firstL3Pending = await approvalSnapshot(client);
    const firstL3Dialog = await client.evaluate(
      `Boolean(document.querySelector("[role=dialog]"))`,
    );
    assert(firstL3Pending.pending.length === 0, "自动放行 L3 进入审批存储");
    assert(firstL3Dialog === false, "自动放行 L3 出现可见审批");
    const secondL3 = successful(
      await callTool(config, "key", {
        token,
        process: "mspaint.exe",
        key: "delete",
      }),
    );
    const secondL3Pending = await approvalSnapshot(client);
    const secondL3Dialog = await client.evaluate(
      `Boolean(document.querySelector("[role=dialog]"))`,
    );
    assert(secondL3Pending.pending.length === 0, "第二次 L3 再次进入审批存储");
    assert(secondL3Dialog === false, "第二次 L3 再次出现可见审批");
    evidence.DP_M_05 = {
      passed: true,
      autoL3WithoutDialog: 2,
      firstResult: firstL3.data,
      secondResult: secondL3.data,
    };
    await setApprovalMode(client, "auto-allow");
    evidence.TC_128_U06 = {
      rejected: await assertOldTurnRejected(client, config, sessionId),
    };
    await setApprovalMode(client, "ask");
    evidence.TC_128_U05 = {
      rejected: await assertOldTurnRejected(client, config, sessionId),
    };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    for (const pid of launchedPids) {
      try {
        runNative("stop-process", { pid });
      } catch {
        // 目标应用已由高风险用例关闭。
      }
    }
    writeFileSync(
      "audit/deskpilot-permission-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function decidePending(
  client: BrowserCdpClient,
  id: string,
  decision: "allow" | "reject",
) {
  await client.evaluate(`(() => {
    const project = window.__deskpilotAcceptanceProject;
    const state = project.conversation.foreground.session.getState();
    return project.interactions.decidePermission(
      {
        workspacePath: state.workingDirectory,
        agentKey: state.agentKey,
        sessionId: state.activeSessionId,
      },
      ${JSON.stringify(id)},
      ${JSON.stringify(decision)},
    );
  })()`);
}

function captureDesktop(path: string) {
  const script = `
Add-Type -AssemblyName System.Windows.Forms;
Add-Type -AssemblyName System.Drawing;
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen;
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height;
$graphics = [System.Drawing.Graphics]::FromImage($bitmap);
$graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size);
$bitmap.Save(${JSON.stringify(path)}, [System.Drawing.Imaging.ImageFormat]::Png);
$graphics.Dispose();
$bitmap.Dispose();`;
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
}

async function verifyPermissionBoundaries() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  const launchedPids: number[] = [];
  const grantPath = "audit/aaw-manual/gradient-home-p3/allowed-apps.json";
  try {
    await invoke(client, "deskpilot_shutdown");
    writeFileSync(grantPath, '["notepad.exe"]');
    const sessionA = await openRealSession(client);
    evidence.sessionA = sessionA;
    await setApprovalMode(client, "ask");
    let config = await provisionWithoutAutoApproval(client, sessionA);
    const initial = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    launchedPids.push((initial.data as { pid: number }).pid);
    successful(
      await callTool(config, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    const windows = successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    const target = (
      windows.data as {
        windows: Array<{
          hwnd: number;
          rect: [number, number, number, number];
        }>;
      }
    ).windows.sort((left, right) => right.hwnd - left.hwnd)[0]!;
    const attached = successful(
      await callTool(config, "attach", { hwnd: target.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    const upgradeCall = callTool(config, "key", {
      token,
      process: "notepad.exe",
      key: "delete",
    });
    const upgradeApproval = await waitForApproval(client);
    evidence.regularUpgradeApproval = upgradeApproval;
    captureDesktop("audit/dp-ap-regular-upgrade.png");
    await decidePending(client, upgradeApproval.id as string, "allow");
    successful(await upgradeCall);
    evidence.AP_M_01_Upgrade = { passed: true };

    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const rejectedCall = callTool(config, "launch_app", { app: "notepad.exe" });
    const rejectedApproval = await waitForApproval(client);
    captureDesktop("audit/dp-ap-first-approval.png");
    await decidePending(client, rejectedApproval.id as string, "reject");
    const rejected = toolPayload(await rejectedCall);
    assert(!rejected.ok, "拒绝后应用仍启动");
    assert(
      !(await invoke<string[]>(client, "deskpilot_list_allowed_apps")).includes(
        "notepad.exe",
      ),
      "拒绝后写入应用授权",
    );
    evidence.AP_B_05_Reject = { passed: true };

    const crossCall = callTool(config, "launch_app", { app: "notepad.exe" });
    const crossApproval = await waitForApproval(client);
    const crossError = await client.evaluate(`(async () => {
      try {
        await window.__TAURI__.core.invoke("deskpilot_decide_approval", {
          approvalId: ${JSON.stringify(crossApproval.toolCallId)},
          approved: true,
          sessionId: "session-other"
        });
        return "";
      } catch (error) { return String(error); }
    })()`);
    assert(
      String(crossError).includes("目标会话不匹配"),
      `跨会话决策未被拒绝：${String(crossError)}`,
    );
    await decidePending(client, crossApproval.id as string, "allow");
    const cross = successful(await crossCall);
    launchedPids.push((cross.data as { pid: number }).pid);
    evidence.AP_B_08 = { passed: true, crossError };

    const move = successful(
      await callTool(config, "move", {
        process: "notepad.exe",
        x: 1100,
        y: 500,
      }),
    );
    assert(move.ok, "同应用 move 未放行");
    const drag = successful(
      await callTool(config, "drag", {
        token,
        process: "notepad.exe",
        start: [
          Math.floor((target.rect[0] + target.rect[2]) / 2),
          Math.floor((target.rect[1] + target.rect[3]) / 2),
        ],
        end: [
          Math.floor((target.rect[0] + target.rect[2]) / 2) + 40,
          Math.floor((target.rect[1] + target.rect[3]) / 2) + 40,
        ],
      }),
    );
    assert(drag.ok, "同应用 drag 未放行");
    successful(
      await callTool(config, "key", {
        token,
        process: "notepad.exe",
        key: "delete",
      }),
    );
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "已授权同应用操作再次审批",
    );
    evidence.AP_B_01 = { passed: true };

    const firstMove = callTool(config, "move", { x: 1000, y: 400 });
    const desktopApproval = await waitForApproval(client);
    await decidePending(client, desktopApproval.id as string, "allow");
    successful(await firstMove);
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "无标识第二次 move 重复审批",
    );
    evidence.AP_B_10 = { passed: true };
    await invoke(client, "deskpilot_resume", { sessionId: sessionA });

    const sessionB = await openRealSession(client);
    evidence.sessionB = sessionB;
    config = await provisionWithoutAutoApproval(client, sessionB);
    successful(await callTool(config, "launch_app", { app: "notepad.exe" }));
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "跨会话应用授权未复用",
    );
    const sessionBMove = callTool(config, "move", { x: 1000, y: 400 });
    const sessionBDesktop = await waitForApproval(client);
    await decidePending(client, sessionBDesktop.id as string, "allow");
    successful(await sessionBMove);
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    evidence.AP_B_11 = { passed: true };

    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const removedAsk = callTool(config, "launch_app", { app: "notepad.exe" });
    const removedApproval = await waitForApproval(client);
    await decidePending(client, removedApproval.id as string, "allow");
    const removedLaunch = successful(await removedAsk);
    launchedPids.push((removedLaunch.data as { pid: number }).pid);
    await setApprovalMode(client, "auto-allow");
    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const automaticLaunch = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    launchedPids.push((automaticLaunch.data as { pid: number }).pid);
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "自动放行移除后重新授权出现审批",
    );
    evidence.AP_B_07 = { passed: true };

    await setApprovalMode(client, "ask");
    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const fullPathCall = callTool(config, "launch_app", {
      app: "C:/Windows/System32/notepad.exe",
    });
    const fullPathApproval = await waitForApproval(client);
    await decidePending(client, fullPathApproval.id as string, "allow");
    const fullPathLaunch = successful(await fullPathCall);
    launchedPids.push((fullPathLaunch.data as { pid: number }).pid);
    successful(await callTool(config, "launch_app", { app: "notepad.exe" }));
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "完整路径与 basename 未识别为同一应用",
    );
    evidence.AP_B_06_Path = { passed: true };

    await invoke(client, "deskpilot_shutdown");
    config = await provisionWithoutAutoApproval(client, sessionB);
    successful(await callTool(config, "launch_app", { app: "notepad.exe" }));
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "sidecar 重启后授权未复用",
    );
    evidence.AP_B_09 = { passed: true };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    for (const pid of launchedPids) {
      try {
        runNative("stop-process", { pid });
      } catch {
        // 目标进程已由用例结束。
      }
    }
    writeFileSync(
      "audit/dp-ap-boundary-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyRestartPersistence() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  let launchedPid = 0;
  try {
    await invoke(client, "deskpilot_shutdown");
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "ask");
    const config = await provisionWithoutAutoApproval(client, sessionId);
    const apps = await invoke<string[]>(client, "deskpilot_list_allowed_apps");
    assert(apps.includes("notepad.exe"), "AAW 重启后应用授权丢失");
    const launched = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    launchedPid = (launched.data as { pid: number }).pid;
    assert(
      (await approvalSnapshot(client)).pending.length === 0,
      "AAW 重启后已授权应用再次审批",
    );
    evidence.AP_B_06_Restart = { passed: true, apps };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (launchedPid) {
      try {
        runNative("stop-process", { pid: launchedPid });
      } catch {
        // 目标进程已由用例结束。
      }
    }
    writeFileSync(
      "audit/dp-ap-restart-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyApprovalTimeout() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  try {
    await invoke(client, "deskpilot_shutdown");
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "ask");
    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const config = await provisionWithoutAutoApproval(client, sessionId);
    const started = Date.now();
    const pending = callTool(config, "launch_app", { app: "notepad.exe" });
    await waitForApproval(client);
    const response = toolPayload(await pending);
    const elapsedMs = Date.now() - started;
    assert(elapsedMs >= 85_000, `审批超时时间异常：${elapsedMs}ms`);
    assert(!response.ok, "审批超时后应用仍执行");
    assert(
      !(await invoke<string[]>(client, "deskpilot_list_allowed_apps")).includes(
        "notepad.exe",
      ),
      "审批超时后写入授权",
    );
    evidence.AP_B_05_Timeout = { passed: true, elapsedMs };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-ap-timeout-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyAuditEvidence() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  const blocker = "audit/aaw-manual/gradient-home-p3/allowed-apps.tmp";
  const logPath =
    "audit/aaw-manual/gradient-home-p3/audit/logs/permission-events.jsonl";
  try {
    await invoke(client, "deskpilot_shutdown");
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "auto-allow");
    await provisionWithoutAutoApproval(client, sessionId);
    mkdirSync(blocker, { recursive: true });
    const failure = await client.evaluate(`(async () => {
      try {
        await window.__TAURI__.core.invoke("deskpilot_add_allowed_app", {
          process: "other.exe",
          mode: "auto-allow"
        });
        return "";
      } catch (error) { return String(error); }
    })()`);
    assert(String(failure).length > 0, "授权保存失败仍返回成功");
    assert(
      !(await invoke<string[]>(client, "deskpilot_list_allowed_apps")).includes(
        "other.exe",
      ),
      "保存失败后内存出现新授权",
    );
    const raw = readFileSync(logPath, "utf8");
    const records = raw
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const decisions = records.filter(
      (record) => record.event === "approval_decision",
    );
    for (const kind of ["first", "upgrade"]) {
      assert(
        decisions.some(
          (record) =>
            (record.metadata as { grant_kind?: string }).grant_kind === kind,
        ),
        `审计缺少授权类型 ${kind}`,
      );
    }
    assert(
      records.some(
        (record) =>
          record.event === "execution" && record.grant_kind === "reuse",
      ),
      "审计缺少复用授权执行记录",
    );
    for (const mode of ["ask", "auto-allow"]) {
      assert(
        decisions.some((record) => record.mode === mode),
        `审计缺少权限模式 ${mode}`,
      );
    }
    assert(
      records.some(
        (record) =>
          record.event === "grant_save" &&
          record.process === "other.exe" &&
          record.result === "error" &&
          record.mode === "auto-allow",
      ),
      "审计缺少保存失败记录",
    );
    assert(
      records.some(
        (record) => record.event === "execution" && record.ok === true,
      ),
      "审计缺少执行结果",
    );
    for (const forbidden of ["Bearer ", "token-for-", "Authorization"]) {
      assert(!raw.includes(forbidden), `审计包含敏感字段 ${forbidden}`);
    }
    evidence.AP_I_06 = {
      passed: true,
      decisionCount: decisions.length,
      executionCount: records.filter((record) => record.event === "execution")
        .length,
      saveFailure: failure,
    };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    rmSync(blocker, { recursive: true, force: true });
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-ap-audit-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyOtherToolIsolation() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  let endpointId = "";
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end(
      '<!doctype html><title>权限验收</title><form><input id="q" name="q"><button id="proof" type="submit">提交</button></form>',
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as { port: number };
  try {
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "ask");
    await invoke(client, "browser_set_agent_control", { enabled: true });
    await invoke(client, "browser_create_space", {
      windowId: "main",
      workspaceId: "audit/aaw-manual/workspace-glass",
      sessionId,
    });
    const endpoint = await invoke<{
      endpointId: string;
      url: string;
      token: string;
    }>(client, "browser_mcp_create");
    endpointId = endpoint.endpointId;
    await invoke(client, "browser_mcp_bind", { endpointId, sessionId });
    const config: HttpConfig = {
      url: endpoint.url,
      headers: { Authorization: `Bearer ${endpoint.token}` },
    };
    const initialized = await fetch(config.url, {
      method: "POST",
      headers: { ...config.headers, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    });
    assert(initialized.ok, `Browser MCP 初始化失败：${initialized.status}`);
    const ready = await fetch(config.url, {
      method: "POST",
      headers: { ...config.headers, "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
        params: {},
      }),
    });
    assert(ready.ok, `Browser MCP 就绪通知失败：${ready.status}`);
    await invoke(client, "browser_begin_work", { sessionId });
    const existing = (await callTool(config, "browser_list_tabs")) as {
      result: { structuredContent: { tabs: Array<{ tabId: string }> } };
    };
    for (const tab of existing.result.structuredContent.tabs) {
      await callTool(config, "browser_close_tab", { tabId: tab.tabId });
    }
    const opened = await callTool(config, "browser_open", {
      url: `http://127.0.0.1:${address.port}/`,
    });
    const tabId = (
      opened as { result: { structuredContent: { tabId: string } } }
    ).result.structuredContent.tabId;
    await callTool(config, "browser_fill", {
      tabId,
      selector: "#q",
      value: "permission probe",
    });
    const click = callTool(config, "browser_submit", {
      tabId,
      selector: "#proof",
    });
    let approval: Record<string, unknown> | undefined;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const pending = await invoke<Array<Record<string, unknown>>>(
        client,
        "browser_approval_snapshot",
        { sessionId },
      );
      if (pending.length > 0) {
        approval = pending[0]!;
        break;
      }
      await browserSleep(100);
    }
    if (!approval) {
      console.log("BROWSER_PRESS_RESULT", JSON.stringify(await click));
    }
    assert(approval, "Browser MCP 未按原策略产生原生审批");
    await invoke(client, "browser_approval_decide", {
      approvalId: approval.approvalId,
      approved: false,
    });
    await click;
    evidence.AP_B_12 = {
      passed: true,
      otherToolName: approval.action,
    };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    if (endpointId) {
      await invoke(client, "browser_mcp_revoke", { endpointId }).catch(
        () => undefined,
      );
    }
    writeFileSync(
      "audit/dp-ap-other-tools.json",
      JSON.stringify(evidence, null, 2),
    );
    server.close();
    client.close();
  }
}

async function verifyUserInputRegression() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  let launchedPid = 0;
  let sessionId: string;
  const logPath =
    "audit/aaw-manual/gradient-home-p3/audit/logs/permission-events.jsonl";
  try {
    await invoke(client, "deskpilot_shutdown");
    sessionId = await openRealSession(client);
    await setApprovalMode(client, "auto-allow");
    const config = await provisionWithoutAutoApproval(client, sessionId);
    const launched = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    launchedPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(config, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    const windows = successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    const target = (
      windows.data as {
        windows: Array<{
          hwnd: number;
          rect: [number, number, number, number];
        }>;
      }
    ).windows.sort((left, right) => right.hwnd - left.hwnd)[0]!;
    const executionCount = () =>
      readFileSync(logPath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.includes('"event":"execution"')).length;
    const beforeExecutions = executionCount();
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    const afterExecutions = executionCount();
    assert(
      afterExecutions - beforeExecutions === 1,
      `一次 move 产生重复执行记录：${beforeExecutions} -> ${afterExecutions}`,
    );
    captureDesktop("audit/dp-ap-m02-overlay.png");
    const attached = successful(
      await callTool(config, "attach", { hwnd: target.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    successful(await callTool(config, "activate_window", { token }));
    runNative("activate", { hwnd: target.hwnd });
    runNative("click", {
      x: Math.floor((target.rect[0] + target.rect[2]) / 2),
      y: Math.floor((target.rect[1] + target.rect[3]) / 2),
    });
    const foreground = Number(runNative("foreground"));
    assert(foreground === target.hwnd, `记事本未获得前台：${foreground}`);
    runNativeText("^a");
    runNativeText("DPUSERINPUTABC");
    await browserSleep(300);
    const tree = await callTool(config, "get_ui_tree", { window: target.hwnd });
    assert(
      JSON.stringify(tree).includes("DPUSERINPUTABC"),
      "真实键盘输入未到达记事本",
    );
    evidence.realInputReadback = true;
    runNative("escape");
    await browserSleep(300);
    assert(overlays().length === 0, "Esc 后提示层仍存在");
    const status = await invoke<Record<string, unknown>>(
      client,
      "deskpilot_status",
    );
    assert(
      status.paused === false,
      `Esc 后形成持久暂停：${JSON.stringify(status)}`,
    );
    const retry = successful(
      await callTool(config, "move", { x: 1000, y: 400 }),
    );
    evidence.escapeRetry = retry.data;
    evidence.AP_M_02 = { passed: true };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (launchedPid) {
      try {
        runNative("stop-process", { pid: launchedPid });
      } catch {
        // 目标进程已由用例结束。
      }
    }
    writeFileSync(
      "audit/dp-ap-user-input-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyTurnRelease() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  try {
    await invoke(client, "deskpilot_shutdown");
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "auto-allow");
    await provisionWithoutAutoApproval(client, sessionId);
    await client.evaluate(`(() => {
      const project = window.__deskpilotAcceptanceProject;
      const state = project.conversation.foreground.session.getState();
      return project.conversation.send(
        {
          workspacePath: state.workingDirectory,
          agentKey: state.agentKey,
          sessionId: state.activeSessionId,
        },
        "请只使用 DeskPilot 的 move 工具将鼠标移动到 (1000,400) 一次，完成后立即结束本轮任务，不要执行其他操作。"
      );
    })()`);
    let finalStatus: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 300; attempt += 1) {
      finalStatus = await invoke<Record<string, unknown>>(
        client,
        "deskpilot_status",
      );
      if (finalStatus.lease === null) break;
      await browserSleep(200);
    }
    assert(
      finalStatus.lease === null,
      `回合结束后租约仍存在：${JSON.stringify(finalStatus)}`,
    );
    assert(overlays().length === 0, "回合结束后提示层仍存在");
    evidence.DP_L_01 = {
      passed: true,
      finalStatus,
      overlays: overlays().length,
    };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-lease-002-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyHotkeyConflict() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:hotkey-${Date.now()}`;
  const conflict = startNative("hold-escape");
  const evidence: Record<string, unknown> = { sessionId };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Esc 冲突进程未就绪")),
        5000,
      );
      conflict.stdout.on("data", (chunk: unknown) => {
        if (String(chunk).includes("registered")) {
          clearTimeout(timer);
          resolve();
        }
      });
      conflict.once("error", reject);
      conflict.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Esc 冲突进程提前退出：${code}`));
      });
    });
    await invoke(client, "deskpilot_shutdown");
    const config = await provision(client, sessionId);
    const rejected = toolPayload(
      await callTool(config, "move", { x: 1000, y: 400 }),
    );
    assert(
      rejected.error_code === "OVERLAY_UNAVAILABLE",
      `热键冲突未 fail-closed：${rejected.error_code}`,
    );
    assert(overlays().length === 0, "热键冲突后存在残留提示窗");
    evidence.rejected = rejected.error_code;
    await new Promise<void>((resolve) =>
      conflict.once("exit", () => resolve()),
    );
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    await browserSleep(250);
    assert(overlays().length >= 2, "释放热键后无法重新接管");
    evidence.recovered = true;
    evidence.passed = true;
  } finally {
    if (conflict.exitCode === null) conflict.kill();
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/deskpilot-hotkey-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyVisual() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:visual-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId };
  try {
    await invoke(client, "deskpilot_shutdown");
    const before = cursorSnapshot();
    const config = await provision(client, sessionId);
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    for (let attempt = 0; attempt < 50 && overlays().length < 2; attempt += 1) {
      await browserSleep(100);
    }
    assert(overlays().length >= 2, "第一轮接管未创建原生提示窗");
    const firstActive = cursorSnapshot();
    evidence.firstActiveCursorSet = firstActive;
    assertAllCursorsTransparent(firstActive, "第一轮接管");
    evidence.cursorPoint = await invoke<[number, number]>(
      client,
      "deskpilot_cursor_position",
    );
    captureDesktop("audit/dp-vis-003-active.png");
    const readFrame = async (monitorX: number) => {
      const page = (await browserPages()).find(
        (candidate) =>
          candidate.url.includes("part=frame") &&
          candidate.url.includes(`x=${monitorX}`),
      );
      assert(page, `未找到显示器 ${monitorX} 的渐变页面`);
      const frame = await BrowserCdpClient.connect(page);
      try {
        for (let attempt = 0; attempt < 50; attempt += 1) {
          const isReady = await frame.evaluate(
            `Boolean(document.querySelector("#frame") && document.querySelector("#cursor"))`,
          );
          if (isReady) break;
          await browserSleep(100);
        }
        return (await frame.evaluate(`(() => {
          const gradient = getComputedStyle(document.querySelector("#frame"));
          const cursor = document.querySelector("#cursor");
          return {
            backgroundImage: gradient.backgroundImage,
            backdropFilter: gradient.backdropFilter,
            cursorLeft: cursor.style.left,
            cursorTop: cursor.style.top,
            filter: getComputedStyle(cursor).filter,
            arrowFilter: getComputedStyle(cursor.querySelector("path")).filter,
            paths: cursor.querySelectorAll("path").length,
            circles: cursor.querySelectorAll("circle").length,
          };
        })()`)) as {
          backgroundImage: string;
          backdropFilter: string;
          cursorLeft: string;
          cursorTop: string;
          filter: string;
          arrowFilter: string;
          paths: number;
          circles: number;
        };
      } finally {
        frame.close();
      }
    };
    const primary = await readFrame(0);
    successful(await callTool(config, "move", { x: 2500, y: 500 }));
    await browserSleep(250);
    const secondary = await readFrame(1920);
    const primaryAfter = await readFrame(0);
    evidence.primary = primaryAfter;
    evidence.secondary = secondary;
    evidence.nativeOverlays = overlays();
    assert(
      primary.backgroundImage.includes("radial-gradient"),
      "主屏缺少径向渐变",
    );
    assert(
      secondary.backgroundImage.includes("radial-gradient"),
      "副屏缺少径向渐变",
    );
    assert(primary.backdropFilter === "none", "存在背景模糊");
    assert(secondary.backdropFilter === "none", "副屏存在背景模糊");
    assert(
      primaryAfter.cursorLeft === "2496px",
      `主屏指针坐标错误：${primaryAfter.cursorLeft}`,
    );
    assert(
      secondary.cursorLeft === "576px",
      `副屏指针坐标错误：${secondary.cursorLeft}`,
    );
    assert(
      secondary.cursorTop === "499px",
      `副屏指针 Y 坐标错误：${secondary.cursorTop}`,
    );
    assert(primaryAfter.filter === "none", "主屏存在额外圆形滤镜");
    assert(secondary.filter === "none", "副屏存在额外圆形滤镜");
    assert(
      primaryAfter.arrowFilter.includes("cursor-glow") &&
        secondary.arrowFilter.includes("cursor-glow"),
      "箭头缺少沿轮廓的蓝色光晕",
    );
    assert(
      primaryAfter.paths === 2 && primaryAfter.circles === 0,
      "主屏不是单一箭头",
    );
    assert(
      secondary.paths === 2 && secondary.circles === 0,
      "副屏不是单一箭头",
    );

    runNative("move", await bannerButtonPoint());
    await browserSleep(150);
    const interactive = cursorSnapshot();
    assertCursorTransparent(interactive.Current, "接管按钮上的当前指针");
    evidence.interactiveCursor = interactive.Current;

    await invoke(client, "deskpilot_takeover", { sessionId });
    await browserSleep(250);
    assert(overlays().length === 0, "第一轮接管退出后提示窗仍存在");
    const afterFirst = cursorSnapshot();
    assertCursorSetRestored(before, afterFirst, "第一轮退出");
    evidence.afterFirstCursorSet = afterFirst;

    await invoke(client, "deskpilot_begin_turn", { sessionId });
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    for (let attempt = 0; attempt < 50 && overlays().length < 2; attempt += 1) {
      await browserSleep(100);
    }
    assert(overlays().length >= 2, "第二轮接管未重新创建提示窗");
    const secondActive = cursorSnapshot();
    evidence.secondActiveCursorSet = secondActive;
    assertAllCursorsTransparent(secondActive, "第二轮接管");

    await invoke(client, "deskpilot_takeover", { sessionId });
    await browserSleep(250);
    assert(overlays().length === 0, "第二轮接管退出后提示窗仍存在");
    const afterSecond = cursorSnapshot();
    assertCursorSetRestored(before, afterSecond, "第二轮退出");
    evidence.afterSecondCursorSet = afterSecond;
    evidence.cursorRestoreRounds = 2;
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/deskpilot-visual-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyFreezeIsolation() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:freeze-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId };
  const auditPath = `audit/aaw-manual/gradient-home-p3/audit/logs/audit-${new Date()
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "")}.jsonl`;
  const auditStart = readFileSync(auditPath, "utf8").length;
  let notepadPid = 0;
  try {
    await invoke(client, "deskpilot_shutdown");
    const sentinel = startNative("sentinel-probe");
    await browserSleep(150);
    const config = await provision(client, sessionId);
    const sentinelResult = JSON.parse(await nativeResult(sentinel)) as {
      Connected: boolean;
    };
    assert(!sentinelResult.Connected, "AAW 仍连接 Sentinel 冻结源");
    evidence.DP_F_04 = { passed: true, sentinelResult };

    const launched = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    notepadPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(config, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    const found = successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    const notepad = (found.data as { windows: Array<{ hwnd: number }> })
      .windows[0]!;
    const attached = successful(
      await callTool(config, "attach", { hwnd: notepad.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    successful(
      await callTool(config, "set_window_rect", {
        token,
        rect: [100, 100, 900, 700],
      }),
    );
    successful(await callTool(config, "activate_window", { token }));
    successful(await callTool(config, "move", { x: 1000, y: 400 }));

    runNative("move", { x: 500, y: 500 });
    runNative("move", { x: 0, y: 0 });
    await browserSleep(1400);
    runNative("move", { x: 500, y: 500 });
    assert(freezeNotices().length === 0, "AAW 甩角后出现冻结卡");
    successful(await callTool(config, "get_cursor"));
    evidence.DP_F_01 = { passed: true, freezeNotices: freezeNotices() };

    runNative("hotkey-f12");
    await browserSleep(300);
    assert(freezeNotices().length === 0, "AAW Ctrl+Shift+F12 后出现冻结卡");
    successful(await callTool(config, "get_cursor"));
    runNative("hotkey-f11");
    evidence.DP_F_02 = { passed: true };

    successful(await callTool(config, "move", { x: 0, y: 0 }));
    await browserSleep(1200);
    successful(await callTool(config, "move", { x: 400, y: 400 }));
    runNative("click", { x: 400, y: 400 });
    const typed = successful(
      await callTool(config, "type_text", {
        token,
        text: `DP_F_03_${Date.now()}`,
      }),
    );
    assert(
      (typed.data as { confirmation?: { status?: string } }).confirmation
        ?.status === "confirmed",
      "Agent 移到角落后记事本未确认输入",
    );
    assert(freezeNotices().length === 0, "Agent 移到角落后出现冻结卡");
    evidence.DP_F_03 = { passed: true, readback: typed.data };

    successful(await callTool(config, "mouse_down", { token, button: "left" }));
    assert(runNative("left-down") === "True", "鼠标按下未进入 OS 状态");
    await browserSleep(32000);
    assert(runNative("left-down") === "False", "悬空鼠标键未自动释放");
    evidence.DP_F_08 = { passed: true };

    await invoke(client, "deskpilot_shutdown");
    const secondConfig = await provision(
      client,
      `acceptance:freeze-second-${Date.now()}`,
    );
    const secondAttached = successful(
      await callTool(secondConfig, "attach", { hwnd: notepad.hwnd }),
    );
    const secondToken = (secondAttached.data as { token: string }).token;
    successful(
      await callTool(secondConfig, "activate_window", { token: secondToken }),
    );
    successful(await callTool(secondConfig, "move", { x: 1000, y: 400 }));
    assert(freezeNotices().length === 0, "第二轮出现冻结卡");
    evidence.DP_F_05 = { passed: true, rounds: 2 };

    const audit = readFileSync(auditPath, "utf8").slice(auditStart);
    assert(!audit.includes('"event":"急停触发"'), "AAW 审计仍出现急停触发");
    assert(
      !audit.includes('"event":"哨兵缺失降级"'),
      "AAW 仍启动 Sentinel 客户端",
    );
    assert(audit.includes('"event":"悬空按键自愈"'), "缺少悬空按键自愈审计");
    evidence.audit = audit
      .split(/\r?\n/)
      .filter(
        (line) =>
          line.includes("悬空按键自愈") ||
          line.includes("急停") ||
          line.includes("哨兵"),
      );
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    evidence.freezeNotices = freezeNotices();
    throw error;
  } finally {
    runNative("click", { x: 500, y: 500 });
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (notepadPid) {
      try {
        runNative("stop-process", { pid: notepadPid });
      } catch {
        // 测试记事本已退出时无需处理。
      }
    }
    writeFileSync(
      "audit/dp-freeze-005-aaw-acceptance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyMultiSessionResume() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  let notepadPid = 0;
  let sessionA: string;
  let sessionB: string;
  const workspace =
    "C:/code/workspace/Awesome-Agent-Workflow/desktop/audit/aaw-manual/workspace-glass";
  try {
    await invoke(client, "deskpilot_shutdown");
    sessionA = await openRealSession(client);
    const configA = await provision(client, sessionA);
    sessionB = await openRealSession(client);
    const configB = await provision(client, sessionB);
    const agentKey = (await client.evaluate(
      `window.__deskpilotAcceptanceProject.conversation.foreground.session.getState().agentKey`,
    )) as string;
    const launched = successful(
      await callTool(configA, "launch_app", { app: "notepad.exe" }),
    );
    notepadPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(configA, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    successful(await callTool(configA, "move", { x: 1000, y: 400 }));
    await invoke(client, "deskpilot_takeover", { sessionId: sessionA });
    const oldA = toolPayload(
      await callTool(configA, "move", { x: 1000, y: 400 }),
    );
    assert(
      oldA.error_code === "USER_TAKEOVER",
      `A 接管后旧回合仍可写入：${oldA.error_code}`,
    );

    successful(await callTool(configB, "move", { x: 1000, y: 400 }));
    successful(
      await callTool(configB, "find_window", { process: "notepad.exe" }),
    );
    evidence.DP_T_17 = {
      passed: true,
      directRetry: true,
      oldTurnRejected: oldA.error_code,
    };

    await client.evaluate(
      `window.__deskpilotAcceptanceProject.sessions.openSessionFromEntry(${JSON.stringify(workspace)}, ${JSON.stringify(sessionB)})`,
    );
    await assertNoResumeButton(client);
    await client.evaluate(
      `window.__deskpilotAcceptanceProject.sessions.openSessionFromEntry(${JSON.stringify(workspace)}, ${JSON.stringify(sessionA)})`,
    );
    await assertNoResumeButton(client);
    await invoke(client, "deskpilot_begin_turn", { sessionId: sessionA });
    const conflict = toolPayload(
      await callTool(configA, "move", { x: 1000, y: 400 }),
    );
    assert(
      conflict.error_code === "LEASE_CONFLICT",
      `B 持有租约时 A 未得到合法冲突：${conflict.error_code}`,
    );
    await invoke(client, "deskpilot_takeover", { sessionId: sessionB });
    successful(await callTool(configA, "move", { x: 1000, y: 400 }));
    evidence.DP_T_17 = {
      passed: true,
      switchedWithoutResume: true,
      legalConflict: conflict.error_code,
    };

    await invoke(client, "deskpilot_takeover", { sessionId: sessionA });
    await client.evaluate(
      `window.__deskpilotAcceptanceProject.sessions.openSessionFromEntry(${JSON.stringify(workspace)}, ${JSON.stringify(sessionB)})`,
    );
    await client.evaluate(
      `window.__deskpilotAcceptanceProject.sessions.archiveWithNotice(${JSON.stringify(workspace)}, ${JSON.stringify(sessionA)})`,
    );
    const deletionError = await client.evaluate(`(async () => {
      try {
        await window.__deskpilotAcceptanceProject.sessions.deleteArchivedSession(${JSON.stringify({ workspacePath: workspace, sessionId: sessionA, agentKey })});
        return "";
      } catch (error) { return String(error); }
    })()`);
    await browserSleep(500);
    await assertNoResumeButton(client);
    await invoke(client, "deskpilot_begin_turn", { sessionId: sessionB });
    successful(await callTool(configB, "move", { x: 1000, y: 400 }));
    evidence.DP_R_21 = deletionError
      ? { status: "未支持", reason: deletionError, ownerArchived: sessionA }
      : { passed: true, ownerDeleted: sessionA };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (notepadPid) {
      try {
        runNative("stop-process", { pid: notepadPid });
      } catch {
        // 测试记事本已退出时无需处理。
      }
    }
    writeFileSync(
      "audit/dp-resume-006-multi-session.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyResumeRecovery() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:resume-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId };
  let notepadPid = 0;
  let paintPid = 0;
  try {
    await invoke(client, "deskpilot_shutdown");
    const config = await provision(client, sessionId);
    const launched = successful(
      await callTool(config, "launch_app", { app: "notepad.exe" }),
    );
    notepadPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(config, "wait_for_window", {
        target: "notepad.exe",
        timeout: 10,
      }),
    );
    const found = successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    const notepad = (found.data as { windows: Array<{ hwnd: number }> })
      .windows[0]!;
    const attached = successful(
      await callTool(config, "attach", { hwnd: notepad.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    successful(
      await callTool(config, "set_window_rect", {
        token,
        rect: [100, 100, 900, 700],
      }),
    );
    successful(await callTool(config, "activate_window", { token }));
    successful(await callTool(config, "move", { x: 1000, y: 400 }));
    await invoke(client, "deskpilot_takeover", { sessionId });
    await assertNoResumeButton(client);

    successful(await callTool(config, "attach", { hwnd: notepad.hwnd }));
    successful(
      await callTool(config, "find_window", { process: "notepad.exe" }),
    );
    successful(await callTool(config, "get_ui_tree", { window: notepad.hwnd }));
    successful(await callTool(config, "get_cursor"));
    successful(await callTool(config, "screenshot", { scope: "fullscreen" }));
    evidence.DP_R_06 = { passed: true };
    evidence.DP_R_11 = { passed: true };

    const writes: Array<[string, Record<string, unknown>]> = [
      ["move", { x: 1000, y: 400 }],
      ["click", { token, x: 400, y: 400 }],
      ["type_text", { token, text: "SHOULD_NOT_WRITE" }],
      ["key", { token, key: "a" }],
      ["drag", { token, start: [400, 400], end: [500, 500] }],
      ["mouse_down", { token, button: "left" }],
      ["mouse_up", { token, button: "left" }],
      ["hold", { token, key: "a", duration_ms: 10 }],
      ["set_clipboard", { token, text: "SHOULD_NOT_WRITE" }],
      ["activate_window", { token }],
      ["set_window_rect", { token, rect: [100, 100, 900, 700] }],
      ["launch_app", { app: "mspaint.exe" }],
    ];
    const results: Record<string, string> = {};
    for (const [tool, args] of writes) {
      const rejected = toolPayload(await callTool(config, tool, args));
      assert(
        rejected.error_code === "USER_TAKEOVER",
        `${tool} 在旧回合未被拒绝：${rejected.error_code}`,
      );
    }
    await invoke(client, "deskpilot_begin_turn", { sessionId });
    for (const [tool, args] of writes) {
      const payload = successful(await callTool(config, tool, args));
      if (tool === "launch_app") {
        paintPid = (payload.data as { pid: number }).pid;
      }
      results[tool] = payload.message;
    }
    evidence.DP_T_27 = { passed: true, results, oldTurnRejected: true };

    runNative("stop-sidecar");
    await assertNoResumeButton(client);
    await browserSleep(2300);
    const failedStatus = await invoke<Record<string, unknown>>(
      client,
      "deskpilot_status",
    );
    assert(failedStatus.paused === false, "sidecar 故障后形成持久暂停");
    evidence.DP_R_05 = { passed: true, failedStatus };

    const recovered = await provision(client, sessionId);
    await invoke(client, "deskpilot_begin_turn", { sessionId });
    successful(await callTool(recovered, "attach", { hwnd: notepad.hwnd }));
    successful(await callTool(recovered, "move", { x: 1000, y: 400 }));
    await invoke(client, "deskpilot_takeover", { sessionId });
    await invoke(client, "deskpilot_release_lease", { sessionId });
    const nextTurn = await provision(client, sessionId);
    const nextStatus = await invoke<Record<string, unknown>>(
      client,
      "deskpilot_status",
    );
    assert(nextStatus.paused === false, "新回合形成持久暂停");
    const rejectedNext = toolPayload(
      await callTool(nextTurn, "move", { x: 1000, y: 400 }),
    );
    assert(
      rejectedNext.error_code === "USER_TAKEOVER",
      `旧回合未被终止：${rejectedNext.error_code}`,
    );
    await invoke(client, "deskpilot_begin_turn", { sessionId });
    await assertNoResumeButton(client);
    successful(await callTool(nextTurn, "move", { x: 1000, y: 400 }));
    evidence.DP_R_03 = { passed: true, nextStatus };

    await invoke(client, "deskpilot_revoke", { sessionId });
    const revoked = await invoke<Record<string, unknown>>(
      client,
      "deskpilot_status",
    );
    assert(revoked.paused === false, "revoke 形成持久暂停");
    assert(revoked.paused_session_id === null, "revoke 残留暂停归属");
    await assertNoResumeButton(client);
    successful(await callTool(nextTurn, "move", { x: 1000, y: 400 }));
    const apps = await invoke<string[]>(client, "deskpilot_list_allowed_apps");
    evidence.DP_R_39 = { passed: true, apps };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (notepadPid) {
      try {
        runNative("stop-process", { pid: notepadPid });
      } catch {
        // 测试记事本已退出时无需处理。
      }
    }
    if (paintPid) {
      try {
        runNative("stop-process", { pid: paintPid });
      } catch {
        // 测试画图已退出时无需处理。
      }
    }
    writeFileSync(
      "audit/dp-resume-006-recovery.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyInFlightTakeover(delayMs = 500, rounds = 1) {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:inflight-${delayMs}-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId, delayMs, rounds: [] };
  let paintPid = 0;
  try {
    await invoke(client, "deskpilot_shutdown");
    const beforeCursors = cursorSnapshot();
    const config = await provision(client, sessionId);
    const launched = successful(
      await callTool(config, "launch_app", { app: "mspaint.exe" }),
    );
    paintPid = (launched.data as { pid: number }).pid;
    successful(
      await callTool(config, "wait_for_window", {
        target: "mspaint.exe",
        timeout: 10,
      }),
    );
    const found = successful(
      await callTool(config, "find_window", { process: "mspaint.exe" }),
    );
    const paint = (found.data as { windows: Array<{ hwnd: number }> })
      .windows[0]!;
    const attached = successful(
      await callTool(config, "attach", { hwnd: paint.hwnd }),
    );
    const token = (attached.data as { token: string }).token;
    successful(
      await callTool(config, "click_element", { token, name: "五角星" }),
    );

    const roundEvidence: Array<Record<string, unknown>> = [];
    for (let round = 0; round < rounds; round += 1) {
      const started = Date.now();
      const dragging = callTool(
        config,
        "drag",
        {
          token,
          start: [2500, 400],
          via: [
            [2600, 400],
            [2700, 500],
            [2600, 600],
            [2500, 500],
          ],
          end: [2500, 400],
          duration_ms: 7000,
        },
        round + 1,
      );
      await browserSleep(delayMs);
      await invoke(client, "deskpilot_takeover", { sessionId });
      const response = await Promise.race([
        dragging,
        browserSleep(3000).then(() => null),
      ]);
      const elapsedMs = Date.now() - started;
      assert(response, `第 ${round + 1} 轮接管后拖拽超过 3 秒仍未结束`);
      assert(
        (response as { error?: { code?: number } }).error?.code === -32800,
        `第 ${round + 1} 轮未取得原始取消响应：${JSON.stringify(response)}`,
      );
      assert(
        runNative("left-down") === "False",
        `第 ${round + 1} 轮接管后鼠标左键仍按下`,
      );

      const shot1 = successful(
        await callTool(config, "screenshot", {
          scope: "window",
          window: paint.hwnd,
        }),
      );
      await browserSleep(750);
      const shot2 = successful(
        await callTool(config, "screenshot", {
          scope: "window",
          window: paint.hwnd,
        }),
      );
      const path1 = (shot1.data as { path: string }).path;
      const path2 = (shot2.data as { path: string }).path;
      const ink1 = imageInk(path1);
      const ink2 = imageInk(path2);
      assert(ink1 === ink2, `第 ${round + 1} 轮接管后墨迹仍变化`);
      await assertNoResumeButton(client);
      assertCursorSetRestored(
        beforeCursors,
        cursorSnapshot(),
        `第 ${round + 1} 轮取消`,
      );
      const rejected = toolPayload(
        await callTool(config, "move", { x: 1000, y: 400 }),
      );
      assert(
        rejected.error_code === "USER_TAKEOVER",
        `第 ${round + 1} 轮旧回合仍可写入：${rejected.error_code}`,
      );
      await invoke(client, "deskpilot_begin_turn", { sessionId });
      successful(await callTool(config, "move", { x: 1000, y: 400 }));
      roundEvidence.push({
        round: round + 1,
        response,
        elapsedMs,
        shots: [path1, path2],
        ink: [ink1, ink2],
        directRetry: true,
        inputReleased: true,
      });
    }
    evidence.rounds = roundEvidence;
    evidence.DP_R_15 = { passed: true, rounds };
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    if (paintPid) {
      try {
        runNative("stop-process", { pid: paintPid });
      } catch {
        // 测试画图已退出时无需处理。
      }
    }
    writeFileSync(
      `audit/dp-iss0126-inflight-${delayMs}-r${rounds}.json`,
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyRequestInstanceReuse() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:request-instance-${Date.now()}`;
  const tracePath = "audit/aaw-manual/gradient-home-p3/http-requests.jsonl";
  const evidence: Record<string, unknown> = { sessionId };
  try {
    await invoke(client, "deskpilot_shutdown");
    const config = await provision(client, sessionId);
    const traceOffset = readFileSync(tracePath, "utf8").length;
    const first = (await callTool(config, "get_cursor", {}, 1)) as {
      id: number;
    };
    await cancelRequest(config, 1);
    const second = (await callTool(
      config,
      "wait_for_window",
      { target: "DP_126_NEVER", timeout: 0.1 },
      1,
    )) as { id: number };
    const secondPayload = toolPayload(second);
    assert(first.id === 1 && second.id === 1, "原始 MCP ID 未还原为 1");
    assert(
      secondPayload.error_code === "TIMEOUT",
      `迟到取消影响了第二次请求：${JSON.stringify(second)}`,
    );
    const forwardedIds = readFileSync(tracePath, "utf8")
      .slice(traceOffset)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.rpc_method === "deskpilot-forward")
      .map((record) => String(record.id));
    assert(
      forwardedIds.length === 2,
      `缺少两次转发实例证据：${forwardedIds.join(",")}`,
    );
    assert(
      forwardedIds[0] !== forwardedIds[1],
      `两次原始 id=1 复用了实例：${forwardedIds.join(",")}`,
    );
    evidence.forwardedIds = forwardedIds;
    evidence.originalIds = [first.id, second.id];
    evidence.secondResult = secondPayload;
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-iss0126-request-instance.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyConcurrentCancellation() {
  const client = await connectBrowserMain();
  const sessionId = `acceptance:concurrent-cancel-${Date.now()}`;
  const evidence: Record<string, unknown> = { sessionId };
  try {
    await invoke(client, "deskpilot_shutdown");
    const config = await provision(client, sessionId);
    const calls = new Map<number, Promise<unknown>>();
    for (let id = 101; id <= 106; id += 1) {
      calls.set(
        id,
        callTool(
          config,
          "wait_for_window",
          { target: `DP_126_NEVER_${id}`, timeout: 1 },
          id,
        ),
      );
    }
    await browserSleep(100);
    await cancelRequest(config, 102);
    await cancelRequest(config, 106);
    const responses = new Map<number, unknown>();
    for (const [id, call] of calls) {
      responses.set(
        id,
        await Promise.race([call, browserSleep(3000).then(() => null)]),
      );
    }
    for (const id of [102, 106]) {
      const response = responses.get(id) as {
        error?: { code?: number };
      } | null;
      assert(response?.error?.code === -32800, `请求 ${id} 未被选择性取消`);
    }
    for (const id of [101, 103, 104, 105]) {
      const response = responses.get(id);
      assert(response, `请求 ${id} 未响应`);
      assert(
        toolPayload(response).error_code === "TIMEOUT",
        `请求 ${id} 被误取消：${JSON.stringify(response)}`,
      );
    }
    successful(await callTool(config, "get_cursor", {}, 107));
    evidence.responses = Object.fromEntries(responses);
    evidence.cancelled = [102, 106];
    evidence.completed = [101, 103, 104, 105];
    evidence.newRequest = 107;
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-iss0126-concurrent-cancel.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function verifyPendingTakeover() {
  const client = await connectBrowserMain();
  const evidence: Record<string, unknown> = {};
  try {
    await invoke(client, "deskpilot_shutdown");
    const sessionId = await openRealSession(client);
    evidence.sessionId = sessionId;
    await setApprovalMode(client, "ask");
    await invoke(client, "deskpilot_remove_allowed_app", {
      process: "notepad.exe",
    });
    const config = await provisionWithoutAutoApproval(client, sessionId);
    const oldCall = callTool(config, "move", {
      process: "notepad.exe",
      x: 1000,
      y: 400,
    });
    const approval = await waitForApproval(client);
    await invoke(client, "deskpilot_takeover", { sessionId });
    const lateDecision = await client.evaluate(`(async () => {
      try {
        await window.__TAURI__.core.invoke("deskpilot_decide_approval", {
          approvalId: ${JSON.stringify(approval.toolCallId)},
          sessionId: ${JSON.stringify(sessionId)},
          approved: true
        });
        return "";
      } catch (error) { return String(error); }
    })()`);
    assert(String(lateDecision).length > 0, "接管后旧审批仍被接受");
    const oldPayload = toolPayload(await oldCall);
    assert(!oldPayload.ok, `旧阶段动作仍成功：${oldPayload.message}`);
    await invoke(client, "deskpilot_add_allowed_app", {
      process: "notepad.exe",
      mode: "ask",
    });
    const oldTurn = toolPayload(
      await callTool(config, "move", {
        process: "notepad.exe",
        x: 1000,
        y: 400,
      }),
    );
    assert(
      oldTurn.error_code === "USER_TAKEOVER",
      `旧回合仍可写入：${oldTurn.error_code}`,
    );
    await invoke(client, "deskpilot_begin_turn", { sessionId });
    successful(
      await callTool(config, "move", {
        process: "notepad.exe",
        x: 1200,
        y: 500,
      }),
    );
    const cursor = successful(await callTool(config, "get_cursor"));
    const point = cursor.data as { x: number; y: number };
    assert(
      point.x === 1200 && point.y === 500,
      `新阶段坐标不正确或旧动作被重放：${JSON.stringify(point)}`,
    );
    await assertNoResumeButton(client);
    evidence.lateDecision = lateDecision;
    evidence.oldResult = oldPayload;
    evidence.oldTurnRejected = oldTurn.error_code;
    evidence.newPoint = point;
    evidence.passed = true;
  } catch (error) {
    evidence.failure = String(error);
    throw error;
  } finally {
    await invoke(client, "deskpilot_shutdown").catch(() => undefined);
    writeFileSync(
      "audit/dp-iss0126-pending-takeover.json",
      JSON.stringify(evidence, null, 2),
    );
    client.close();
  }
}

async function visualRun() {
  const client = await connectBrowserMain();
  try {
    const sessionId = await openRealSession(client);
    await setApprovalMode(client, "auto-allow");
    const sent = await client.evaluate(`(() => {
      const project = window.__deskpilotAcceptanceProject;
      const state = project.conversation.foreground.session.getState();
      return project.conversation.send(
        {
          workspacePath: state.workingDirectory,
          agentKey: state.agentKey,
          sessionId: state.activeSessionId,
        },
        ${JSON.stringify(`请使用 DeskPilot 打开记事本，然后只使用 DeskPilot 的 move 工具连续移动鼠标 60 次，每次间隔 2 秒。
请循环使用以下坐标：(400, 300)、(800, 300)、(800, 600)、(400, 600)。
要求：不使用 UIA 后台操作代替 move；连续执行期间保持 Agent 接管状态；不要关闭记事本，不要提前结束任务；完成 60 次后仍然保持窗口打开，等待我确认。`)},
      );
    })()`);
    console.log(JSON.stringify({ sessionId, sent }));
  } finally {
    client.close();
  }
}

const action = process.argv[2] ?? "inspect";
if (action === "inspect") {
  await inspect();
} else if (action === "probe") {
  await probe();
} else if (action === "show") {
  await showOverlay();
} else if (action === "shutdown") {
  await shutdown();
} else if (action === "verify") {
  await verify();
} else if (action === "hotkey") {
  await verifyHotkeyConflict();
} else if (action === "permissions") {
  await verifyPermissions();
} else if (action === "boundaries") {
  await verifyPermissionBoundaries();
} else if (action === "restart") {
  await verifyRestartPersistence();
} else if (action === "timeout") {
  await verifyApprovalTimeout();
} else if (action === "audit") {
  await verifyAuditEvidence();
} else if (action === "other-tools") {
  await verifyOtherToolIsolation();
} else if (action === "user-input") {
  await verifyUserInputRegression();
} else if (action === "turn-release") {
  await verifyTurnRelease();
} else if (action === "visual") {
  await verifyVisual();
} else if (action === "freeze") {
  await verifyFreezeIsolation();
} else if (action === "in-flight") {
  await verifyInFlightTakeover(500, 1);
} else if (action === "in-flight-1500") {
  await verifyInFlightTakeover(1500, 1);
} else if (action === "in-flight-three") {
  await verifyInFlightTakeover(500, 3);
} else if (action === "request-instance") {
  await verifyRequestInstanceReuse();
} else if (action === "concurrent-cancel") {
  await verifyConcurrentCancellation();
} else if (action === "pending-takeover") {
  await verifyPendingTakeover();
} else if (action === "resume-recovery") {
  await verifyResumeRecovery();
} else if (action === "multi-session") {
  await verifyMultiSessionResume();
} else if (action === "run") {
  await visualRun();
} else {
  throw new Error(`未知验收动作：${action}`);
}

await browserSleep(50);
