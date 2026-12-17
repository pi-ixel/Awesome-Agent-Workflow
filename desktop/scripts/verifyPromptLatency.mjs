import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";

export async function verifyPromptLatency({
  evaluate,
  invoke,
  waitFor,
  workspace,
  receiptPath,
}) {
  const browser = !process.argv.includes("--no-browser");
  await evaluate(invoke("browser_set_agent_control", { enabled: browser }));
  const newSession = 'button[aria-label="新建会话"]';
  await waitFor("工作台初始化", () =>
    evaluate(`Boolean(document.querySelector('${newSession}'))`),
  );
  await evaluate(`document.querySelector('${newSession}').click()`);
  await waitFor("选择隔离项目", () =>
    evaluate(`(() => {
    const row = [...document.querySelectorAll('[aria-label="选择项目开始新会话"] button')]
      .find(b => b.innerText.includes(${JSON.stringify(basename(workspace))}));
    row?.click(); return Boolean(row);
  })()`),
  );
  const input = 'textarea[aria-label="消息输入框"]';
  const button = 'button[aria-label="发送"]:not(:disabled)';
  const receipts = async () => {
    try {
      const data = await readFile(receiptPath, "utf8");
      return data
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  // 首条消息可触发 session/new。后续测量同一已连接会话，并经过真实浏览器轮次收尾。
  let sessionId;
  // 默认保留三次冒烟。性能验收另测已就绪的普通消息，最后一轮写文件单列。
  const rounds = Number(
    process.argv.find((arg) => arg.startsWith("--samples="))?.slice(10) ?? 0,
  );
  assert.ok(
    Number.isSafeInteger(rounds) && rounds >= 0 && rounds <= 100,
    "样本数需在 0 至 100 间",
  );
  const operations = [
    "预热",
    ...Array.from({ length: rounds }, () => ["按钮", "Enter"]).flat(),
    "按钮",
    "Enter",
  ];
  const samples = { 按钮: [], Enter: [] };
  const writes = { 按钮: [], Enter: [] };
  // 只在独立测试窗口采样命令名与时刻，不解析或记录正文和 IPC 参数。
  if (rounds)
    await evaluate(`(() => {
    const send = window.fetch;
    const start = performance.now.bind(performance);
    window.__aawTiming = { marks: [], start: 0, restore: () => { window.fetch = send; } };
    window.fetch = function(url, ...args) {
      if (typeof url === "string" && url.includes("ipc.localhost/")) {
        const name = url.split("/").at(-1);
        if (name === "acp_stdin_write" || name.startsWith("browser_"))
          window.__aawTiming.marks.push([name, start()-window.__aawTiming.start]);
      }
      return send.call(this, url, ...args);
    };
  })()`);
  const filename = `aaw-latency-test-${randomUUID()}.txt`;
  const path = join(workspace, filename);
  await writeFile(path, "项目打开时的内容", { flag: "wx" });
  try {
    for (const [index, entry] of operations.entries()) {
      const final = index === operations.length - 1;
      const measuring = index > 0 && index <= rounds * 2;
      const text =
        "发送延迟测试 " +
        entry +
        (final ? " " + filename : measuring ? " " + index : "");
      await waitFor("可用的消息输入框", () =>
        evaluate(
          `Boolean(document.querySelector('${input}') && !window.__aawSessionStore.getState().isAgentRunning)`,
        ),
      );
      await evaluate(`(() => {
      const input = document.querySelector('${input}');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
      const waitingSince = Date.now();
      await waitFor(
        "启用发送按钮",
        async () => {
          const state = await evaluate(
            `({ready:!!document.querySelector('${button}'),error:window.__aawSessionStore.getState().turnChanges?.state.getState().projectError, alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent)})`,
          );
          if (state.error || state.alerts.some((a) => a.includes("重试")))
            throw new Error(JSON.stringify(state));
          return state.ready;
        },
        360_000,
      );
      if (!index)
        console.log(
          `首次输入就绪后等到可以发送 ${Date.now() - waitingSince} ms`,
        );
      if (final) await writeFile(path, "我发送前刚改的内容");
      const submittedAt = await evaluate(`(() => {
      const input = document.querySelector('${input}');
      const button = document.querySelector('${button}');
      if (window.__aawTiming) {
        window.__aawTiming.marks.length = 0;
        window.__aawTiming.start = performance.now();
      }
      const at = Date.now();
      ${entry === "Enter" ? 'input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));' : "button.click();"}
      return at;
    })()`);
      try {
        await waitFor(
          "Agent stdin 回执",
          async () => (await receipts()).length > index,
        );
      } catch (error) {
        const state = await evaluate(`(() => {
        const s = window.__aawSessionStore.getState();
        return { id: s.activeSessionId, error: s.lastError, running: s.isAgentRunning,
          messages: s.items.slice(-3), text: document.body.innerText.slice(-700) };
      })()`);
        throw new Error(JSON.stringify(state), { cause: error });
      }
      const rows = await receipts();
      assert.equal(rows.length, index + 1);
      const receipt = rows[index];
      assert.ok(
        receipt.prompt.some(
          (block) => block.type === "text" && block.text === text,
        ),
      );
      assert.equal(receipt.browser, browser, "浏览器 MCP 绑定必须匹配当前授权");
      sessionId ??= receipt.sessionId;
      assert.equal(receipt.sessionId, sessionId);
      if (browser) {
        assert.equal(
          await evaluate(invoke("browser_mcp_status", { sessionId })),
          "active",
        );
      }
      const ms = receipt.receivedAt - submittedAt;
      if (measuring) {
        const marks = await evaluate("window.__aawTiming.marks");
        if (index <= 2) console.log("发送分段", entry, JSON.stringify(marks));
        const sent = marks.find(([cmd]) => cmd === "acp_stdin_write");
        if (sent) writes[entry].push(sent[1]);
        samples[entry].push(ms);
      } else console.log(`${entry}：输入框到 Agent stdin ${ms} ms`);
      assert.ok(ms >= 0 && ms <= 500, `${entry}发送耗时 ${ms} ms`);
      await waitFor("回合结束", () =>
        evaluate("!window.__aawSessionStore.getState().isAgentRunning"),
      );
    }
    if (rounds) {
      for (const [entry, values] of Object.entries(samples)) {
        const timings = writes[entry].sort((a, b) => a - b);
        if (timings.length === rounds)
          console.log(
            "WebView2 输入到 ACP 写入 IPC（ms）",
            entry,
            JSON.stringify({
              count: timings.length,
              p50: timings[Math.ceil(rounds * 0.5) - 1],
              p95: timings[Math.ceil(rounds * 0.95) - 1],
            }),
          );
        assert.equal(values.length, rounds);
        values.sort((a, b) => a - b);
        const quantile = (p) => values[Math.ceil(rounds * p) - 1];
        console.log(
          "已就绪，WebView2 输入到 ACP 子进程 stdin（ms）",
          entry,
          JSON.stringify({
            count: values.length,
            p50: quantile(0.5),
            p95: quantile(0.95),
            max: values.at(-1),
          }),
        );
      }
    }
    const changes = "window.__aawSessionStore.getState().turnChanges";
    await waitFor("末轮的撤销数据", () =>
      evaluate(`(() => {
      const records=${changes}?.state.getState().records ?? [];
      return records.some(r=>r.files.some(f=>f.path===${JSON.stringify(filename)} && f.canRestore));
    })()`),
    );
    await evaluate(`(async () => {
      const c=${changes};
      const r=c.state.getState().records.find(r=>r.files.some(f=>f.path===${JSON.stringify(filename)}));
      await c.restore([${JSON.stringify(filename)}],r.id);
    })()`);
    assert.equal(await readFile(path, "utf8"), "我发送前刚改的内容");
    console.log("已验证撤销保留发送前的修改");
  } finally {
    if (rounds) await evaluate("window.__aawTiming.restore()").catch(() => {});
    await unlink(path);
  }
}
