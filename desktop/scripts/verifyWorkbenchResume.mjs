import assert from "node:assert/strict";

const getRuntime = "window.__aawDesktopReady";
const positions = { width: 1090, height: 700 };

export async function seedWorkbench({ evaluate, waitFor, workspace, origin }) {
  await waitFor(
    "主窗口",
    () =>
      evaluate(
        'Boolean(document.querySelector("[data-testid=desktop-window-controls]"))',
      ),
    30000,
  );
  const urls = Array.from(
    { length: 8 },
    (_, index) => `${origin}/restore-page/${index}`,
  );
  const selected = 4;
  const sessionId = await evaluate(`(async () => {
    const { project, workbench, terminal } = await (${getRuntime});
    const path = ${JSON.stringify(workspace)};
    project.sessions.showConversation(path);
    const session = await project.sessions.openSession(path, { forceNew: true });
    if (!session?.sessionId) throw new Error("测试会话创建失败");
    project.projects.openWorkspace(path);
    const { sessionId } = session;
    const invoke = window.__TAURI_INTERNALS__.invoke;
    await invoke("plugin:window|show", { label: "main" });
    const scope = { workspaceId: path, sessionId };
    const saved = await invoke("browser_restore_read", { scope });
    await invoke("browser_restore_save", {
      scope, update: { ...saved, enabled: true, urls: ${JSON.stringify(urls)}, activeIndex: ${selected} },
    });
    const panel = workbench.panels.getState();
    panel.openTab(path, { id: "files", kind: "files" });
    panel.openTab(path, { id: "browser", kind: "browser" });
    panel.resize(path, .42);
    terminal.openShellTab(path);
    terminal.openShellTab(path);
    workbench.navigation.getState().toggleDock("terminal");
    await invoke("plugin:window|set_size", { label: "main", value: { Physical: ${JSON.stringify(positions)} } });
    return sessionId;
  })()`);
  const expected = { workspace, sessionId, urls, selected };
  const placement = await assertResumedWorkbench({
    evaluate,
    waitFor,
    expected,
    terminalAlreadyOpen: true,
  });
  return { ...expected, placement };
}

export async function assertResumedWorkbench({
  evaluate,
  waitFor,
  expected,
  terminalAlreadyOpen = false,
}) {
  const { workspace, sessionId, urls, selected } = expected;
  await waitFor(
    "恢复原项目、会话与标签",
    () =>
      evaluate(`(async () => {
    if (!window.__aawDesktopReady) return false;
    const { workbench, project, terminal } = await (${getRuntime});
    const nav = workbench.navigation.getState();
    const active = project.conversation.foreground.session.getState().activeSessionId;
    const panel = Object.values(workbench.panels.getState().projects)
      .find(entry => entry.tabs.map(tab => tab.id).join(",") === "files,browser");
    return nav.viewId === "session" && nav.contextPath?.toLowerCase().replaceAll("\\\\", "/") ===
      ${JSON.stringify(workspace.toLowerCase().replaceAll("\\", "/"))} &&
      active === ${JSON.stringify(sessionId)} && nav.openDock === "terminal" &&
      Boolean(document.querySelector('[aria-label="消息输入框"]')) &&
      panel?.open && panel.active === "browser" && panel.sizeRatio === .42 &&
      terminal.tabs.getState().tabs.length === 2;
  })()`),
    30000,
  );
  const count = await evaluate(`(async () => {
    const { terminal } = await (${getRuntime});
    return terminal.tabs.getState().tabs.filter(tab => tab.handle !== null).length;
  })()`);
  assert.ok(terminalAlreadyOpen || count <= 1, "后台终端提前创建了 PTY");
  const observedBrowser = () =>
    evaluate(`(async () => {
    const space = await window.__TAURI_INTERNALS__.invoke("browser_snapshot", { sessionId: ${JSON.stringify(sessionId)} }).catch(() => null);
    return {
      native: space?.tabs.map(tab => tab.committedUrl),
      visible: document.querySelectorAll('[data-testid="browser-panel"] button[aria-label^="关闭标签 "]').length,
      errors: [...document.querySelectorAll('[data-testid="browser-panel"] [role="status"], [data-testid="browser-panel"] [role="alert"]')].map(node => node.textContent),
    };
  })()`);
  await waitFor(
    "仅恢复选中的网页",
    async () => {
      const sample = await observedBrowser();
      return (
        sample.native?.length === 1 &&
        sample.native[0] === urls[selected] &&
        sample.visible === urls.length
      );
    },
    30000,
  ).catch(async (error) => {
    throw new Error(
      `${error.message} ${JSON.stringify(await observedBrowser())}`,
    );
  });
  const placement = () =>
    evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const label = { label: "main" };
    const [position, size, maximized] = await Promise.all([
      invoke("plugin:window|outer_position", label),
      invoke("plugin:window|inner_size", label),
      invoke("plugin:window|is_maximized", label),
    ]);
    return { ...position, ...size, maximized };
  })()`);
  if (expected.placement) {
    await waitFor("恢复主窗口位置与尺寸", async () => {
      const actual = await placement();
      return (
        actual &&
        ["x", "y", "width", "height"].every(
          (key) => Math.abs(actual[key] - expected.placement[key]) <= 2,
        ) &&
        actual.maximized === expected.placement.maximized
      );
    }).catch(async (error) => {
      throw new Error(
        `${error.message} expected=${JSON.stringify(expected.placement)} actual=${JSON.stringify(await placement())}`,
      );
    });
  }
  return placement();
}
