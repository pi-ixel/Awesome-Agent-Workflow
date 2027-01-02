import { resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  browserPages,
  browserSleep,
  BrowserCdpClient,
} from "./browserCdpClient.ts";

// 黑盒：只使用 AAW Tauri、MCP HTTP、CDP、Win32 与真实会话外表面，不 import 生产函数。
// 每个用例独立清理 sidecar/fixture；失败被记录后继续下一项，禁止用首项成功代表全部通过。

type HttpConfig = { url: string; headers: Record<string, string> };
type ToolPayload = {
  ok: boolean;
  error_code: string;
  message: string;
  data: Record<string, unknown> | null;
};
type NativeOverlay = {
  Hwnd: number;
  Left: number;
  Top: number;
  Right: number;
  Bottom: number;
};
type CaseResult = { passed: boolean; error?: string; evidence?: unknown };

const fixturePath =
  "C:/code/workspace/deskpilot/tests/fixtures/uia-patterns.ps1";
const outputPath = "C:/code/workspace/deskpilot/audit/iss0127/p1-blackbox.json";
const results: Record<string, CaseResult> = existsSync(outputPath)
  ? (JSON.parse(readFileSync(outputPath, "utf8")) as Record<string, CaseResult>)
  : {};

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "headers")
        .map(([key, item]) => [
          key,
          key === "Authorization" ? "<redacted>" : sanitize(item),
        ]),
    );
  }
  return value;
}
const fixtures = new Set<number>();
let client: BrowserCdpClient;
let autoApprove = true;
let currentSession = "";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function payload(response: unknown): ToolPayload {
  const value = response as {
    result?: { content?: Array<{ text?: string }> };
  };
  const text = value.result?.content?.[0]?.text;
  if (!text) throw new Error(`MCP 缺少文本结果：${JSON.stringify(response)}`);
  return JSON.parse(text) as ToolPayload;
}

async function callTool(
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

async function invoke<T>(command: string, args: Record<string, unknown> = {}) {
  return (await client.evaluate(
    `window.__TAURI__.core.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`,
  )) as T;
}

function nativeOverlays(): NativeOverlay[] {
  const script = `
Add-Type -TypeDefinition '
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Iss127AcceptanceNative {
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
';
$rows = New-Object System.Collections.Generic.List[object];
[Iss127AcceptanceNative]::EnumWindows({ param($h,$p)
  $pidValue = 0;
  [Iss127AcceptanceNative]::GetWindowThreadProcessId($h,[ref]$pidValue) | Out-Null;
  $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue;
  if ($proc -and $proc.ProcessName -eq 'desktop') {
    $text = New-Object System.Text.StringBuilder 512;
    [Iss127AcceptanceNative]::GetWindowText($h,$text,$text.Capacity) | Out-Null;
    if ($text.ToString() -eq 'Tauri App') {
      $rect = New-Object Iss127AcceptanceNative+RECT;
      [Iss127AcceptanceNative]::GetWindowRect($h,[ref]$rect) | Out-Null;
      $rows.Add([pscustomobject]@{ Hwnd=$h.ToInt64(); Left=$rect.Left; Top=$rect.Top; Right=$rect.Right; Bottom=$rect.Bottom });
    }
  }
  return $true;
}, [IntPtr]::Zero) | Out-Null;
$rows | ConvertTo-Json -Compress;
`;
  const text = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 20000 },
  ).trim();
  if (!text) return [];
  const parsed = JSON.parse(text) as NativeOverlay | NativeOverlay[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function windowRect(hwnd: number) {
  const script = `Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public static class Iss127Rect {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
';
$rect = New-Object Iss127Rect+RECT;
[Iss127Rect]::GetWindowRect([IntPtr]${hwnd}, [ref]$rect) | Out-Null;
$rect | ConvertTo-Json -Compress`;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return JSON.parse(output) as {
    Left: number;
    Top: number;
    Right: number;
    Bottom: number;
  };
}

function foregroundWindow() {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class Fg { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }'; [Fg]::GetForegroundWindow().ToInt64()",
    ],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return Number(output);
}

function processExists(pid: number) {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { 'true' } else { 'false' }`,
    ],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return output === "true";
}

function mainWindowExists() {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$item = Get-Process desktop -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($item) { 'true' } else { 'false' }",
    ],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return output === "true";
}

function cursorSnapshot() {
  const script = `
Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public static class Iss127Cursor {
  [DllImport("user32.dll")] public static extern IntPtr GetCursor();
  [DllImport("user32.dll", EntryPoint="LoadCursorW", CharSet=CharSet.Unicode)] public static extern IntPtr LoadCursor(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool GetIconInfo(IntPtr h, out ICONINFO info);
  [DllImport("gdi32.dll")] public static extern int GetBitmapBits(IntPtr bitmap, int count, byte[] bits);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr value);
  public struct ICONINFO { public bool IsIcon; public int XHotspot; public int YHotspot; public IntPtr Mask; public IntPtr Color; }
}
';
function Read-Bits($handle) {
  $info = New-Object Iss127Cursor+ICONINFO;
  if (-not [Iss127Cursor]::GetIconInfo($handle,[ref]$info)) { throw "GetIconInfo 失败" }
  $mask = New-Object byte[] 256;
  $color = New-Object byte[] 256;
  if ($info.Mask -ne [IntPtr]::Zero) {
    [Iss127Cursor]::GetBitmapBits($info.Mask,256,$mask) | Out-Null;
    [Iss127Cursor]::DeleteObject($info.Mask) | Out-Null;
  }
  if ($info.Color -ne [IntPtr]::Zero) {
    [Iss127Cursor]::GetBitmapBits($info.Color,256,$color) | Out-Null;
    [Iss127Cursor]::DeleteObject($info.Color) | Out-Null;
  }
  return [pscustomobject]@{ Mask=[int[]]$mask; Color=[int[]]$color };
}
$ids = 32512,32513,32514,32515,32516,32640,32641,32642,32643,32644,32645,32646,32648,32649,32650,32651;
$rows = New-Object System.Collections.Generic.List[object];
foreach ($id in $ids) {
  $handle = [Iss127Cursor]::LoadCursor([IntPtr]::Zero,$id);
  if ($handle -eq [IntPtr]::Zero) {
    $rows.Add([pscustomobject]@{ Id=$id; Available=$false; Mask=@(); Color=@() });
  } else {
    $bits = Read-Bits $handle;
    $rows.Add([pscustomobject]@{ Id=$id; Available=$true; Mask=$bits.Mask; Color=$bits.Color });
  }
}
$current = Read-Bits ([Iss127Cursor]::GetCursor());
[pscustomobject]@{ Cursors=$rows; Current=$current } | ConvertTo-Json -Compress -Depth 4;
`;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 20000 },
  ).trim();
  return JSON.parse(output) as {
    Cursors: Array<{
      Id: number;
      Available: boolean;
      Mask: number[];
      Color: number[];
    }>;
    Current: { Mask: number[]; Color: number[] };
  };
}

function transparentCursor(bits: { Mask: number[]; Color: number[] }) {
  return (
    bits.Mask.length === 256 &&
    bits.Mask.slice(0, 128).every((value) => value === 0xff) &&
    bits.Mask.slice(128).every((value) => value === 0) &&
    bits.Color.every((value) => value === 0)
  );
}

function pixels(
  path: string,
  points: Array<{ x: number; y: number }>,
  origin: number[],
) {
  const script = `
Add-Type -AssemblyName System.Drawing;
$bitmap = [System.Drawing.Bitmap]::FromFile('${path.replaceAll("'", "''")}');
try {
  $points = '${JSON.stringify(points).replaceAll("'", "''")}' | ConvertFrom-Json;
  $originX = ${origin[0]};
  $originY = ${origin[1]};
  $rows = @($points | ForEach-Object {
    $pixel = $bitmap.GetPixel($_.x - $originX, $_.y - $originY);
    [pscustomobject]@{ X=$_.x; Y=$_.y; R=$pixel.R; G=$pixel.G; B=$pixel.B }
  });
  $rows | ConvertTo-Json -Compress;
} finally {
  $bitmap.Dispose();
}
`;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return JSON.parse(output) as unknown[];
}

function activationId(status: Record<string, unknown>) {
  const sessions = status.control_sessions as Array<{ activation_id: string }>;
  assert(
    Array.isArray(sessions) && sessions.length > 0,
    "当前 activation_id 缺失",
  );
  return sessions[0]!.activation_id;
}

function controlEvents() {
  const root = process.env.AAW_DESKPILOT_HOME;
  assert(root, "必须使用隔离 AAW_DESKPILOT_HOME");
  const path = `${root}/control-events.jsonl`;
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8");
}

async function provision(sessionId: string) {
  currentSession = sessionId;
  await client.evaluate(`(() => {
    window.__iss127AutoApprove = ${autoApprove ? "true" : "false"};
    if (window.__iss127ApprovalListener) return true;
    window.__iss127ApprovalListener = window.__TAURI__.event.listen(
      "deskpilot://approval",
      async ({ payload }) => {
        window.__iss127ApprovalEvents = window.__iss127ApprovalEvents || [];
        window.__iss127ApprovalEvents.push(payload);
        if (window.__iss127AutoApprove !== false) {
          window.__iss127AutoDecisions = window.__iss127AutoDecisions || [];
          window.__iss127AutoDecisions.push(payload.approval_id);
          await window.__TAURI__.core.invoke("deskpilot_decide_approval", {
            approvalId: payload.approval_id,
            sessionId: payload.session_id,
            approved: true,
          });
        }
      },
    );
    return true;
  })()`);
  return invoke<HttpConfig>("deskpilot_provision", { sessionId });
}

async function approvalSnapshot() {
  return (await client.evaluate(
    `window.__iss127ApprovalEvents || []`,
  )) as Array<Record<string, unknown>>;
}

async function clearApprovalSnapshot() {
  await client.evaluate(`window.__iss127ApprovalEvents = []`);
}

async function withFixture<T>(
  config: HttpConfig,
  body: (token: string, fixturePid: number) => Promise<T>,
) {
  const fixture = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-STA", "-File", fixturePath],
    { stdio: "ignore" },
  );
  const pid = fixture.pid!;
  fixtures.add(pid);
  try {
    let token = "";
    for (let attempt = 0; attempt < 50; attempt += 1) {
      await browserSleep(200);
      const attached = payload(
        await callTool(
          config,
          "attach",
          { title: "DeskPilot UIA Patterns" },
          100 + attempt,
        ),
      );
      if (attached.ok) {
        token = attached.data?.token as string;
        break;
      }
      if (attached.error_code !== "TARGET_NOT_FOUND") {
        throw new Error(`${attached.error_code}: ${attached.message}`);
      }
    }
    assert(token, "合成 UIA 窗口未就绪");
    return await body(token, pid);
  } finally {
    try {
      execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 10000,
      });
    } catch (error) {
      void error;
    }
    fixtures.delete(pid);
  }
}

async function withCase(
  id: string,
  body: (config: HttpConfig, sessionId: string) => Promise<unknown>,
) {
  const sessionId = `acceptance:iss127-${id}-${Date.now()}`;
  await clearApprovalSnapshot();
  try {
    const config = await provision(sessionId);
    const evidence = await body(config, sessionId);
    results[id] = { passed: true, evidence: sanitize(evidence) };
  } catch (error) {
    results[id] = { passed: false, error: String(error) };
  } finally {
    for (const pid of fixtures) {
      try {
        execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          timeout: 10000,
        });
      } catch (error) {
        void error;
      }
    }
    fixtures.clear();
    await invoke("deskpilot_shutdown").catch(() => undefined);
    writeFileSync(outputPath, JSON.stringify(results, null, 2));
  }
}

async function uiaCase(
  id: string,
  tool: "click_element" | "type_element" | "scroll",
  args: Record<string, unknown>,
  verify: (
    response: ToolPayload,
    config: HttpConfig,
    token: string,
  ) => Promise<void> | void,
) {
  await withCase(id, async (config) => {
    return withFixture(config, async (token) => {
      const response = payload(
        await callTool(config, tool, { token, ...args }, 1),
      );
      assert(response.ok, `${response.error_code}: ${response.message}`);
      assert(nativeOverlays().length >= 2, "UIA 写入后未创建原生提示窗");
      assert(
        (await invoke<Record<string, unknown>>("deskpilot_status"))["lease"] ===
          null,
        "UIA 创建物理 Lease",
      );
      await verify(response, config, token);
      return { response, overlays: nativeOverlays() };
    });
  });
}

async function openRealSession() {
  const workspace =
    process.env.AAW_ACCEPTANCE_WORKSPACE ??
    resolve(import.meta.dirname, "../audit/aaw-manual/workspace-glass");
  return (await client.evaluate(`(async () => {
    const url = performance.getEntriesByType("resource")
      .map((entry) => entry.name)
      .find((name) => name.includes("mainRuntime.ts"));
    const { readDesktopProjectService } = await import(url);
    const project = readDesktopProjectService();
    if (!project) throw new Error("AAW 项目服务未就绪");
    window.__iss127Project = project;
    const result = await project.sessions.openSession(
      ${JSON.stringify(workspace)},
      { forceNew: true },
    );
    return result.sessionId;
  })()`)) as string;
}

async function setApprovalMode(mode: "ask" | "auto-allow") {
  await client.evaluate(
    `window.__iss127Project.preferences.setApprovalMode(${JSON.stringify(mode)})`,
  );
}

async function sendUserPrompt(sessionId: string) {
  await client.evaluate(`(() => {
    const project = window.__iss127Project;
    if (!window.__iss127InvokeLog) {
      window.__iss127InvokeLog = [];
      const original = window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke = async (command, args) => {
        window.__iss127InvokeLog.push({ command, args });
        return original(command, args);
      };
    }
    const state = project.conversation.foreground.session.getState();
    return project.conversation.send(
      {
        workspacePath: state.workingDirectory,
        agentKey: state.agentKey,
        sessionId: ${JSON.stringify(sessionId)},
      },
      "请只回答收到，不要调用任何工具。",
    );
  })()`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const log = (await client.evaluate(
      `window.__iss127InvokeLog || []`,
    )) as Array<{ command: string; args: { sessionId?: string } }>;
    if (
      log.some(
        (entry) =>
          entry.command === "deskpilot_begin_turn" &&
          entry.args.sessionId === sessionId,
      )
    ) {
      return log;
    }
    await browserSleep(100);
  }
  throw new Error("真实用户新消息未实际 dispatch begin_turn");
}

async function runUiaPatterns() {
  await uiaCase(
    "B01",
    "click_element",
    { name: "Invoke Target", control_type: "Button" },
    async (_response, config, token) => {
      const tree = payload(
        await callTool(config, "get_ui_tree", { window: token }, 2),
      );
      const elements = tree.data?.elements as Array<{ name: string }>;
      assert(
        elements.some((element) => element.name === "Invoke Count 1"),
        "Invoke 计数未变为 1",
      );
    },
  );
  await uiaCase(
    "B02",
    "click_element",
    { name: "Item B", control_type: "ListItem" },
    (response) => {
      assert(
        response.data?.confirmation &&
          (response.data.confirmation as Record<string, unknown>).status ===
            "confirmed",
        "SelectionItem 未确认",
      );
    },
  );
  await uiaCase(
    "B03",
    "click_element",
    { name: "Toggle Target", control_type: "CheckBox" },
    (response) => {
      assert(
        response.data?.toggle_state === 1,
        `Toggle 状态异常：${JSON.stringify(response.data)}`,
      );
    },
  );
  await uiaCase(
    "B04",
    "click_element",
    { name: "Expand Target", control_type: "TreeItem" },
    (response) => {
      assert(
        response.data?.expand_collapse_state === 2,
        `TreeItem 未展开：${JSON.stringify(response.data)}`,
      );
    },
  );
  await uiaCase(
    "B05",
    "type_element",
    { name: "Edit Target", text: "ISS127_SYNTHETIC" },
    (response) => {
      const confirmation = response.data?.confirmation as Record<
        string,
        unknown
      >;
      assert(
        confirmation.status === "confirmed" &&
          confirmation.source === "ValuePattern",
        "ValuePattern 未确认",
      );
    },
  );
  await uiaCase(
    "B06",
    "type_element",
    { name: "Range Target", text: "37" },
    (response) => {
      assert(
        response.data?.value === 37,
        `RangeValue 不是 37：${JSON.stringify(response.data)}`,
      );
    },
  );
  await uiaCase(
    "B07",
    "scroll",
    { name: "Scroll Target", direction: "down", amount: 1 },
    (response) => {
      assert(
        response.data?.after_percent !== response.data?.before_percent,
        "ScrollPattern 未滚动",
      );
    },
  );
}

async function runOtherTools() {
  await withCase("B08A", async (config) => {
    const launched = payload(
      await callTool(config, "launch_app", { app: "mspaint.exe" }, 1),
    );
    assert(launched.ok, `${launched.error_code}: ${launched.message}`);
    const pid = launched.data?.pid as number;
    assert(processExists(pid), `launch_app 进程不存在：${pid}`);
    fixtures.add(pid);
    assert(nativeOverlays().length >= 2, "launch_app 未显示提示层");
    return { pid, overlays: nativeOverlays() };
  });
  await withCase("B08B", async (config) => {
    return withFixture(config, async (token, pid) => {
      const response = payload(
        await callTool(config, "activate_window", { token }, 1),
      );
      assert(response.ok, `${response.error_code}: ${response.message}`);
      assert(nativeOverlays().length >= 2, "activate_window 未显示提示层");
      const target = findWindowByTitle("DeskPilot UIA Patterns");
      assert(
        foregroundWindow() === target.Hwnd,
        "activate_window 未将目标置前台",
      );
      return {
        pid,
        foreground: foregroundWindow(),
        overlays: nativeOverlays(),
      };
    });
  });
  await withCase("B08C", async (config) => {
    return withFixture(config, async (token) => {
      const rect = [100, 100, 740, 580];
      const response = payload(
        await callTool(config, "set_window_rect", { token, rect }, 1),
      );
      assert(response.ok, `${response.error_code}: ${response.message}`);
      assert(nativeOverlays().length >= 2, "set_window_rect 未显示提示层");
      const actual = windowRect(
        findWindowByTitle("DeskPilot UIA Patterns").Hwnd,
      );
      assert(
        actual.Left === 100 &&
          actual.Top === 100 &&
          actual.Right === 740 &&
          actual.Bottom === 580,
        `窗口矩形不符：${JSON.stringify(actual)}`,
      );
      return { actual, overlays: nativeOverlays() };
    });
  });
  await withCase("B08D", async (config) => {
    return withFixture(config, async (token) => {
      const previous = payload(await callTool(config, "get_clipboard", {}, 1));
      try {
        const response = payload(
          await callTool(
            config,
            "set_clipboard",
            { token, text: "ISS127_SYNTHETIC" },
            2,
          ),
        );
        assert(response.ok, `${response.error_code}: ${response.message}`);
        assert(nativeOverlays().length >= 2, "set_clipboard 未显示提示层");
        const current = payload(await callTool(config, "get_clipboard", {}, 3));
        assert(current.data?.text === "ISS127_SYNTHETIC", "剪贴板读回不符");
        return { text: current.data.text, overlays: nativeOverlays() };
      } finally {
        if (previous.ok && typeof previous.data?.text === "string") {
          await callTool(
            config,
            "set_clipboard",
            { token, text: previous.data.text },
            4,
          );
        }
      }
    });
  });
}

function findWindowByTitle(title: string) {
  const script = `
Add-Type -AssemblyName UIAutomationClient;
Add-Type -AssemblyName UIAutomationTypes;
$root = [System.Windows.Automation.AutomationElement]::RootElement;
$condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '${title}');
$item = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition);
if (-not $item) { throw '窗口不存在' }
[pscustomobject]@{ Hwnd=$item.Current.NativeWindowHandle } | ConvertTo-Json -Compress`;
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 10000 },
  ).trim();
  return JSON.parse(output) as { Hwnd: number };
}

async function runCdp() {
  await withCase("B09", async (config) => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(
        `<!doctype html><html><body><button id="b" onclick="window.count=1">Click Target</button><input id="e" aria-label="Edit Target" value=""></body></html>`,
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert(address && typeof address === "object", "CDP 测试服务端口无效");
    try {
      const snapshot = payload(
        await callTool(
          config,
          "deskpilot_browser_snapshot",
          { detail: "targets" },
          1,
        ),
      );
      const target = (
        snapshot.data?.targets as Array<{ target_id: string }>
      )[0];
      assert(target?.target_id, "共管浏览器 target_id 缺失");
      const localAppData = process.env.LOCALAPPDATA;
      assert(localAppData, "CDP 验收必须使用隔离 LOCALAPPDATA");
      const portText = readFileSync(
        `${localAppData}/DeskPilot/browser-profile/DevToolsActivePort`,
        "utf8",
      ).split(/\r?\n/)[0]!;
      const targets = (await (
        await fetch(`http://127.0.0.1:${portText}/json/list`)
      ).json()) as Array<{
        id: string;
        url: string;
        webSocketDebuggerUrl: string;
      }>;
      const page = targets.find(
        (candidate) => candidate.id === target.target_id,
      );
      assert(page, "CDP 页面目标不存在");
      const cdp = await BrowserCdpClient.connect({
        url: page.url,
        webSocketDebuggerUrl: page.webSocketDebuggerUrl,
      });
      try {
        await cdp.evaluate(
          `location.href = ${JSON.stringify(`http://127.0.0.1:${address.port}/`)}`,
        );
        await browserSleep(400);
        const clicked = payload(
          await callTool(
            config,
            "deskpilot_browser_click",
            { target_id: target.target_id, name: "Click Target" },
            2,
          ),
        );
        assert(clicked.ok, `${clicked.error_code}: ${clicked.message}`);
        const typed = payload(
          await callTool(
            config,
            "deskpilot_browser_type",
            {
              target_id: target.target_id,
              name: "Edit Target",
              text: "ISS127_SYNTHETIC",
            },
            3,
          ),
        );
        assert(typed.ok, `${typed.error_code}: ${typed.message}`);
        assert(nativeOverlays().length >= 2, "CDP 写入未显示提示层");
        const dom = (await cdp.evaluate(
          `({count: window.count || 0, value: document.querySelector("#e").value})`,
        )) as { count: number; value: string };
        assert(
          dom.count === 1 && dom.value === "ISS127_SYNTHETIC",
          `CDP 业务结果不符：${JSON.stringify(dom)}`,
        );
        return { clicked, typed, dom, overlays: nativeOverlays() };
      } finally {
        cdp.close();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

async function runLifecycle() {
  await withCase("B10", async (config) => {
    const before = cursorSnapshot();
    const moved = payload(
      await callTool(config, "move", { x: 1000, y: 400 }, 1),
    );
    assert(moved.ok, `${moved.error_code}: ${moved.message}`);
    const status = await invoke<Record<string, unknown>>("deskpilot_status");
    assert(status.lease, "物理 Lease 缺失");
    assert(nativeOverlays().length >= 2, "物理提示层缺失");
    assert(
      transparentCursor(cursorSnapshot().Current),
      "物理光标未按原机制隐藏",
    );
    await invoke("deskpilot_release_control", {
      sessionId: currentSession,
      activationId: activationId(status),
    });
    assert(
      JSON.stringify(cursorSnapshot().Cursors) ===
        JSON.stringify(before.Cursors),
      "光标位图未恢复",
    );
    return { before, after: cursorSnapshot() };
  });
  await withCase("B11", async (config) => {
    return withFixture(config, async (token) => {
      for (const [index, tool] of [
        "click_element",
        "move",
        "click_element",
      ].entries()) {
        const args =
          tool === "move"
            ? { x: 1000, y: 400 }
            : { token, name: "Toggle Target", control_type: "CheckBox" };
        const response = payload(await callTool(config, tool, args, index + 1));
        assert(response.ok, `${tool}: ${response.error_code}`);
      }
      const events = controlEvents();
      assert(
        events && !events.includes("hidden") && !events.includes("inactive"),
        `混合通道存在提示空窗：${events}`,
      );
      return { events, overlays: nativeOverlays() };
    });
  });
  await withCase("B12", async (config) => {
    const sessionA = currentSession;
    const configB = await provision(`acceptance:iss127-B12-B-${Date.now()}`);
    const sessionB = currentSession;
    await callTool(config, "move", { x: 1000, y: 400 }, 1);
    return withFixture(config, async (token) => {
      const response = payload(
        await callTool(
          configB,
          "click_element",
          { token, name: "Toggle Target", control_type: "CheckBox" },
          2,
        ),
      );
      assert(response.ok, `${response.error_code}: ${response.message}`);
      const status = await invoke<Record<string, unknown>>("deskpilot_status");
      assert(
        (status.lease as Record<string, unknown>).session_id === sessionA,
        "物理 Lease 归属变化",
      );
      assert(status.control_target === sessionB, "最近控制目标不是 B");
      assert(status.overlay_mode === "Physical", "混合模式不是 Physical");
      return status;
    });
  });
  await withCase("B13", async (config) => {
    const configB = await provision(`acceptance:iss127-B13-B-${Date.now()}`);
    return withFixture(config, async (token) => {
      await callTool(config, "click_element", { token, name: "A" }, 1);
      await callTool(configB, "click_element", { token, name: "B" }, 2);
      await invoke("deskpilot_takeover_active");
      const a = payload(
        await callTool(config, "click_element", { token, name: "A2" }, 3),
      );
      const b = payload(
        await callTool(configB, "click_element", { token, name: "B2" }, 4),
      );
      assert(a.ok, `A 被误接管：${a.error_code}`);
      assert(b.error_code === "USER_TAKEOVER", `B 未被终止：${b.error_code}`);
      return { a, b };
    });
  });
  await withCase("B14", async (config) => {
    const conflict = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class H { [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h,int i,uint m,uint k); [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h,int i); }'; [H]::RegisterHotKey([IntPtr]::Zero,53101,0,0x1b) | Out-Null; Start-Sleep -Seconds 5; [H]::UnregisterHotKey([IntPtr]::Zero,53101) | Out-Null`,
    ]);
    try {
      await browserSleep(250);
      return await withFixture(config, async (token) => {
        const first = payload(
          await callTool(
            config,
            "click_element",
            { token, name: "Toggle Target", control_type: "CheckBox" },
            1,
          ),
        );
        assert(
          first.error_code === "OVERLAY_UNAVAILABLE",
          `Esc 冲突未闭锁：${first.error_code}`,
        );
        await new Promise<void>((resolve) =>
          conflict.once("exit", () => resolve()),
        );
        const second = payload(
          await callTool(
            config,
            "click_element",
            { token, name: "Toggle Target", control_type: "CheckBox" },
            2,
          ),
        );
        assert(second.ok, `释放热键后仍失败：${second.error_code}`);
        assert(nativeOverlays().length >= 2, "释放热键后未显示提示层");
        return { first, second };
      });
    } finally {
      if (conflict.exitCode === null) conflict.kill();
    }
  });
  await withCase("B15", async (config) => {
    await callTool(config, "move", { x: 1000, y: 400 }, 1);
    assert(nativeOverlays().length >= 2, "前置物理提示缺失");
    const script = `Get-CimInstance Win32_Process -Filter "Name='deskpilot.exe'" | Where-Object { $_.ExecutablePath -eq 'C:\\code\\workspace\\Awesome-Agent-Workflow\\desktop\\sidecar\\deskpilot\\deskpilot.exe' } | ForEach-Object { Stop-Process -Id $_.ProcessId }`;
    execFileSync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    for (
      let attempt = 0;
      attempt < 50 && nativeOverlays().length > 0;
      attempt += 1
    ) {
      await browserSleep(100);
    }
    assert(nativeOverlays().length === 0, "sidecar EOF 后提示未清理");
    assert(mainWindowExists(), "sidecar 故障导致主窗退出");
    const next = await provision(`acceptance:iss127-B15-next-${Date.now()}`);
    const health = await invoke<Record<string, unknown>>("deskpilot_status");
    assert(health.generation, "重启后代次缺失");
    return { health, next };
  });
  await withCase("B16", async (config) => {
    await callTool(config, "move", { x: 1000, y: 400 }, 1);
    const overlays = nativeOverlays();
    const points = overlays.flatMap((overlay) => [
      { x: overlay.Left + 1, y: overlay.Top + 1 },
      { x: overlay.Right - 2, y: overlay.Bottom - 2 },
    ]);
    const shot = payload(
      await callTool(config, "screenshot", { scope: "fullscreen" }, 2),
    );
    const afterPath = shot.data?.path as string;
    const afterRect = shot.data?.virtual_rect as number[];
    await invoke("deskpilot_release_lease", { sessionId: currentSession });
    await browserSleep(250);
    const baseline = payload(
      await callTool(config, "screenshot", { scope: "fullscreen" }, 3),
    );
    const baselinePath = baseline.data?.path as string;
    const baselineRect = baseline.data?.virtual_rect as number[];
    const afterPixels = pixels(afterPath, points, afterRect);
    const baselinePixels = pixels(baselinePath, points, baselineRect);
    assert(
      JSON.stringify(afterPixels) === JSON.stringify(baselinePixels),
      `截图包含提示层：${JSON.stringify({ afterPixels, baselinePixels })}`,
    );
    return { afterPixels, baselinePixels };
  });
  await withCase("B17", async (config) => {
    return withFixture(config, async (token) => {
      await callTool(config, "click_element", { token, name: "A" }, 1);
      const oldRelease = await invoke<boolean>("deskpilot_release_control", {
        sessionId: currentSession,
        activationId: "stale",
      });
      assert(oldRelease === false, "旧 activation 被误释放");
      const status = await invoke<Record<string, unknown>>("deskpilot_status");
      const currentRelease = await invoke<boolean>(
        "deskpilot_release_control",
        { sessionId: currentSession, activationId: activationId(status) },
      );
      assert(currentRelease === true, "当前 activation 未释放");
      return { oldRelease, currentRelease };
    });
  });
}

async function runPermissionsAndRecovery() {
  await withCase("B18A", async () => {
    const realSession = await openRealSession();
    await setApprovalMode("auto-allow");
    autoApprove = true;
    const realConfig = await provision(realSession);
    return withFixture(realConfig, async (token) => {
      const response = payload(
        await callTool(
          realConfig,
          "click_element",
          {
            token,
            name: "Toggle Target",
            control_type: "CheckBox",
            process: "iss127-auto.exe",
          },
          1,
        ),
      );
      assert(response.ok, `${response.error_code}: ${response.message}`);
      const approvals = await approvalSnapshot();
      assert(
        approvals.every((approval) => approval.tool !== "takeover"),
        "UIA 出现物理接管审批",
      );
      const pending = await client.evaluate(
        `window.__iss127Project.conversation.foreground.approval.getState().pending.length`,
      );
      assert(pending === 0, "auto-allow 出现可见审批");
      assert(nativeOverlays().length >= 2, "auto-allow UIA 未显示提示层");
      return { response, approvals, pending };
    });
  });
  await withCase("B18B", async () => {
    const realSession = await openRealSession();
    await setApprovalMode("ask");
    autoApprove = false;
    const realConfig = await provision(realSession);
    await invoke("deskpilot_remove_allowed_app", { process: "iss127-ask.exe" });
    return withFixture(realConfig, async (token) => {
      await client.evaluate(`window.__iss127FirstResult = null`);
      const firstCall = callTool(
        realConfig,
        "click_element",
        {
          token,
          name: "Toggle Target",
          control_type: "CheckBox",
          process: "iss127-ask.exe",
        },
        1,
      );
      void firstCall.then((result) =>
        client.evaluate(
          `window.__iss127FirstResult = ${JSON.stringify(result)}`,
        ),
      );
      let approvals: Array<Record<string, unknown>> = [];
      for (let attempt = 0; attempt < 100; attempt += 1) {
        approvals = await approvalSnapshot();
        if (approvals.length > 0) break;
        await browserSleep(100);
      }
      assert(approvals.length > 0, "ask 未出现普通应用审批");
      assert(
        approvals.every((approval) => approval.tool !== "takeover"),
        "ask 出现物理接管审批",
      );
      let pending = 0;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        pending = (await client.evaluate(
          `window.__iss127Project.conversation.foreground.approval.getState().pending.length`,
        )) as number;
        if (pending > 0) break;
        await browserSleep(100);
      }
      assert(pending > 0, "ask 未进入可见审批协调状态");
      const approvalId = approvals[0]!.approval_id ?? approvals[0]!.toolCallId;
      const autoState = await client.evaluate(
        `({auto: window.__iss127AutoApprove, decisions: window.__iss127AutoDecisions || [], firstResult: window.__iss127FirstResult || null})`,
      );
      console.log(
        JSON.stringify({ scenario: "B18B", approvalId, pending, autoState }),
      );
      await client.evaluate(`(() => {
        const project = window.__iss127Project;
        const state = project.conversation.foreground.session.getState();
        const item = project.conversation.foreground.approval.getState().pending[0];
        if (!item) throw new Error("审批 pending 项不存在");
        project.interactions.decidePermission(
          {
            workspacePath: state.workingDirectory,
            agentKey: state.agentKey,
            sessionId: state.activeSessionId,
          },
          item.id,
          "reject",
        );
      })()`);
      const rejected = payload(await firstCall);
      assert(!rejected.ok, "拒绝后仍执行 UIA");
      autoApprove = true;
      await client.evaluate(`window.__iss127AutoApprove = true`);
      const allowed = payload(
        await callTool(
          realConfig,
          "click_element",
          {
            token,
            name: "Toggle Target",
            control_type: "CheckBox",
            process: "iss127-ask.exe",
          },
          2,
        ),
      );
      assert(allowed.ok, `${allowed.error_code}: ${allowed.message}`);
      assert(nativeOverlays().length >= 2, "允许后未显示提示层");
      return { rejected, allowed, pending };
    });
  });
  await withCase("B19", async (config) => {
    return withFixture(config, async (token) => {
      await callTool(config, "click_element", { token, name: "A" }, 1);
      await invoke("deskpilot_shutdown");
      assert(nativeOverlays().length === 0, "禁用后提示未清理");
      const root = process.env.AAW_DESKPILOT_HOME!;
      writeFileSync(`${root}/control-events.jsonl`, "not-json\n", {
        flag: "a",
      });
      const next = await provision(`acceptance:iss127-B19-next-${Date.now()}`);
      const status = await invoke<Record<string, unknown>>("deskpilot_status");
      assert(!status.control_target, "损坏日志复活旧控制目标");
      return { status, next };
    });
  });
  for (const id of ["B20", "B21"] as const) {
    await withCase(id, async () => {
      const realSession = await openRealSession();
      await setApprovalMode("auto-allow");
      autoApprove = true;
      const config = await provision(realSession);
      const before = id === "B21" ? cursorSnapshot() : undefined;
      const execute = async (token: string) => {
        const rounds: unknown[] = [];
        for (let round = 0; round < 2; round += 1) {
          if (id === "B20") {
            const response = payload(
              await callTool(
                config,
                "click_element",
                { token, name: "Toggle Target", control_type: "CheckBox" },
                round * 10 + 1,
              ),
            );
            assert(response.ok, `${response.error_code}: ${response.message}`);
          } else {
            const response = payload(
              await callTool(
                config,
                "move",
                { x: 1000, y: 400 },
                round * 10 + 1,
              ),
            );
            assert(response.ok, `${response.error_code}: ${response.message}`);
          }
          await invoke("deskpilot_takeover_active");
          const old = payload(
            await callTool(
              config,
              id === "B20" ? "click_element" : "move",
              id === "B20"
                ? { token, name: "Toggle Target", control_type: "CheckBox" }
                : { x: 1000, y: 400 },
              round * 10 + 2,
            ),
          );
          assert(
            old.error_code === "USER_TAKEOVER",
            `第 ${round + 1} 轮旧回合未终止：${old.error_code}`,
          );
          const dispatch = await sendUserPrompt(realSession);
          const renewed = payload(
            await callTool(
              config,
              id === "B20" ? "click_element" : "move",
              id === "B20"
                ? { token, name: "Toggle Target", control_type: "CheckBox" }
                : { x: 1200, y: 500 },
              round * 10 + 3,
            ),
          );
          assert(
            renewed.ok,
            `真实 dispatch 后新动作失败：${renewed.error_code}`,
          );
          if (before) {
            assert(
              JSON.stringify(cursorSnapshot().Cursors) ===
                JSON.stringify(before.Cursors),
              `第 ${round + 1} 轮光标未恢复`,
            );
          }
          rounds.push({ old, renewed, dispatch });
        }
        return {
          rounds,
          before,
          after: id === "B21" ? cursorSnapshot() : undefined,
        };
      };
      return id === "B20"
        ? withFixture(config, (token) => execute(token))
        : execute("");
    });
  }
}

async function main() {
  assert(process.env.AAW_DESKPILOT_HOME, "必须设置隔离 AAW_DESKPILOT_HOME");
  const mainPage = (await browserPages()).find(
    (page) => page.url === "http://localhost:1420/",
  );
  assert(mainPage, "AAW_MAIN_WINDOW_NOT_FOUND");
  client = await BrowserCdpClient.connect(mainPage);
  const selected = process.argv[2];
  try {
    if (!selected || selected === "patterns") await runUiaPatterns();
    if (!selected || selected === "other") await runOtherTools();
    if (!selected || selected === "cdp") await runCdp();
    if (!selected || selected === "lifecycle") await runLifecycle();
    if (!selected || selected === "recovery") await runPermissionsAndRecovery();
    if (
      selected &&
      !["patterns", "other", "cdp", "lifecycle", "recovery"].includes(selected)
    ) {
      throw new Error(`未知用例组：${selected}`);
    }
  } finally {
    await invoke("deskpilot_shutdown").catch(() => undefined);
    client.close();
    writeFileSync(outputPath, JSON.stringify(results, null, 2));
  }
  const failed = Object.entries(results)
    .filter(([, result]) => !result.passed)
    .map(([id]) => id);
  console.log(
    JSON.stringify(
      { outputPath, total: Object.keys(results).length, failed },
      null,
      2,
    ),
  );
  if (failed.length > 0) process.exitCode = 1;
}

await main();
