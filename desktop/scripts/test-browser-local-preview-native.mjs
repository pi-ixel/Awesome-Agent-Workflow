import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";

// 在 1420 启动当前工作树的 Vite，并传入用下列标识编译的 cordis_native_smoke.exe。
const identifier = "com.aaw.cordis-smoke.html-preview";
const exe = process.argv[2];
assert.ok(exe, "需要提供隔离原生验证程序的路径");
const root = await mkdtemp(path.join(tmpdir(), "aaw-local-preview-test-"));
const project = path.join(root, "site").replaceAll("\\", "/");
const sessionId = `manual:${project}`;
const received = [];
const favicon =
  "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA8SURBVDhPY1BKP/qfEsyALkAqHs4GYAPoanAagA+gq6W+AYQAunoMAwgZgq6WNgbgMgRdDV4DiMXDwAAAftiakfQHAc8AAAAASUVORK5CYII=";
const server = createServer((request, response) => {
  received.push({ method: request.method, url: request.url });
  if (request.url === "/favicon.ico") {
    response.setHeader("Content-Type", "image/png");
    response.end(Buffer.from(favicon, "base64"));
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  if (request.url === "/popup-source") {
    response.end(
      `<!doctype html>
      <title>链接测试首页</title>
      <a id="popup" href="/popup-target" target="_blank">打开新标签</a>
      <a id="cancelled-popup" href="/cancelled" target="_blank" onclick="event.preventDefault()">取消跳转</a>`,
    );
    return;
  }
  response.end(
    '<!doctype html><meta charset="utf-8"><title>测试网页</title><link rel="icon" href="/favicon.ico"><h1>测试网页</h1>',
  );
});
const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port)),
  );
const origin = `http://127.0.0.1:${await listen(server)}`;
const portProbe = createServer();
const cdpPort = await listen(portProbe);
await new Promise((resolve) => portProbe.close(resolve));

await mkdir(project);
await writeFile(
  path.join(project, "index.html"),
  `<!doctype html><meta charset="utf-8">
  <h1>本地首页</h1><a href="next.html">本地下一页</a>`,
);
await writeFile(
  path.join(project, "next.html"),
  `<!doctype html><meta charset="utf-8">
  <h1>本地下一页</h1>
  <a href="${origin}/user-link" target="_blank">打开网页</a>
  <a href="${origin}/agent-link" id="agent-link">Agent 打开网页</a>
  <form method="post" action="${origin}/submit" target="_blank">
    <input name="title" value="draft"><button>提交表单</button>
  </form>
  <button onclick="document.querySelector('form').submit()">脚本提交表单</button>`,
);

const child = spawn(exe, [], {
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    AAW_CORDIS_SMOKE_IDENTIFIER: identifier,
    AAW_DEV_INSTANCE_DIR: path.join(root, "instance"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(root, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
  },
});
const exited = new Promise((resolve) => {
  child.once("exit", resolve);
  child.once("error", resolve);
});
let browser;
try {
  await expect
    .poll(
      async () => {
        const response = await fetch(
          `http://127.0.0.1:${cdpPort}/json/version`,
        ).catch(() => null);
        return response?.ok;
      },
      { timeout: 20000 },
    )
    .toBe(true);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  const main =
    pages().find((page) => page.url().startsWith("http://localhost:1420")) ??
    pages()[0];
  await main.addInitScript(() =>
    localStorage.setItem(
      "aaw-desktop.auth.v1",
      JSON.stringify({
        version: 1,
        user: {
          id: "local-preview-test",
          name: "Local Preview Test",
          employeeId: "test",
          email: null,
          department: null,
          source: "dev",
          loggedInAt: new Date().toISOString(),
        },
      }),
    ),
  );
  await main.goto(
    "http://localhost:1420/tests/visual/optimization.html?native&workbench",
  );
  try {
    await main.waitForFunction(() => !!globalThis.optimizationFixture, null, {
      timeout: 8000,
    });
  } catch {
    // 原生启动时默认页面也可能正在加载，等窗口就绪后重试一次。
    await main.reload();
    await main.waitForFunction(() => !!globalThis.optimizationFixture);
  }
  assert.equal(
    await main.evaluate(() => globalThis.__TAURI__.app.getIdentifier()),
    identifier,
  );
  const invoke = (command, args = {}) =>
    main.evaluate(
      ({ command, args }) => globalThis.__TAURI__.core.invoke(command, args),
      { command, args },
    );
  const tabs = async () =>
    (await invoke("browser_snapshot", { sessionId })).tabs;
  const findTab = async (url) =>
    (await tabs()).find((tab) => tab.committedUrl === url);
  await main.evaluate((project) => {
    const { navigation, panels } = globalThis.optimizationFixture.workbench;
    navigation.getState().openView("project-overview", project);
    panels.getState().openTab(project, { id: "files", kind: "files" });
  }, project);
  await main.getByRole("treeitem", { name: "index.html", exact: true }).click();
  await main.getByRole("menuitem", { name: "在内嵌浏览器打开" }).click();
  await expect
    .poll(() => pages().some((page) => page.url().startsWith("file:")))
    .toBe(true);
  const local = pages().find((page) => page.url().startsWith("file:"));
  await local.getByRole("link", { name: "本地下一页" }).click();
  await expect(
    local.getByRole("heading", { name: "本地下一页" }),
  ).toBeVisible();
  const localUrl = local.url();
  const original = await findTab(localUrl);
  assert.ok(original);
  const panel = main.getByRole("region", { name: "内嵌浏览器" });
  const address = panel.getByRole("textbox", { name: "地址栏" });
  await expect(
    panel.getByRole("button", { name: "next.html", exact: true }),
  ).toBeVisible();
  const fileAddress = panel.getByText(/^[a-z]:\\.*\\next\.html$/i);
  await expect(fileAddress).toBeVisible();
  await address.focus();
  await expect(address).toHaveValue(localUrl);
  await expect(fileAddress).toBeHidden();
  await address.blur();
  await expect(panel.getByText("用户可控制")).toHaveCount(0);
  await expect(panel.getByText("就绪", { exact: true })).toHaveCount(0);
  await local.evaluate(() => {
    globalThis.document.title = "更新后的本地标题";
  });
  await expect(
    panel.getByRole("button", { name: "更新后的本地标题" }),
  ).toBeVisible();

  await local.getByRole("link", { name: "打开网页", exact: true }).click();
  await expect
    .poll(() => pages().some((page) => page.url() === `${origin}/user-link`))
    .toBe(true);
  const userTab = await findTab(`${origin}/user-link`);
  assert.ok(userTab && userTab.tabId !== original.tabId);
  const webButton = panel.getByRole("button", {
    name: "测试网页",
    exact: true,
  });
  await expect(webButton).toBeVisible();
  const icon = webButton.locator("img");
  await expect(icon).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect
    .poll(() => icon.evaluate((node) => node.naturalWidth))
    .toBeGreaterThan(0);
  await expect(
    panel.getByText(`${new URL(origin).host}/user-link`, { exact: true }),
  ).toBeVisible();
  await address.focus();
  await expect(address).toHaveValue(`${origin}/user-link`);
  await address.fill(`${new URL(origin).host}/typed`);
  await address.press("Enter");
  await expect
    .poll(() => pages().some((page) => page.url() === `${origin}/typed`))
    .toBe(true);
  await address.blur();
  const addressBar = address.locator("xpath=..");
  await expect(addressBar.getByText("100%", { exact: true })).toHaveCount(0);
  await invoke("browser_set_zoom", {
    sessionId,
    tabId: userTab.tabId,
    zoom: 1.25,
  });
  const zoomLabel = addressBar.getByText("125%", { exact: true });
  await expect(zoomLabel).toBeVisible();
  const [barBox, zoomBox] = await Promise.all([
    addressBar.boundingBox(),
    zoomLabel.boundingBox(),
  ]);
  assert.ok(barBox && zoomBox && zoomBox.x > barBox.x + barBox.width / 2);
  await invoke("browser_set_zoom", {
    sessionId,
    tabId: userTab.tabId,
    zoom: 1,
  });
  await expect(zoomLabel).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "浏览器数据管理" }),
  ).toHaveCount(0);
  await main.evaluate(() =>
    globalThis.optimizationFixture.workbench.navigation
      .getState()
      .openSettingsTab("browser-data"),
  );
  const settings = main.getByRole("dialog", { name: "设置" });
  await expect(
    settings.getByRole("tab", { name: "浏览器数据" }),
  ).toHaveAttribute("aria-selected", "true");
  await settings.getByRole("button", { name: "清除当前站点" }).click();
  const cleanup = settings.getByRole("group", { name: "确认清理浏览器数据" });
  await expect(cleanup.getByRole("alert")).toContainText(origin);
  await cleanup.getByRole("button", { name: "取消" }).press("Escape");
  await expect(cleanup).toHaveCount(0);
  await expect(settings).toBeVisible();
  await settings.getByRole("tab", { name: "浏览器", exact: true }).click();
  await expect(
    settings.getByRole("spinbutton", { name: "自由视口宽" }),
  ).toBeEnabled();
  await expect(
    settings.getByRole("switch", { name: "重启后恢复标签" }),
  ).toBeEnabled();
  await settings.getByRole("button", { name: "关闭设置" }).click();
  assert.equal(local.url(), localUrl);
  await main.getByRole("button", { name: `关闭标签 ${userTab.tabId}` }).click();
  for (const name of ["提交表单", "脚本提交表单"]) {
    await local
      .getByRole("button", { name, exact: true })
      .click({ noWaitAfter: true });
    await expect(main.getByRole("alert")).toContainText("跳转未发送");
    assert.equal(local.url(), localUrl);
  }
  assert.ok(
    received.some(
      (request) => request.method === "GET" && request.url === "/user-link",
    ),
  );
  assert.ok(received.every((request) => request.url !== "/submit"));
  await invoke("browser_back", { sessionId, tabId: original.tabId });
  await expect(local.getByRole("heading", { name: "本地首页" })).toBeVisible();
  await invoke("browser_forward", { sessionId, tabId: original.tabId });
  await expect(
    local.getByRole("heading", { name: "本地下一页" }),
  ).toBeVisible();
  await invoke("browser_reload", { sessionId, tabId: original.tabId });
  await expect(
    local.getByRole("heading", { name: "本地下一页" }),
  ).toBeVisible();

  await invoke("browser_set_agent_control", { enabled: true });
  const endpoint = await invoke("browser_mcp_create");
  await invoke("browser_mcp_bind", {
    endpointId: endpoint.endpointId,
    sessionId,
    localRoots: [project],
  });
  await invoke("browser_begin_work", { sessionId });
  let id = 0;
  async function rpc(method, params, notification = false) {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endpoint.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id: ++id }),
        method,
        params,
      }),
    });
    return notification ? null : response.json();
  }
  assert.ok(
    (
      await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "local-preview-test", version: "1" },
      })
    ).result,
  );
  await rpc("notifications/initialized", {}, true);
  const tool = (name, args, tabId = original.tabId) =>
    rpc("tools/call", {
      name,
      arguments: name === "browser_open" ? args : { tabId, ...args },
    });
  const toolToggle = (enabled) =>
    invoke("mcp_browser_set_tools", { tools: ["browser_open"], enabled });
  const before = (await tabs()).map((tab) => tab.tabId);
  await toolToggle(false);
  try {
    const navigate = await tool("browser_navigate", {
      url: `${origin}/disabled`,
    });
    const click = await tool("browser_click", { selector: "#agent-link" });
    for (const denied of [navigate, click]) {
      assert.match(denied.error?.message ?? "", /此浏览器工具已关闭/);
    }
    assert.deepEqual(
      (await tabs()).map((tab) => tab.tabId),
      before,
    );
  } finally {
    await toolToggle(true);
  }
  for (const [name, args, target] of [
    ["browser_navigate", { url: `${origin}/navigate` }, "/navigate"],
    ["browser_click", { selector: "#agent-link" }, "/agent-link"],
  ]) {
    const response = await tool(name, {
      ...args,
      expect: { urlIncludes: target },
      timeoutMs: 3000,
    });
    const result = response.result?.structuredContent;
    assert.equal(result?.outcome?.level, "confirmed", JSON.stringify(response));
    assert.equal(result.expectation.matched, true);
    assert.notEqual(result.tabId, original.tabId);
    assert.equal(result.facts.tabId, result.tabId);
    assert.equal(result.facts.url, origin + target);
    assert.equal(local.url(), localUrl);
  }
  const timedOut = await tool("browser_navigate", {
    url: `${origin}/navigate`,
    expect: { urlIncludes: "/missing" },
    timeoutMs: 350,
  });
  assert.equal(timedOut.result?.structuredContent?.expectation?.timedOut, true);
  const timedOutTabId = timedOut.result.structuredContent.tabId;
  assert.ok((await tool("browser_close_tab", {}, timedOutTabId)).result);

  const source = await tool("browser_open", { url: `${origin}/popup-source` });
  const sourceId = source.result?.structuredContent?.tabId;
  assert.ok(sourceId, JSON.stringify(source));
  await expect
    .poll(async () => (await findTab(`${origin}/popup-source`))?.tabId)
    .toBe(sourceId);
  const popup = await tool(
    "browser_click",
    {
      selector: "#popup",
      expect: { urlIncludes: "/popup-target" },
    },
    sourceId,
  );
  const popupId = popup.result?.structuredContent?.tabId;
  assert.ok(popupId && popupId !== sourceId, JSON.stringify(popup));
  assert.equal(popup.result.structuredContent.expectation.matched, true);
  assert.equal((await findTab(`${origin}/popup-source`))?.tabId, sourceId);
  await expect(main.getByRole("textbox", { name: "地址栏" })).toHaveValue(
    /\/popup-target$/,
  );
  const popupCount = (await tabs()).length;
  const cancelled = await tool(
    "browser_click",
    { selector: "#cancelled-popup" },
    sourceId,
  );
  assert.ok(cancelled.result, JSON.stringify(cancelled));
  assert.equal((await tabs()).length, popupCount);

  await main.evaluate(async () => {
    const { event, core } = globalThis.__TAURI__;
    await event.listen("aaw://browser-approval", ({ payload }) => {
      if (payload.action.startsWith("preview:"))
        void core.invoke("browser_approval_decide", {
          approvalId: payload.approvalId,
          approved: true,
        });
    });
  });
  for (const [name, file] of [
    ["browser_open", "index.html"],
    ["browser_navigate", "next.html"],
  ]) {
    const url = pathToFileURL(path.join(project, file)).href;
    const preview = await tool(name, { url }, popupId);
    const previewId = preview.result?.structuredContent?.tabId;
    assert.ok(previewId && previewId !== popupId, JSON.stringify(preview));
    await expect
      .poll(
        async () =>
          (await tabs()).find((tab) => tab.tabId === previewId)?.committedUrl,
      )
      .toBe(url);
  }

  const handoff = await tool("browser_handoff", {}, popupId);
  assert.equal(
    handoff.result?.structuredContent?.status,
    "handed_off",
    JSON.stringify(handoff),
  );
  const resume = main.getByRole("button", { name: "交还给 Agent" });
  await expect(resume).toBeVisible();
  const blocked = await tool("browser_snapshot", {}, popupId);
  assert.match(blocked.error?.message ?? "", /CONTROL_NOT_GRANTED/);
  await panel.getByRole("button", { name: "链接测试首页", exact: true }).click();
  const sourcePage = pages().find(
    (page) => page.url() === `${origin}/popup-source`,
  );
  assert.ok(sourcePage);
  await sourcePage.getByRole("link", { name: "打开新标签", exact: true }).click();
  await expect
    .poll(async () => (await tabs()).filter((tab) => tab.committedUrl === `${origin}/popup-target`).length)
    .toBe(2);
  await resume.click();
  await expect(resume).toHaveCount(0);
  assert.ok((await tool("browser_snapshot", {}, popupId)).result);

  console.log("本地 HTML、MCP 新标签选中及控制权交还通过");
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  await exited;
  await new Promise((resolve) => server.close(resolve));
  await delay(300);
  await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(
    () => {},
  );
}
