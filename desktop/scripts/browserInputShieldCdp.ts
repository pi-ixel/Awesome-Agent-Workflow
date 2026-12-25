import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { BrowserCdpClient, connectBrowserMain } from "./browserCdpClient.ts";
import type { BrowserMcpResponse } from "./browserMcpResponse.ts";

const execFileAsync = promisify(execFile);
const nativeInput = fileURLToPath(
  new URL("./nativeUserInput.ps1", import.meta.url),
);
const fixture = fileURLToPath(
  new URL(
    "../tests/plugins/browser/fixtures/inputShield.html",
    import.meta.url,
  ),
);
const caseId =
  process.argv.find((arg) => arg.startsWith("--case="))?.split("=")[1] ?? "B01";
const server = createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(readFileSync(fixture));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("NO_FIXTURE");
const pageUrl = `http://127.0.0.1:${address.port}/`;
const main = await connectBrowserMain();
const invoke = async (command: string, args: Record<string, unknown> = {}) =>
  main.evaluate(
    `window.__TAURI__.core.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`,
    35000,
  );

type Endpoint = { endpointId: string; url: string; token: string };
type Session = {
  id: string;
  endpoint: Endpoint;
  call: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<BrowserMcpResponse>;
};
type Bounds = { x: number; y: number; width: number; height: number };
const defaultBounds: Bounds = { x: 40, y: 40, width: 900, height: 700 };
const sessions: Session[] = [];

async function createSession(name: string): Promise<Session> {
  const id = `shield-${name}-${crypto.randomUUID()}`;
  await invoke("browser_create_space", {
    windowId: "main",
    workspaceId: id,
    sessionId: id,
  });
  const endpoint = (await invoke("browser_mcp_create")) as Endpoint;
  await invoke("browser_mcp_bind", {
    endpointId: endpoint.endpointId,
    sessionId: id,
  });
  let sequence = 0;
  const post = async (body: Record<string, unknown>) => {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endpoint.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    return (await response.json()) as BrowserMcpResponse;
  };
  await post({
    jsonrpc: "2.0",
    id: ++sequence,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "shield-blackbox", version: "1" },
    },
  });
  await post({
    jsonrpc: "2.0",
    method: "notifications/initialized",
    params: {},
  });
  const session: Session = {
    id,
    endpoint,
    call: async (name, args) => {
      const response = await post({
        jsonrpc: "2.0",
        id: ++sequence,
        method: "tools/call",
        params: { name, arguments: args },
      });
      if (response.error)
        console.error(
          JSON.stringify({
            stage: "mcp-error",
            case: caseId,
            name,
            error: response.error.message,
          }),
        );
      return response;
    },
  };
  sessions.push(session);
  return session;
}

function succeeded(response: BrowserMcpResponse): BrowserMcpResponse {
  if (response.error) throw new Error(response.error.message);
  return response;
}

async function executeJson<T>(
  _session: Session,
  _tabId: string,
  expression: string,
): Promise<T> {
  const response = await fetch("http://127.0.0.1:9224/json/list");
  const pages = (await response.json()) as {
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = pages.find((candidate) => candidate.url === pageUrl);
  if (!page) throw new Error("SHIELD_PAGE_NOT_FOUND");
  const client = await BrowserCdpClient.connect(page);
  try {
    return (await client.evaluate(expression)) as T;
  } finally {
    client.close();
  }
}

async function getText(
  session: Session,
  tabId: string,
  selector: string,
): Promise<string> {
  const response = succeeded(
    await session.call("browser_get_text", { tabId, selector }),
  );
  const text = response.result?.structuredContent?.text;
  assert.equal(typeof text, "string");
  return text as string;
}

async function createTab(
  session: Session,
  bounds: Bounds = defaultBounds,
): Promise<string> {
  const tab = (await invoke("browser_create_tab", {
    sessionId: session.id,
    url: pageUrl,
    bounds,
  })) as { tabId: string };
  assert.equal(typeof tab.tabId, "string");
  const tabId = tab.tabId;
  await invoke("browser_set_visible", {
    sessionId: session.id,
    tabId,
    visible: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  return tabId;
}

async function beginActivity(session: Session, tabId: string): Promise<void> {
  await invoke("browser_begin_work", { sessionId: session.id });
  succeeded(await session.call("browser_wait", { tabId, timeoutMs: 50 }));
  await new Promise((resolve) => setTimeout(resolve, 150));
}

async function nativeScript(
  action: string,
  values: Record<string, string | number> = {},
) {
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    nativeInput,
    "-Action",
    action,
  ];
  for (const [key, value] of Object.entries(values))
    args.push(`-${key}`, String(value));
  const { stdout } = await execFileAsync("powershell.exe", args, {
    timeout: 15000,
  });
  return stdout.trim();
}

async function clientOrigin(): Promise<{
  x: number;
  y: number;
  width: number;
  height: number;
  dpi: number;
}> {
  console.log(
    JSON.stringify({
      stage: "native-focus",
      case: caseId,
      result: await nativeScript("focus"),
    }),
  );
  const raw = await nativeScript("origin");
  return JSON.parse(raw) as {
    x: number;
    y: number;
    width: number;
    height: number;
    dpi: number;
  };
}

async function elementScreenPoint(
  session: Session,
  tabId: string,
  selector: string,
  bounds = defaultBounds,
) {
  const rect = succeeded(
    await session.call("browser_locate", { tabId, selector }),
  ).result?.structuredContent as unknown as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  const origin = await clientOrigin();
  const scale = origin.dpi / 96;
  const x = Math.round(origin.x + bounds.x + (rect.x + rect.width / 2) * scale);
  const y = Math.round(
    origin.y + bounds.y + (rect.y + rect.height / 2) * scale,
  );
  return { x, y, origin, rect, bounds };
}

async function clickElement(
  session: Session,
  tabId: string,
  selector: string,
  bounds = defaultBounds,
) {
  const point = await elementScreenPoint(session, tabId, selector, bounds);
  console.log(
    JSON.stringify({ stage: "physical-click", case: caseId, ...point }),
  );
  await nativeScript("click", { X: point.x, Y: point.y });
  console.log(
    JSON.stringify({
      stage: "physical-cursor",
      case: caseId,
      cursor: await nativeScript("cursor"),
    }),
  );
  console.log(
    JSON.stringify({
      stage: "physical-hit",
      case: caseId,
      hit: await nativeScript("inspect", { X: point.x, Y: point.y }),
    }),
  );
  return point;
}

async function clickCapsuleTakeover(point: { x: number; y: number }) {
  console.log(JSON.stringify({ stage: "capsule-click", case: caseId, point }));
  await nativeScript("click", { X: point.x, Y: point.y });
  console.log(
    JSON.stringify({
      stage: "capsule-hit",
      case: caseId,
      hit: await nativeScript("inspect", { X: point.x, Y: point.y }),
    }),
  );
}

async function snapshot(
  session: Session,
): Promise<{ agentActive: boolean; manualTakeover: boolean }> {
  return (await invoke("browser_snapshot", { sessionId: session.id })) as {
    agentActive: boolean;
    manualTakeover: boolean;
  };
}

async function resetResult(session: Session, tabId: string) {
  await executeJson(
    session,
    tabId,
    `document.querySelector("#result").textContent="WAITING";true`,
  );
}

async function run(): Promise<number> {
  if (caseId === "B01") {
    const session = await createSession("b01");
    const tabId = await createTab(session);
    await beginActivity(session, tabId);
    await clickElement(session, tabId, "#target");
    console.log(
      JSON.stringify({
        stage: "last-user-event",
        case: caseId,
        event: await executeJson(session, tabId, "window.__lastClick"),
      }),
    );
    assert.equal(await getText(session, tabId, "#result"), "WAITING");
    succeeded(
      await session.call("browser_click", { tabId, selector: "#target" }),
    );
    assert.equal(await getText(session, tabId, "#result"), "CLICK_OK");
    return 2;
  }
  if (caseId === "B02") {
    const session = await createSession("b02");
    const tabId = await createTab(session);
    await beginActivity(session, tabId);
    const point = await clickElement(session, tabId, "#input");
    await nativeScript("type", { Text: "USER_BAD" });
    await nativeScript("wheel", { X: point.x, Y: point.y + 100, Delta: -240 });
    const userFacts = await executeJson<{ value: string; scrollY: number }>(
      session,
      tabId,
      `({value:document.querySelector("#input").value,scrollY:window.scrollY})`,
    );
    assert.equal(userFacts.value, "DUMMY_INPUT_VALUE");
    assert.equal(userFacts.scrollY, 0);
    succeeded(
      await session.call("browser_fill", {
        tabId,
        selector: "#input",
        value: "AGENT_OK",
      }),
    );
    succeeded(
      await session.call("browser_scroll", { tabId, deltaY: 500, deltaX: 0 }),
    );
    const agentFacts = await executeJson<{ value: string; scrollY: number }>(
      session,
      tabId,
      `({value:document.querySelector("#input").value,scrollY:window.scrollY})`,
    );
    assert.equal(agentFacts.value, "AGENT_OK");
    assert.ok(agentFacts.scrollY > 0);
    return 4;
  }
  if (caseId === "B03") {
    const session = await createSession("b03");
    const tabId = await createTab(session);
    await beginActivity(session, tabId);
    assert.equal(
      await executeJson<boolean>(
        session,
        tabId,
        `document.querySelector("[data-aaw-user-takeover]")===null`,
      ),
      true,
    );
    const visual = JSON.parse(
      await nativeScript("capsule-shot", { VisualAssert: 1 }),
    ) as {
      bluePixels: number;
      bounds: { x: number; y: number; width: number; height: number };
      takeover: { x: number; y: number };
      panel: { r: number; g: number; b: number };
      button: { r: number; g: number; b: number };
    };
    console.log(
      JSON.stringify({ stage: "capsule-visual", case: caseId, visual }),
    );
    assert.ok(visual.bluePixels >= 1000);
    assert.ok(
      visual.panel.r > 15 &&
        visual.panel.r < 100 &&
        visual.panel.b > visual.panel.r &&
        visual.panel.b < 150,
    );
    assert.ok(
      visual.button.b > 140 &&
        visual.button.b > visual.button.r + 40 &&
        visual.button.b > visual.button.g + 20,
    );
    const origin = await clientOrigin();
    assert.ok(
      visual.bounds.x >= origin.x &&
        visual.bounds.y >= origin.y &&
        visual.bounds.x + visual.bounds.width <= origin.x + origin.width &&
        visual.bounds.y + visual.bounds.height <= origin.y + origin.height,
    );
    const targetPoint = await elementScreenPoint(session, tabId, "#target");
    if (process.env.SHIELD_BEFORE_TAKEOVER === "1")
      await new Promise((resolve) => setTimeout(resolve, 5000));
    await clickCapsuleTakeover(visual.takeover);
    const current = await snapshot(session);
    assert.equal(current.agentActive, false);
    assert.equal(current.manualTakeover, true);
    await nativeScript("focus");
    await nativeScript("click", { X: targetPoint.x, Y: targetPoint.y });
    console.log(
      JSON.stringify({
        stage: "post-takeover-hit",
        case: caseId,
        hit: await nativeScript("inspect", {
          X: targetPoint.x,
          Y: targetPoint.y,
        }),
      }),
    );
    assert.equal(
      await executeJson<string>(
        session,
        tabId,
        `document.querySelector("#result").textContent`,
      ),
      "CLICK_OK",
    );
    return 8;
  }
  if (caseId === "B06") {
    const session = await createSession("b06");
    const tabId = await createTab(session);
    await beginActivity(session, tabId);
    const readBounds = async () => {
      const visual = JSON.parse(
        await nativeScript("capsule-shot", { VisualAssert: 1 }),
      ) as { bounds: { x: number; y: number; width: number; height: number } };
      return visual.bounds;
    };
    const hasCapsule = async () => {
      try {
        await nativeScript("capsule-shot", { VisualAssert: 1 });
        return true;
      } catch {
        return false;
      }
    };
    const before = await readBounds();
    const origin = await clientOrigin();
    await nativeScript("move", { X: origin.x + 60, Y: origin.y + 40 });
    const movedOrigin = await clientOrigin();
    const moved = await readBounds();
    assert.deepEqual(
      { x: movedOrigin.x - origin.x, y: movedOrigin.y - origin.y },
      { x: 60, y: 40 },
    );
    assert.deepEqual(
      { x: moved.x - before.x, y: moved.y - before.y },
      { x: 60, y: 40 },
    );
    await nativeScript("move", { X: origin.x, Y: origin.y });
    await invoke("browser_set_visible", {
      sessionId: session.id,
      tabId,
      visible: false,
    });
    assert.equal(await hasCapsule(), false);
    await invoke("browser_set_visible", {
      sessionId: session.id,
      tabId,
      visible: true,
    });
    await invoke("browser_close_session", { sessionId: session.id });
    assert.equal(await hasCapsule(), false);
    return 4;
  }
  if (caseId === "B04") {
    const session = await createSession("b04");
    const tabId = await createTab(session);
    await beginActivity(session, tabId);
    await invoke("browser_cancel_work", { sessionId: session.id });
    assert.equal((await snapshot(session)).agentActive, false);
    await clickElement(session, tabId, "#target");
    assert.equal(await getText(session, tabId, "#result"), "CLICK_OK");
    await resetResult(session, tabId);
    await beginActivity(session, tabId);
    assert.equal((await snapshot(session)).agentActive, true);
    await clickElement(session, tabId, "#target");
    assert.equal(await getText(session, tabId, "#result"), "WAITING");
    return 4;
  }
  if (caseId === "B05") {
    const a = await createSession("b05-a");
    const b = await createSession("b05-b");
    const a1 = await createTab(a);
    const a2 = await createTab(a, { ...defaultBounds, y: 80 });
    const b1 = await createTab(b, { ...defaultBounds, x: 80 });
    await beginActivity(a, a1);
    await invoke("browser_set_visible", {
      sessionId: a.id,
      tabId: a1,
      visible: true,
    });
    await clickElement(a, a1, "#target");
    assert.equal(await getText(a, a1, "#result"), "WAITING");
    await invoke("browser_set_visible", {
      sessionId: a.id,
      tabId: a2,
      visible: true,
    });
    await clickElement(a, a2, "#target", { ...defaultBounds, y: 80 });
    assert.equal(await getText(a, a2, "#result"), "WAITING");
    await invoke("browser_set_visible", {
      sessionId: b.id,
      tabId: b1,
      visible: true,
    });
    await clickElement(b, b1, "#target", { ...defaultBounds, x: 80 });
    assert.equal(await getText(b, b1, "#result"), "CLICK_OK");
    return 3;
  }
  throw new Error(`UNKNOWN_CASE:${caseId}`);
}

try {
  const assertions = await run();
  console.log(JSON.stringify({ status: "passed", case: caseId, assertions }));
} catch (error) {
  console.error(
    JSON.stringify({ status: "failed", case: caseId, error: String(error) }),
  );
  process.exitCode = 1;
} finally {
  if (process.env.SHIELD_HOLD === "1")
    await new Promise((resolve) => setTimeout(resolve, 60000));
  for (const session of sessions) {
    await invoke("browser_mcp_revoke", {
      endpointId: session.endpoint.endpointId,
    }).catch(() => undefined);
    await invoke("browser_close_session", { sessionId: session.id }).catch(
      () => undefined,
    );
  }
  main.close();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
