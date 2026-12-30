// 在 desktop/ 运行 node scripts/benchmark-acp-stream.mjs。仅连接本机测试对端，报文内的命令不会执行。
/* global window, document, location, MutationObserver, requestAnimationFrame */
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "playwright";

const fixtures = ["778", "781-reconstructed"].map((id) =>
  JSON.parse(
    readFileSync("tests/fixtures/codeagent-acp-issue" + id + ".json", "utf8"),
  ),
);
const rounds = Number(process.env.AAW_BENCH_ROUNDS ?? 3);

// 隔离原生传输，沿用 Desktop 的协议解析、会话、消息流和右上角状态卡。
async function transport() {
  const { standardAcpPeer } = await import("/tests/helpers/standardAcpPeer.ts");
  const peer = standardAcpPeer();
  const sessionId = location.search.slice(1);
  peer.handlers.set("initialize", () => ({
    protocolVersion: 1,
    agentInfo: { name: "codeagentcli", version: "1.2616.02" },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  }));
  peer.handlers.set("session/list", () => ({
    sessions: [{ sessionId, cwd: "D:/bench", title: "天气查询" }],
  }));
  peer.handlers.set("session/prompt", () => {
    window.benchPeer = peer;
    return new Promise(() => {});
  });
  return peer.client;
}

async function prepare() {
  while (!window.__aawDesktopReady)
    await new Promise((resolve) => setTimeout(resolve, 50));
  const r = await window.__aawDesktopReady;
  const snapshot = { loading: false, data: null };
  r.git.query = () => ({
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    invalidate: () => {},
  });
  r.account.loginAsDev({ name: "测试用户", employeeId: "bench" });
  await r.project.sessions.switchAgent("codeagent", undefined, "acp");
  r.project.projects.openWorkspace("D:/bench");
  await r.project.sessions.openSessionFromEntry(
    "D:/bench",
    location.search.slice(1),
  );
}

async function replay(rows) {
  const peer = window.benchPeer,
    store = window.__aawSessionStore;
  const sid = rows[0].message.params.sessionId;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const send = (text) =>
    peer.update(
      { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      sid,
    );
  const latencies = [],
    continuous = [],
    labels = [],
    frames = [],
    replies = [];
  // 可选的首段分段耗时，不采集正文。
  const timingObserver = new PerformanceObserver((list) => {
    for (const e of list.getEntriesByName("aaw:acp:first-frame"))
      frames.push([
        e.duration,
        e.detail.dispatchMs,
        e.detail.storeMs,
        e.detail.reactMs,
      ]);
  });
  timingObserver.observe({ type: "measure" });
  performance.mark("aaw:acp:trace");
  let commits = 0,
    current;
  const unsubscribe = store.subscribe((state) => {
    commits++;
    const text = state.items.at(-1)?.text;
    if (current && text?.includes(current.first))
      current.store ??= performance.now() - current.start;
  });
  // 正文可能以工具名开头。只在助手消息内查首段，避免把工作组的标题计作正文。
  const hasReply = (first) =>
    [...document.querySelectorAll('[data-item-kind="assistant"]')].some(
      (node) => node.textContent.includes(first),
    );
  const obs = new MutationObserver(() => {
    const text = document.body.textContent;
    const label = document
      .querySelector(".session-status-mini")
      ?.getAttribute("aria-label");
    if (label && label !== labels.at(-1)) labels.push(label);
    if (current) {
      const m = current;
      if (m.dom === undefined && text.includes(m.first)) {
        m.dom = performance.now() - m.start;
        requestAnimationFrame(() => (m.frame = performance.now() - m.start));
      }
      if (text.includes(m.last)) m.full ??= performance.now() - m.start;
    }
    for (const r of replies)
      if (r.ms === undefined && hasReply(r.first))
        r.ms = performance.now() - r.start;
    for (const [i, x] of continuous.entries())
      if (!x.ms && text.includes("样本" + i + "末"))
        x.ms = performance.now() - x.start;
  });
  obs.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["aria-label"],
  });
  async function probe(prefix) {
    const first = "探针" + latencies.length + "首",
      last = "探针" + latencies.length + "尾";
    current = { first, last, start: performance.now() };
    if (prefix) peer.send(prefix);
    send(first + "这是一段用于检查消息显示时间的正文。".repeat(18) + last);
    await sleep(350);
    if (!current.full || !current.frame || current.store === undefined)
      throw Error("探针未完整显示 " + JSON.stringify(current));
    latencies.push([current.store, current.dom, current.frame, current.full]);
    current = undefined;
  }
  await probe();
  let prev = 0;
  for (const { at, message } of rows) {
    // 保留密集返回间隔，压缩工具执行和模型等待时间。
    const time = Date.parse(at);
    await sleep(Math.min(130, time - prev));
    prev = time;
    const u = message.params.update;
    if (rows.length === 16 && u.status === "completed") await probe(message);
    else {
      if (u.sessionUpdate === "agent_message_chunk") {
        const first = u.content.text.replaceAll("`", "").slice(0, 4);
        if (hasReply(first)) throw Error("正文标记不唯一");
        replies.push({ first, start: performance.now() });
      }
      peer.send(message);
    }
  }
  await sleep(400);
  if (
    !labels.at(-1)?.includes("3/3") ||
    store.getState().taskSnapshot.tasks.some((t) => t.status !== "completed")
  )
    throw Error("进度异常 " + labels.join());
  if (rows.length > 16 && !document.body.textContent.includes("天气摘要"))
    throw Error("缺少天气正文");
  const writes = commits;
  for (let j = 0; j < 50; j++) {
    continuous.push({ start: performance.now() });
    send("样本" + j + "末 ");
    await sleep(20);
  }
  await sleep(500);
  obs.disconnect();
  unsubscribe();
  if (continuous.some((x) => x.ms === undefined)) throw Error("流式分片丢失");
  timingObserver.disconnect();
  performance.clearMarks("aaw:acp:trace");
  if (replies.some((x) => x.ms === undefined)) throw Error("未检测到正文");
  return {
    frames,
    replies: replies.map((r) => r.ms),
    labels: labels.length,
    writes,
    latencies: latencies.slice(1),
    continuous: continuous.map((x) => x.ms),
  };
}

// 单独测会话状态处理，排除挂载大量历史 DOM 的一次性成本。
async function history(fixtures) {
  const { createSessionStore } =
    await import("/src/plugins/project/conversation/sessionStore.ts");
  const { beginPerformance } =
    await import("/src/plugins/project/conversation/sessionPerformance.ts");
  const { createCodeAgentDialect } =
    await import("/src/plugins/agents/enhancements/codeagent/dialect.ts");
  const result = [];
  for (const rows of fixtures) {
    const sid = rows[0].message.params.sessionId;
    const tools = rows
      .map(
        ({
          message: {
            params: { sessionId, update },
          },
        }) => ({ ...update, type: update.sessionUpdate, sessionId }),
      )
      .filter((e) => e.type.startsWith("tool_call"));
    for (const size of [100, 1000, 5000]) {
      const items = Array.from({ length: size }, (_, i) => ({
        id: "a" + i,
        kind: "assistant",
        text: "消息",
        isStreaming: false,
        attachments: [],
      }));
      items.push({
        kind: "user",
        id: "user",
        text: "查询",
        performance: beginPerformance(Date.now()),
      });
      const durations = [];
      let writes;
      for (let i = 0; i < 35; i++) {
        const d = createCodeAgentDialect(),
          s = createSessionStore();
        s.setState({ items, activeSessionId: sid, isAgentRunning: true });
        writes = 0;
        s.subscribe(() => writes++);
        const start = performance.now();
        for (const e of tools) {
          const event = d.enhanceEvent(e);
          s.getState().handleEvent(event);
          for (const derived of d.deriveEvents(event))
            s.getState().handleEvent(derived);
        }
        if (i >= 5) durations.push(performance.now() - start);
        if (
          s
            .getState()
            .taskSnapshot.tasks.filter((t) => t.status === "completed")
            .length !== 3
        )
          throw Error("历史用例进度错误");
      }
      result.push({ events: tools.length, size, writes, durations });
    }
  }
  return result;
}

const server = await createServer({
  server: {
    host: "127.0.0.1",
    port: 41783,
    strictPort: true,
    open: false,
    hmr: false,
  },
  cacheDir: "node_modules/.cache/acp-stream-bench",
  plugins: [
    {
      name: "acp-bench",
      enforce: "pre",
      transform(src, id) {
        if (id.endsWith("/agents/launch/agentTransport.ts"))
          return "export const createAgentTransport=" + transport.toString();
      },
      transformIndexHtml(html) {
        return html.replace(
          "</body>",
          '<script type="module">(' +
            prepare.toString() +
            ")().catch(console.error)</script></body>",
        );
      },
    },
  ],
  logLevel: "silent",
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge" });
  for (let n = 0; n < rounds; n++) {
    for (const rows of fixtures) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        deviceScaleFactor: 1.25,
      });
      page.on("pageerror", (err) => console.error(err.message));
      await page.goto(
        "http://127.0.0.1:41783/?" + rows[0].message.params.sessionId,
      );
      await page.waitForFunction(() => {
        const s = window.__aawSessionStore?.getState();
        return (
          s?.isBound &&
          s.activeSessionId === location.search.slice(1) &&
          !s.isConnecting &&
          !s.openingSessionId
        );
      });
      const box = page.getByLabel("消息输入框", { exact: true });
      await box.fill("查询天气");
      await page.waitForTimeout(250);
      await box.press("Enter");
      await page.waitForFunction(() => !!window.benchPeer);
      await page.waitForTimeout(400);
      // 只测渲染主线程任务耗时和 JS 堆，不能据此推断整机 CPU 或进程驻留内存。
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Performance.enable");
      const measure = async () =>
        Object.fromEntries(
          (await cdp.send("Performance.getMetrics")).metrics.map(
            ({ name, value }) => [name, value],
          ),
        );
      const start = await measure();
      const result = await page.evaluate(replay, rows);
      const end = await measure();
      result.rendererTaskMs = 1000 * (end.TaskDuration - start.TaskDuration);
      result.heapMiB = end.JSHeapUsedSize / 1048576;
      console.log(JSON.stringify({ n, fixture: rows.length, ...result }));
      if (rows === fixtures[1])
        console.log(
          JSON.stringify({ history: await page.evaluate(history, fixtures) }),
        );
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
