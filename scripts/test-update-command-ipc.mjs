// Exercise real Windows WebView2 -> Tauri command dispatch. The unprepared
// request catches stack exhaustion while IPC constructs the update future.
// Optional isolated fixtures cover native window routing, diagnostics and NSIS handoff.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.platform !== "win32")
  throw new Error("Windows-only IPC smoke test");
const workspaceSwitch = process.argv[2] === "--isolated-workspace-switch";
const layoutRestore = process.argv[2] === "--isolated-layout-restore";
const workbenchResume = process.argv[2] === "--isolated-workbench-resume";
const sessionPanel = process.argv[2] === "--isolated-session-panel";
const handoff = process.argv[2] === "--isolated-handoff" || workbenchResume;
const diagnostics = process.argv[2] === "--isolated-diagnostics";
const sdkFlow = process.argv[2] === "--isolated-sdk-flow";
const promptLatency = process.argv[2] === "--isolated-prompt-latency";
const isolatedAgent = promptLatency || sdkFlow;
const sessionAbsent = process.argv[2] === "--isolated-session-absent";
const crashRecovery = process.argv[2] === "--isolated-migration-crash";
const lifecycle = process.argv[2] === "--isolated-migration-lifecycle";
const sessionRecovery =
  sessionAbsent ||
  crashRecovery ||
  process.argv[2] === "--isolated-session-recovery";
const isolated =
  sessionPanel ||
  layoutRestore ||
  workspaceSwitch ||
  handoff ||
  diagnostics ||
  isolatedAgent ||
  sessionRecovery ||
  lifecycle ||
  process.argv[2] === "--isolated-window";
const root = path.resolve("src-tauri/target/update-ipc-tests");
await fs.mkdir(root, { recursive: true });
const fixture = isolated ? await prepareIsolatedWindow(handoff) : undefined;
const executable =
  fixture?.executable ??
  path.resolve(
    process.argv[2] ??
      "src-tauri/target/x86_64-pc-windows-msvc/release/desktop.exe",
  );
await fs.access(executable);
const profile = await fs.mkdtemp(path.join(root, "profile-"));
if (crashRecovery) {
  const data = path.dirname(fixture.removalProjects[0]);
  for (const stage of ["before-log", "during-cleanup", "after-cleanup"]) {
    const child = spawn(executable, [], {
      windowsHide: true,
      env: {
        ...process.env,
        ...fixture.environment,
        WEBVIEW2_USER_DATA_FOLDER: profile,
        AAW_MIGRATION_CHECKPOINT: stage,
      },
    });
    const exit = new Promise((resolve, reject) => {
      child.once("exit", resolve);
      child.once("error", reject);
    });
    try {
      await waitFor(
        stage,
        async () =>
          (await fs
            .readFile(path.join(data, "migration-checkpoint"), "utf8")
            .catch(() => "")) === stage,
        60000,
      );
      const journals = await fs
        .readdir(path.join(data, "runtime/session-recovery"))
        .catch((e) => {
          if (e.code === "ENOENT") return [];
          throw e;
        });
      if (stage === "before-log") assert.equal(journals.length, 0);
      else {
        assert.equal(journals.length, 1);
        const journal = JSON.parse(
          await fs.readFile(
            path.join(data, "runtime/session-recovery", journals[0]),
            "utf8",
          ),
        );
        assert.equal(
          journal.phase,
          stage === "during-cleanup" ? "cleaning" : "webview",
        );
        assert.equal(journal.owner.sessionId, "aaw-recovery-smoke");
      }
    } finally {
      child.kill("SIGKILL");
      await exit;
    }
    console.log("PASS: forced Desktop termination at", stage);
  }
}
const listener = net.createServer();
await new Promise((resolve, reject) => {
  listener.once("error", reject);
  listener.listen(0, "127.0.0.1", resolve);
});
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const launch = () =>
  spawn(executable, [], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port,
      ...fixture?.environment,
    },
  });
const launchStartedAt = Date.now();
let child = launch();
let ended = false;
let exitCode;
let spawnError;
const observeExit = () =>
  new Promise((resolve) => {
    child.once("error", (error) => {
      spawnError = error;
      ended = true;
      resolve();
    });
    child.once("exit", (code) => {
      exitCode = code;
      ended = true;
      resolve();
    });
  });
let exited = observeExit();
const processFailure = () =>
  spawnError ??
  new Error(
    "Desktop exited unexpectedly: " +
      (typeof exitCode === "number"
        ? "0x" + (exitCode >>> 0).toString(16)
        : String(exitCode)),
  );
let socket;
try {
  async function connectPage(matches, afterHandoff = false) {
    let target;
    for (let attempt = 0; attempt < 300; attempt++) {
      if (ended && !afterHandoff) throw processFailure();
      try {
        const response = await fetch(
          "http://127.0.0.1:" + port + "/json/list",
          {
            signal: AbortSignal.timeout(1000),
          },
        );
        target = (await response.json()).find(
          (entry) => entry.type === "page" && matches(entry.url),
        );
        if (target?.webSocketDebuggerUrl) break;
      } catch {
        // WebView2 starts asynchronously.
      }
      await delay(100);
    }
    assert.ok(
      target?.webSocketDebuggerUrl,
      "Desktop WebView2 page did not start",
    );
    const connection = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("CDP connection timed out")),
        5000,
      );
      connection.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      connection.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error("CDP connection failed"));
        },
        { once: true },
      );
    });
    return connection;
  }
  const desktopPage = (url) =>
    (fixture
      ? url.startsWith(`${fixture.origin}/`)
      : /tauri|localhost|index\.html/.test(url)) &&
    !url.includes("diagnostics=1");
  socket = await connectPage(desktopPage);
  let sequence = 0;
  const evaluateOn = (connection, expression) =>
    new Promise((resolve, reject) => {
      const id = ++sequence;
      const finish = (error, value) => {
        clearTimeout(timer);
        connection.removeEventListener("message", receive);
        connection.removeEventListener("close", closed);
        if (error) reject(error);
        else resolve(value);
      };
      const receive = (event) => {
        const message = JSON.parse(event.data);
        if (message.id !== id) return;
        if (message.error || message.result?.exceptionDetails)
          finish(new Error(JSON.stringify(message)));
        else finish(null, message.result.result.value);
      };
      const closed = () => finish(new Error("Desktop disconnected during IPC"));
      const ipcTimeout = lifecycle && process.env.AAW_ARCHIVE_DELETE_BENCH === "1" ? 180_000 : 15_000;
      const timer = setTimeout(() => finish(new Error("IPC timed out")), ipcTimeout);
      connection.addEventListener("message", receive);
      connection.addEventListener("close", closed);
      connection.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
    });
  const evaluate = (expression) => evaluateOn(socket, expression);
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (ended) throw processFailure();
    try {
      ready = await evaluate(
        "Boolean(document.readyState === 'complete' && " +
          "document.querySelector('#root') && window.__TAURI_INTERNALS__?.invoke)",
      );
      if (ready) break;
    } catch {
      // Initial navigation can destroy the first execution context.
    }
    await delay(100);
  }
  assert.ok(ready, "Desktop IPC bridge did not become ready");
  const result = await evaluate(
    "window.__TAURI_INTERNALS__.invoke('update_install')" +
      ".then(() => 'unexpected success', e => String(e))",
  ).catch(async (error) => {
    await Promise.race([exited, delay(2000)]);
    throw ended ? processFailure() : error;
  });
  assert.equal(result, "请先确认更新版本");
  await delay(250);
  if (ended) throw processFailure();
  console.log(
    "PASS: real update_install IPC rejects an unprepared update and keeps Desktop alive",
  );
  const invoke = (command, args = { label: "main" }) =>
    `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`;
  const click = (name) =>
    `document.querySelector('[data-testid="window-control-${name}"]').click()`;
  const dialog = `document.querySelector('[role="dialog"][aria-label="关闭确认"]')`;
  const clickDialog = (name) =>
    `[...${dialog}.querySelectorAll('button')].find(b => b.textContent.trim() === '${name}').click()`;
  if (sessionPanel) {
    const { verifySessionPanel } = await import("./verifySessionPanel.mjs");
    for (const restarted of [false, true]) {
      if (restarted) {
        ended = false;
        socket.close();
        child = launch();
        exited = observeExit();
        socket = await connectPage(desktopPage);
      }
      await verifySessionPanel({
        port,
        origin: fixture.origin,
        workspace: fixture.removalProjects[0],
        restarted,
      });
      await Promise.race([exited, delay(15000)]);
      assert.ok(ended && exitCode === 0, "Desktop did not exit normally");
    }
    console.log("PASS: session panel, editor save and full Desktop restart");
  } else if (workbenchResume) {
    const { seedWorkbench, assertResumedWorkbench } =
      await import("./verifyWorkbenchResume.mjs");
    const close = async () => {
      await evaluate(invoke("set_close_to_tray", { enabled: false }));
      await evaluate(click("close"));
      await waitFor("退出确认", () => evaluate(`Boolean(${dialog})`));
      await evaluate(clickDialog("退出"));
    };
    const expected = await seedWorkbench({
      evaluate, waitFor, workspace: fixture.removalProjects[0], origin: fixture.origin,
    });
    await close();
    await Promise.race([exited, delay(15000)]);
    assert.ok(ended && exitCode === 0, "Desktop did not exit normally");
    const saved = JSON.parse(await fs.readFile(path.join(fixture.dataDirectory, "configuration/preferences.json"), "utf8"));
    const checkpoint = JSON.parse(saved["aaw-desktop/layout/workbench-resume.v1"]);
    assert.equal(checkpoint.session?.id, expected.sessionId);
    console.log(JSON.stringify({ savedWindow: checkpoint.placement, beforeClose: expected.placement }));
    ended = false;
    socket.close();
    const started = performance.now();
    child = launch();
    exited = observeExit();
    socket = await connectPage(desktopPage);
    await assertResumedWorkbench({ evaluate, waitFor, expected });
    console.log(JSON.stringify({ normalRestartMs: Math.round(performance.now() - started) }));
    await waitFor("签名更新准备完成", () =>
      evaluate(`(${invoke("update_status")}).then(s => s.installed && s.phase === "ready")`),
    );
    await evaluate(`(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const { preferences } = await invoke("update_status");
      await invoke("update_preferences", { preferences: { ...preferences, autoInstall: true } });
    })()`);
    await Promise.race([exited, delay(20000)]);
    assert.ok(ended && exitCode === 0, "Automatic update did not hand off");
    await fixture.verifyHandoff();
    socket.close();
    socket = await connectPage(desktopPage, true);
    await assertResumedWorkbench({ evaluate, waitFor, expected });
    const disconnected = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    await close();
    assert.equal(await Promise.race([disconnected.then(() => true), delay(15000, false)]), true);
    await fixture.uninstall();
    console.log("PASS: ordinary exit and automatic upgrade restored workspace, session and tabs");
  } else if (workspaceSwitch) {
    const { verifyWorkspaceSwitch } = await import("./verifyWorkspaceSwitch.mjs");
    await verifyWorkspaceSwitch({ evaluate, pid: child.pid, bootMs: Date.now() - launchStartedAt });
  } else if (layoutRestore) {
    const { verifyLayoutRestore } = await import("./verifyLayoutRestore.mjs");
    await verifyLayoutRestore({ evaluate, invoke, waitFor });
  } else if (lifecycle) {
    const { verifyLifecycle } = await import("./verifySessionLifecycle.mjs");
    await verifyLifecycle({
      evaluate,
      invoke,
      waitFor,
      workspace: fixture.removalProjects[0],
      destination: profile,
      restart: async () => {
        socket.close();
        child.kill();
        await exited;
        ended = false;
        child = launch();
        exited = observeExit();
        socket = await connectPage(desktopPage);
      },
    });
  } else if (sessionRecovery) {
    const { verifyRecovery } = await import("./verifySessionRecovery.mjs");
    await verifyRecovery({
      evaluate,
      waitFor,
      workspace: fixture.removalProjects[0],
      absent: sessionAbsent,
    });
  } else if (sdkFlow) {
    const { verifySdkFlow } = await import("./verifySdkFlow.mjs");
    await verifySdkFlow({
      evaluate, invoke, waitFor,
      receiptPath: fixture.receiptPath,
    });
  } else if (promptLatency) {
    const { verifyPromptLatency } = await import("./verifyPromptLatency.mjs");
    for (const workspace of fixture.latencyWorkspaces) {
      console.log(`实测工作区 ${workspace}`);
      await verifyPromptLatency({
        receiptPath: fixture.receiptPath,
        evaluate,
        invoke,
        waitFor,
        workspace,
      });
      await fs.unlink(fixture.receiptPath);
    }
  } else if (handoff) {
    await waitFor("signed fixture update", () =>
      evaluate(
        "window.__TAURI_INTERNALS__.invoke('update_status').then(s => s.installed && s.phase === 'ready')",
      ),
    );
    await waitFor("native update entry", () =>
      evaluate(
        `Boolean(document.querySelector('button[aria-label="更新 Desktop"]'))`,
      ),
    );
    const entry = `document.querySelector('button[aria-label="更新 Desktop"]')`;
    const card = `document.querySelector('section[aria-label="Desktop 更新"]')`;
    const clickCard = (text) =>
      evaluate(`[...${card}.querySelectorAll('button')].find(button => button.textContent.trim() === '${text}').click()`);
    const openCard = async () => {
      await evaluate(`${entry}.click()`);
      await waitFor("update card", () => evaluate(`Boolean(${card}?.offsetWidth)`));
    };
    await openCard();
    await clickCard("查看更新详情");
    await waitFor("expanded notes", () =>
      evaluate(`Boolean(${card}?.querySelector('[aria-label="更新说明正文"]'))`),
    );
    await clickCard("稍后更新");
    await waitFor("dismissed card", () => evaluate(`!${card}`));
    assert.equal(ended, false);
    await openCard();
    console.log("PASS: expanded notes, deferred, reopened update card; old PID", child.pid);
    await clickCard("立即重启");
    await Promise.race([exited, delay(15000)]);
    assert.ok(ended, "The update UI did not hand off and exit");
    assert.equal(exitCode, 0);
    await fixture.verifyHandoff();
    socket.close();
    socket = await connectPage(desktopPage, true);
    await waitFor("restarted Desktop workspace", () =>
      evaluate(
        "Boolean(document.querySelector('[data-testid=\"desktop-window-controls\"]'))",
      ),
    );
    const status = await evaluate(invoke("update_status", {}));
    assert.equal(status.currentVersion, "9000.0.0");
    await evaluate(invoke("set_close_to_tray", { enabled: false }));
    await evaluate(click("close"));
    await waitFor("restarted Desktop close confirmation", () =>
      evaluate(`Boolean(${dialog})`),
    );
    const disconnected = new Promise((resolve) =>
      socket.addEventListener("close", resolve, { once: true }),
    );
    await evaluate(clickDialog("退出"));
    assert.equal(
      await Promise.race([disconnected.then(() => true), delay(15000, false)]),
      true,
      "Restarted fixture did not exit",
    );
    await fixture.uninstall();
    console.log(
      "PASS: signed update confirmed in Desktop, old process exited, NSIS replaced the app, and restarted Desktop loaded the workspace",
    );
  } else if (diagnostics) {
    let sessionId = randomUUID();
    const call = (command, args) => evaluate(invoke(command, args));
    await call("plugin:window|show");
    await waitFor(
      "Workbench window controls",
      () =>
        evaluate(
          "Boolean(document.querySelector('[data-testid=\"desktop-window-controls\"]'))",
        ),
      30000,
    );
    await call("browser_create_space", {
      windowId: "main",
      workspaceId: sessionId,
      sessionId,
    });
    const openBrowserTab = () =>
      call("browser_create_tab", {
        sessionId,
        url: `${fixture.origin}/favicon.ico`,
        bounds: { x: 0, y: 0, width: 320, height: 240 },
      });
    const terminalRequest = { request: { cols: 80, rows: 24 } };
    const acpRequest = {
      program: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
    };
    const checkTerminal = async () => {
      const { handle, shell } = await call("pty_spawn", terminalRequest);
      try {
        assert.ok(Number.isInteger(handle) && shell);
      } finally {
        await call("pty_kill", { handle });
        await call("pty_release", { handle });
      }
    };
    try {
      const { tabId } = await openBrowserTab();
      for (const visible of [true, false]) {
        await call("browser_set_visible", { sessionId, tabId, visible });
        await checkTerminal();
      }
      const { handle } = await call("acp_spawn", acpRequest);
      assert.ok(Number.isInteger(handle));
      await call("acp_kill_tree", { handle });
      await call("acp_release", { handle });
      const logBatch = {
        delivery: { epoch: sessionId, sequence: 1 },
        entries: [
          {
            level: "info",
            channel: "ipc-smoke",
            message: "诊断回归",
            context: {},
          },
        ],
      };
      await call("diagnostics_append", logBatch);
      await call("diagnostics_append", logBatch);
      await call("diagnostics_acp_append", {
        record: {
          line: "{}",
          connectionId: sessionId,
          direction: "in",
          at: Date.now(),
        },
      });
      await call("diagnostics_flush");
      const persisted = await call("diagnostics_query", {
        query: { channel: "ipc-smoke" },
      });
      assert.equal(persisted.length, 1);
      assert.ok(Array.isArray(await call("diagnostics_probe_take")));
      assert.ok(
        await call("diagnostics_snapshot", { snapshot: { connections: [] } }),
      );
      const rows = await call("diagnostics_storage_list");
      assert.ok(rows.length > 0);
      const { key } = rows[0];
      assert.equal(
        await call("diagnostics_storage_remove", { key, revision: "stale" }),
        false,
      );

      await call("diagnostics_open");
      const diagnosticSocket = await connectPage((url) =>
        url.includes("diagnostics=1"),
      );
      try {
        const read = (expression) => evaluateOn(diagnosticSocket, expression);
        const directList = invoke("diagnostics_storage_list", {});
        assert.equal(
          await read(`${directList}.then(() => 'unexpected success', String)`),
          "只有主窗口可以管理日志存储",
        );
        for (const [command, args, error] of [
          ["pty_spawn", terminalRequest, "只有主窗口可以启动终端"],
          ["acp_spawn", acpRequest, "只有主窗口可以启动 ACP 进程"],
          ["force_close", {}, "只有主窗口可以确认退出"],
        ]) {
          assert.equal(
            await read(
              `${invoke(command, args)}.then(() => 'unexpected success', String)`,
            ),
            error,
          );
        }
        assert.equal(
          (await read(invoke("codeagent_credit_quota", {}))).status,
          "unavailable",
        );
        assert.equal(
          (await read(invoke("codeagent_token_quota", {}))).status,
          "unavailable",
        );
        assert.ok(await read(invoke("diagnostics_snapshot", {})));
        const storageTab = `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === '存储')`;
        const logCategory = `[...document.querySelectorAll('[aria-label="Desktop 存储"] button[aria-controls]')].find(button => button.textContent.includes('诊断日志'))`;
        await waitFor("diagnostics Storage tab", () =>
          read(`Boolean(${storageTab})`),
        );
        await read(`${storageTab}.click()`);
        await waitFor(
          "diagnostics log category via primary Webview",
          async () => {
            const errors = await read(
              `Array.from(document.querySelectorAll('[aria-label="Desktop 存储"] [role="alert"]'), alert => alert.textContent)`,
            );
            assert.deepEqual(
              errors.filter((message) =>
                /诊断日志|WebviewWindow|主窗口未返回/.test(message),
              ),
              [],
            );
            return read(`Boolean(${logCategory})`);
          },
        );
        const logDetails = `document.getElementById((${logCategory}).getAttribute('aria-controls'))`;
        const action = (label) =>
          `[...${logDetails}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)})`;
        await read(`${logCategory}.click()`);
        await waitFor("diagnostics log selection", () =>
          read(`!(${action("全选")}).disabled`),
        );
        await read(`${action("全选")}.click()`);
        await waitFor("diagnostics cleanup action", () =>
          read(`!(${action("清理")}).disabled`),
        );
        await read(`${action("清理")}.click()`);
        const confirmation = `document.querySelector('[role="alertdialog"][aria-label="确认清理"]')`;
        await waitFor("diagnostics cleanup preview", () =>
          read(
            `Boolean(${confirmation}?.textContent.includes('清理 · 诊断日志'))`,
          ),
        );
        await read(
          `[...${confirmation}.querySelectorAll('button')].find(button => button.textContent.trim() === '确认清理').click()`,
        );
        const listed = async () =>
          (await call("diagnostics_storage_list")).some(
            (row) => row.key === key,
          );
        await waitFor(
          "confirmed cleanup removed the isolated log",
          async () => !(await listed()),
        );
      } finally {
        diagnosticSocket.close();
      }
    } finally {
      await call("browser_close_session", { sessionId });
    }
    assert.ok(Array.isArray(await call("diagnostics_storage_list")));
    await checkTerminal();
    console.log(
      "PASS: diagnostics, PTY and ACP with a native browser child, plus secondary-window denial",
    );
    sessionId = randomUUID();
    await call("browser_create_space", {
      windowId: "main",
      workspaceId: sessionId,
      sessionId,
    });
    await openBrowserTab();
    // 直接验证原生命令，避免正常退出准备流程先释放子视图。
    const forceClose = call("force_close").catch((error) => error);
    await Promise.race([exited, delay(15000)]);
    if (!ended) {
      const failure = await forceClose;
      throw failure instanceof Error
        ? failure
        : new Error("Force close did not exit with a browser child");
    }
    assert.equal(exitCode, 0);
    console.log("PASS: native force close with a browser child");
  } else if (fixture) {
    const maximized = (expected) =>
      `(${invoke("plugin:window|is_maximized")}).then(value =>
        value === ${JSON.stringify(expected)} &&
        document.querySelector('[data-testid="window-control-maximize"]').dataset.maximized === String(value))`;
    await waitFor("isolated update preferences", () =>
      evaluate(
        "window.__TAURI_INTERNALS__.invoke('update_status').then(s => !s.installed && !s.preferences.autoCheck)",
      ),
    );
    await waitFor("Workbench window controls", () =>
      evaluate(
        "Boolean(document.querySelector('[data-testid=\"desktop-window-controls\"]'))",
      ),
    );
    await evaluate(invoke("plugin:window|show"));
    const diagnosticsMenuItem = `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === '打开诊断')`;
    await evaluate(
      `document.querySelector('[data-testid="help-menu-button"]').click()`,
    );
    await waitFor("diagnostics menu entry", () =>
      evaluate(`Boolean(${diagnosticsMenuItem})`),
    );
    await evaluate(`${diagnosticsMenuItem}.click()`);
    const diagnosticSocket = await connectPage((url) =>
      url.includes("diagnostics=1"),
    );
    try {
      await waitFor("standalone Diagnostics window", () =>
        evaluateOn(
          diagnosticSocket,
          `
          document.querySelector('h1')?.textContent === 'AAW Desktop 诊断' &&
          Boolean(document.querySelector('[aria-label="诊断视图"]')) &&
          !document.querySelector('[data-testid="desktop-window-controls"]')
        `,
        ),
      );
      console.log(
        "PASS: Workbench opens the standalone native Diagnostics window",
      );
    } finally {
      diagnosticSocket.close();
    }
    const [target, other] = fixture.removalProjects;
    const projectRow = (project) =>
      `[...document.querySelectorAll('[aria-label="项目树"] button[title]')].find(row => row.title === ${JSON.stringify(project)})`;
    const removalDialog = `document.querySelector('[role="dialog"][aria-label="确认移除项目"]')`;
    const openRemoval = async () => {
      await waitFor("previous project menu dismissed", () =>
        evaluate(
          `!document.querySelector('[role="menu"][aria-label="项目菜单"]')`,
        ),
      );
      await evaluate(
        `${projectRow(target)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`,
      );
      const item = `[...document.querySelectorAll('[role="menuitem"]')].find(entry => entry.textContent.trim() === '从列表移除')`;
      await waitFor("project removal menu entry", () =>
        evaluate(`Boolean(${item})`),
      );
      await evaluate(`${item}.click()`);
      await waitFor("project removal confirmation", () =>
        evaluate(`Boolean(${removalDialog})`),
      );
    };
    const chooseRemoval = (label) =>
      evaluate(
        `[...${removalDialog}.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`,
      );
    await waitFor("fixture projects", () =>
      evaluate(`Boolean(${projectRow(target)} && ${projectRow(other)})`),
    );
    await openRemoval();
    await chooseRemoval("取消");
    await waitFor("cancelled project removal", () =>
      evaluate(`!${removalDialog} && Boolean(${projectRow(target)})`),
    );
    await openRemoval();
    await chooseRemoval("确认移除");
    await waitFor("confirmed project removal", () =>
      evaluate(
        `!(${projectRow(target)}) && Boolean(${projectRow(other)}) &&
        JSON.parse(localStorage.getItem('aaw-desktop/workspace/v1')).recent.every(entry => entry.path !== ${JSON.stringify(target)})`,
      ),
    );
    console.log(
      "PASS: native project removal confirms, persists and preserves the other project",
    );
    for (const expected of [true, false]) {
      await evaluate(click("maximize"));
      await waitFor(`native maximized state ${expected}`, () =>
        evaluate(maximized(expected)),
      );
    }
    await evaluate(click("minimize"));
    await waitFor("native minimized state", () =>
      evaluate(invoke("plugin:window|is_minimized")),
    );
    await evaluate(invoke("plugin:window|unminimize"));
    await waitFor("native restored state", () =>
      evaluate(
        `(${invoke("plugin:window|is_minimized")}).then(value => !value)`,
      ),
    );
    await evaluate(click("close"));
    await waitFor("native close confirmation", () =>
      evaluate(`Boolean(${dialog})`),
    );
    await evaluate(clickDialog("取消"));
    await waitFor("dismissed close confirmation", () => evaluate(`!${dialog}`));
    assert.equal(ended, false);
    await evaluate(click("close"));
    await waitFor("second native close confirmation", () =>
      evaluate(`Boolean(${dialog})`),
    );
    await evaluate(clickDialog("退出"));
    await Promise.race([exited, delay(15000)]);
    assert.ok(ended, "Confirmed close did not exit the isolated Desktop");
    assert.equal(exitCode, 0);
    console.log(
      "PASS: real Workbench maximize, restore, minimize, cancel close and confirmed close",
    );
  }
} finally {
  socket?.close();
  if (!ended) child.kill();
  await Promise.race([exited, delay(5000)]);
  // Only remove the profile created by this test, never an existing app profile.
  if (
    path
      .normalize(await fs.realpath(profile))
      .toLowerCase()
      .startsWith((await fs.realpath(root)).toLowerCase() + path.sep)
  ) {
    await fs
      .rm(profile, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      })
      .catch((error) => console.warn("Test profile cleanup:", error.message));
  } else {
    console.error("Unexpected test profile path; preserved for inspection");
    process.exitCode = 1;
  }
  await fixture?.dispose();
}

async function waitFor(label, read, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await read()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function prepareIsolatedWindow(handoff) {
  let devOrigin =
    process.env.AAW_CORDIS_SMOKE_DEV_ORIGIN ?? "http://localhost:1420";
  let vite;
  const identifier = `com.aaw.cordis-smoke.${randomUUID()}`;
  assert.ok(process.env.LOCALAPPDATA, "LOCALAPPDATA is required");
  const dataRoot = await fs.realpath(process.env.LOCALAPPDATA);
  const dataDirectory = path.join(dataRoot, identifier);
  const identity = {
    id: "cordis-smoke",
    name: "Cordis smoke",
    employeeId: "test",
    email: null,
    department: null,
    source: "dev",
    loggedInAt: new Date().toISOString(),
  };
  const account = JSON.stringify({ version: 1, user: identity });
  const peer = path.join(dataDirectory, "acp-peer.mjs");
  const removalProjects = ["remove-project", "keep-project"].map((name) =>
    path.join(dataDirectory, name),
  );
  const realWorkspaces =
    promptLatency && process.env.AAW_LATENCY_WORKSPACE
      ? process.env.AAW_LATENCY_WORKSPACE.split(";")
          .filter(Boolean)
          .map((p) => path.resolve(p))
      : [];
  if (realWorkspaces.length)
    removalProjects.splice(0, removalProjects.length, ...realWorkspaces);
  const agent = {
    id: "custom-native-smoke",
    name: "Native smoke ACP peer",
    command: [process.execPath, peer],
  };
  // 撤销只接受能核对本轮工具 ID 的变更日志。使用隔离的模拟 CodeAgent，
  // 连同日志目录一起绑定到本次测试，避免启动本机安装的 Agent。
  const journalAgent = path.join(dataDirectory, "codeagent.cmd");
  const agentHome = path.join(dataDirectory, "agent-fixture");
  const preferences = JSON.stringify({
    agents: [agent],
    activeAgentId: lifecycle || isolatedAgent ? "codeagent" : agent.id,
    ...(sdkFlow && {
      codeagentRuntime: "sdk",
      agentSettings: {
        codeagent: {
          executablePath: journalAgent,
          sdkExecutablePath: path.join(agentHome, "codeagentcli.exe"),
        },
      },
    }),
    ...(promptLatency && {
      agentSettings: { codeagent: { executablePath: journalAgent } },
    }),
  });
  const multi = sdkFlow && process.argv.includes("--multi-root");
  const primary = multi
    ? "//aaw-project/" +
      randomUUID() +
      "/" +
      encodeURIComponent(removalProjects[0])
    : removalProjects[0];
  const workspaces = JSON.stringify({
    version: 1,
    ...(multi && {
      projectFolders: {
        [primary]: { name: "SDK A+B", relatedPaths: [removalProjects[1]] },
      },
    }),
    recent: (multi ? [primary] : removalProjects).map((path) => ({
      path,
      lastOpenedAt: new Date().toISOString(),
    })),
  });
  const seed = `<script>
    localStorage.setItem("aaw-desktop.auth.v1", ${JSON.stringify(account)});
    localStorage.setItem("aaw-desktop.settings.v1", ${JSON.stringify(preferences)});
    ${handoff && !workbenchResume ? "" : `if (!location.search) localStorage.setItem("aaw-desktop/workspace/v1", ${JSON.stringify(workspaces)});`}
  </script>`;
  const server = http.createServer(async (request, response) => {
    try {
      const incoming = new URL(request.url, "http://fixture");
      if (workbenchResume && incoming.pathname.startsWith("/restore-page/")) {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<!doctype html><title>Restore fixture</title><p>Restore fixture</p>");
        return;
      }
      const url = new URL(devOrigin);
      url.pathname = incoming.pathname;
      url.search = incoming.search;
      const upstream = await fetch(url, { redirect: "error" });
      const type = upstream.headers.get("content-type");
      if (type) response.setHeader("content-type", type);
      response.statusCode = upstream.status;
      if (type?.includes("text/html")) {
        response.end(
          (await upstream.text()).replace("<head>", `<head>${seed}`),
        );
      } else {
        response.end(Buffer.from(await upstream.arrayBuffer()));
      }
    } catch {
      response.writeHead(502).end();
    }
  });
  let ownsData = false;
  let installedFixture;
  const dispose = async () => {
    server.close();
    server.closeAllConnections();
    await vite?.close();
    if (installedFixture && !installedFixture.uninstalled) {
      console.warn(`Preserved isolated update logs in ${dataDirectory}`);
      return;
    }
    if (ownsData) {
      const actual = await fs.realpath(dataDirectory);
      const relative = path.relative(dataRoot, actual).toLowerCase();
      // A packaged runner can redirect LocalAppData to its MSIX LocalCache.
      const parts = relative.split(path.sep);
      const redirected =
        parts.length === 5 &&
        parts[0] === "packages" &&
        parts[2] === "localcache" &&
        parts[3] === "local" &&
        parts[4] === identifier;
      assert.ok(
        relative === identifier || redirected,
        `Unexpected fixture path: ${actual}`,
      );
      await fs.rm(actual, {
        recursive: true,
        force: true,
        maxRetries: sdkFlow ? 1 : 10,
        retryDelay: 100,
      }).catch(error => {
        if (!sdkFlow || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
        console.warn("系统仍占用隔离测试目录中的文件，保留被占用项", error.code);
      });
    }
  };
  try {
    if (
      (layoutRestore ||
        workspaceSwitch ||
        isolatedAgent ||
        sessionRecovery ||
        lifecycle ||
        handoff ||
        sessionPanel) &&
      !process.env.AAW_CORDIS_SMOKE_DEV_ORIGIN
    ) {
      const { createServer } = await import("vite");
      vite = await createServer({
        cacheDir: "node_modules/.cache/aaw-vite-prompt-latency",
        server: { host: "127.0.0.1", port: 0, hmr: false },
      });
      await vite.listen();
      devOrigin = vite.resolvedUrls.local[0];
    }
    assert.ok(
      (
        await fetch(devOrigin, {
          signal: AbortSignal.timeout(3000),
        })
      ).ok,
      `Start the Desktop development server at ${devOrigin} first`,
    );
    await fs.mkdir(dataDirectory);
    ownsData = true;
    if (!handoff || workbenchResume)
      await Promise.all(
        removalProjects
          .filter((p) => !realWorkspaces.includes(p))
          .map((p) => fs.mkdir(p)),
      );
    if (lifecycle) {
      const { seedLifecycle } = await import("./verifySessionLifecycle.mjs");
      await seedLifecycle(dataDirectory, removalProjects[0]);
    }
    // Keep startup and exit independent of Agents installed on the test machine.
    if (sessionRecovery) {
      const { seedRecovery } = await import("./verifySessionRecovery.mjs");
      await seedRecovery(dataDirectory, removalProjects[0], agent.id);
      await fs.writeFile(
        path.join(dataDirectory, "recovery-scenario"),
        sessionAbsent ? "absent" : "retry",
      );
    }
    if (sessionPanel)
      await fs.writeFile(
        path.join(removalProjects[0], "entry.txt"),
        "one\ntwo\nthree\n",
      );
    if (workbenchResume || sessionPanel) {
      await fs.writeFile(
        peer,
        `
        import { createInterface } from "node:readline";
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method, params } = JSON.parse(line);
          if (id === undefined) continue;
          const result = {
            initialize: { protocolVersion: 1, agentInfo: { name: "workbench-resume" }, agentCapabilities: { loadSession: true } },
            "session/new": { sessionId: "aaw-workbench-resume" },
            "session/list": { sessions: params?.cwd?.endsWith("remove-project")
              ? ${sessionPanel ? '["alpha","beta"].map(sessionId => ({sessionId,cwd:params.cwd,title:sessionId}))' : '[{ sessionId: "aaw-workbench-resume", cwd: params.cwd, title: "恢复会话" }]'} : [] },
            "session/close": {},
            "session/load": {},
          }[method];
          const response = result ? { result } : { error: { code: -32601, message: "Unsupported" } };
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\\n");
        }
      `,
      );
    } else if (promptLatency || sessionRecovery) {
      await fs.copyFile(
        new URL("../tests/fixtures/promptLatencyAgent.mjs", import.meta.url),
        peer,
      );
    } else
      await fs.writeFile(
        peer,
        `
      import { createInterface } from "node:readline";
      const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
      for await (const line of requests) {
        const { id, method } = JSON.parse(line);
        if (id === undefined) continue;
        const response = method === "initialize"
          ? { result: { protocolVersion: 1, agentInfo: { name: "native-smoke", version: "1" }, agentCapabilities: {} } }
          : { error: { code: -32601, message: "Method not found" } };
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\\n");
      }
    `,
      );
    const updates = path.join(dataDirectory, "updates");
    await fs.mkdir(updates);
    await fs.writeFile(
      path.join(updates, "preferences.json"),
      JSON.stringify({
        autoCheck: false,
        autoDownload: false,
        autoInstall: false,
        acceleration: false,
        contribute: false,
      }),
    );
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const config = JSON.parse(
      await fs.readFile("src-tauri/tauri.conf.json", "utf8"),
    );
    const override = {
      identifier,
      productName: `AAW Cordis Smoke ${identifier.split(".").at(-1)}`,
      build: { devUrl: `http://127.0.0.1:${server.address().port}` },
      app: {
        windows: [
          {
            ...config.app.windows[0],
            title: "AAW Cordis native smoke",
            visible: workbenchResume || sessionPanel,
            focus: false,
          },
        ],
      },
    };
    const keys = handoff ? generateKeyPairSync("ed25519") : undefined;
    const targetDir = path.resolve(process.env.CARGO_TARGET_DIR ?? "src-tauri/target");
    const build = (config) => run(
      "cargo",
      [
        "build",
        ...(crashRecovery || lifecycle
          ? ["--features", "migration-smoke"]
          : []),
        "--offline",
        ...(handoff ? ["--bin", "aaw"] : []),
        "--example",
        "cordis_native_smoke",
        "-j",
        "2",
      ],
      {
        cwd: path.resolve("src-tauri"),
        env: {
          ...process.env,
          CARGO_TARGET_DIR: targetDir,
          TAURI_CONFIG: JSON.stringify(config),
          ...(keys && {
            AAW_DESKTOP_UPDATE_PUBLIC_KEY: keys.publicKey
              .export({ type: "spki", format: "der" })
              .subarray(-32)
              .toString("base64"),
          }),
        },
      },
    );
    await build(override);
    const environment = { AAW_CORDIS_SMOKE_IDENTIFIER: identifier };
    if (sessionPanel) environment.AAW_DEV_INSTANCE_DIR = dataDirectory;
    if (isolatedAgent) {
      await fs.mkdir(path.join(agentHome, ".cac"), { recursive: true });
      await fs.writeFile(
        journalAgent,
        `@echo off\r\n"${process.execPath}" "%~dp0acp-peer.mjs"\r\n`,
      );
      environment.HOME = agentHome;
      environment.USERPROFILE = agentHome;
      environment.PATH = dataDirectory + path.delimiter + process.env.PATH;
      if (sdkFlow) {
        const { prepareSdkFlow } = await import("./verifySdkFlow.mjs");
        await prepareSdkFlow(agentHome);
        environment.AAW_DEV_INSTANCE_DIR = dataDirectory;
        environment.AAW_CODEAGENT_MOCK_LOG = path.join(dataDirectory, "prompt-receipts.jsonl");
      }
    }
    const executable = path.resolve(
      targetDir, "debug/examples/cordis_native_smoke.exe",
    );
    if (keys)
      installedFixture = await prepareInstalledUpdate(
        executable,
        override,
        updates,
        keys.privateKey,
        build,
      );
    return {
      origin: override.build.devUrl,
      dataDirectory,
      executable,
      environment,
      latencyWorkspaces: realWorkspaces.length
        ? realWorkspaces
        : removalProjects.slice(0, 1),
      receiptPath: path.join(dataDirectory, "prompt-receipts.jsonl"),
      removalProjects,
      dispose,
      ...installedFixture,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function run(program, args, options) {
  await new Promise((resolve, reject) => {
    const process = spawn(program, args, {
      stdio: "inherit",
      windowsHide: true,
      ...options,
    });
    process.once("error", reject);
    process.once("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${program} exited with ${code}`)),
    );
  });
}

async function prepareInstalledUpdate(binary, config, updates, privateKey, build) {
  const version = "9000.0.0";
  const directory = await fs.mkdtemp(
    path.join(await fs.realpath(root), "handoff-"),
  );
  const destination = path.join(directory, "Installed AAW fixture");
  const debug = path.join(directory, "debug");
  await fs.mkdir(debug);
  // Startup acknowledges the version embedded in the executable, not the NSIS metadata.
  const predecessor = path.join(directory, "predecessor.exe");
  await fs.copyFile(binary, predecessor);
  await build({ ...config, version });
  // Keep the test installer away from the real Explorer context menu.
  const template = path.join(directory, "installer.nsi");
  const source = await fs.readFile("src-tauri/installer/installer.nsi", "utf8");
  // The isolated installer must not register its temporary bin directory on the user's PATH.
  const isolatedSource = source
    .replace("AAWDesktop.OpenProject", config.identifier + ".OpenProject")
    .replace(/nsExec::Exec '[^'\r\n]*aaw\.exe" path (?:add|remove)'/g, 'Push "0"');
  assert.doesNotMatch(isolatedSource, /AAWDesktop\.OpenProject|aaw\.exe" path (?:add|remove)/);
  await fs.writeFile(template, isolatedSource);
  // Full NSIS installs require both TinyASR files before committing the swap.
  const assets = JSON.parse(await fs.readFile("services/voice-input/bundled.json", "utf8"));
  for (const [file, expected] of Object.entries(assets)) {
    const data = await fs.readFile(path.join("services/voice-input/dist", file));
    assert.equal(createHash("sha256").update(data).digest("hex"), expected, file);
  }
  const bundle = {
    windows: { nsis: { template } },
    resources: { "../services/voice-input/dist/tinyasr/": "voice-input/tinyasr/" },
  };
  await fs.copyFile(binary, path.join(debug, "desktop.exe"));
  await fs.copyFile(path.resolve(binary, "../../aaw.exe"), path.join(debug, "aaw.exe"));
  await run(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "bundle",
      "--debug",
      "--bundles",
      "nsis",
      "--ci",
      "--no-sign",
      "--no-binary-patching",
      "--config",
      JSON.stringify({ ...config, version, bundle }),
    ],
    { env: { ...process.env, CARGO_TARGET_DIR: directory } },
  );
  const bundles = path.join(debug, "bundle", "nsis");
  const installers = (await fs.readdir(bundles)).filter(
    (name) => name.endsWith("-setup.exe") || name.endsWith("_setup.exe"),
  );
  assert.equal(installers.length, 1);
  const installer = path.join(bundles, installers[0]);
  await run(installer, ["/S", "/NS", `/D=${destination}`], {
    windowsVerbatimArguments: true,
  });
  const executable = path.join(destination, "desktop.exe");
  const installedHash = createHash("sha256")
    .update(await fs.readFile(executable))
    .digest("hex");
  await fs.copyFile(predecessor, executable);
  assert.notEqual(createHash("sha256").update(await fs.readFile(executable)).digest("hex"), installedHash);
  const marker = path.join(destination, "preserve.txt");
  await fs.writeFile(marker, "preserve installed data");
  const bytes = await fs.readFile(installer);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await fs.copyFile(installer, path.join(updates, `${sha256}.exe`));
  const payload = Buffer.from(
    JSON.stringify({
      schema: 1,
      version,
      platform: "windows-x86_64",
      kind: "nsis",
      file_name: `AAW-Desktop-${version}-windows-x64-setup.exe`,
      size: bytes.length,
      sha256,
    }),
  );
  await fs.writeFile(
    path.join(updates, "ready.json"),
    JSON.stringify({
      payload: payload.toString("base64"),
      signature: sign(null, payload, privateKey).toString("base64"),
    }),
  );
  const state = {
    executable,
    uninstalled: false,
    async verifyHandoff() {
      const logFile = path.join(updates, "last-install.log");
      let log = "";
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        log = await fs.readFile(logFile, "utf8").catch((error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        });
        assert.ok(!log.includes("FAILED:"), log);
        if (log.includes("is accepting input.")) break;
        await delay(250);
      }
      console.log(log);
      assert.match(
        log,
        /waiting for Desktop to exit\.[\s\S]*Starting verified installer\.[\s\S]*Installer exit code: 0[\s\S]*is accepting input\./,
      );
      assert.equal(
        createHash("sha256")
          .update(await fs.readFile(executable))
          .digest("hex"),
        installedHash,
      );
      assert.equal(
        await fs.readFile(marker, "utf8"),
        "preserve installed data",
      );
      console.log("PASS: preserved data and matched installed desktop.exe SHA-256", installedHash);
    },
    async uninstall() {
      await run(path.join(destination, "uninstall.exe"), ["/S", "/UPDATE"]);
      const parent = await fs.realpath(root);
      const actual = await fs.realpath(directory);
      assert.equal(path.dirname(actual).toLowerCase(), parent.toLowerCase());
      assert.ok(path.basename(actual).startsWith("handoff-"));
      await fs.rm(actual, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
      state.uninstalled = true;
    },
  };
  return state;
}
