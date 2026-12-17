// Windows 原生回归。只接受测试器新建的隔离配置目录与随仓库提供的本机模拟 CLI。
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function prepareSdkFlow(home) {
  // Windows 只会返回隔离用户目录中已存在的系统文件夹。
  for (const name of ["Local", "Roaming"])
    await mkdir(join(home, "AppData", name), { recursive: true });
  const config = join(home, ".cac");
  await copyFile(process.execPath, join(home, "codeagentcli.exe"));
  for (const file of [
    "./mock-codeagent-sdk.mjs",
    "../tests/fixtures/codeagent-1.2616.01.json",
  ]) {
    await copyFile(
      new URL(file, import.meta.url),
      join(config, file.split("/").at(-1)),
    );
  }
  await writeFile(join(config, "serve"), "import('./mock-codeagent-sdk.mjs')", {
    flag: "wx",
  });
}

function stats(label, values) {
  if (!values.length) return;
  values.sort((a, b) => a - b);
  const rank = (p) => values[Math.ceil(values.length * p) - 1];
  console.log(label, {
    n: values.length,
    p50: rank(0.5),
    p95: rank(0.95),
    max: values.at(-1),
  });
}

// 在隔离的 WebView2 中记录点击到确认框首次可布局的帧。两个方向都先取消再确认。
async function verifySwitchConfirmation(evaluate, waitFor, samples) {
  const click = (selector) =>
    evaluate(`(() => {
    const button = document.querySelector('${selector}');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  await waitFor("设置入口", () => click('button[aria-label="设置"]'), 60000);
  await waitFor("Agent 页签", () => click("#settings-tab-agents"));
  const dialog = '[role="dialog"][aria-label="切换 Agent 确认"]';
  for (const target of ["ACP", "SDK"]) {
    const row = `[aria-label="agent-CodeAgent · ${target}"] button[aria-pressed]`;
    const layout = [];
    const frames = [];
    for (let i = 0; i <= samples; i++) {
      await waitFor("可选择 " + target, () =>
        evaluate(
          `!!document.querySelector('${row}[aria-pressed="false"]:not(:disabled)')`,
        ),
      );
      const elapsed = await evaluate(`(async () => {
        // 先让设置页或取消后的列表实际显示，再从用户可以点击的这一帧计时。
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const button = document.querySelector('${row}');
        if (!button?.getBoundingClientRect().width || button.disabled) return null;
        const started = performance.now();
        button.click();
        await Promise.resolve();
        const box = document.querySelector('${dialog}');
        const ready = box?.getBoundingClientRect().width ? performance.now() - started : null;
        await new Promise(requestAnimationFrame);
        if (!document.querySelector('${dialog}')?.getBoundingClientRect().width) return null;
        return { ready, frame: performance.now() - started };
      })()`);
      assert.ok(elapsed, target + " 点击后的第一帧没有显示确认框");
      assert.notEqual(elapsed.ready, null, target + " 点击后未立即布局确认框");
      layout.push(elapsed.ready);
      frames.push(elapsed.frame);
      const label = i === samples ? "确认切换" : "取消";
      await evaluate(
        `[...document.querySelectorAll('${dialog} button')].find(b=>b.textContent.trim()==='${label}').click()`,
      );
      await waitFor("关闭确认框", () =>
        evaluate(`!document.querySelector('${dialog}')`),
      );
    }
    stats("点击到确认框布局 " + target + "（ms）", layout);
    stats("点击到确认框首帧 " + target + "（ms）", frames);
    await waitFor(
      "应用 " + target,
      () =>
        evaluate(
          `!!document.querySelector('${row}[aria-pressed="true"]') && !document.querySelector('[aria-label="Agent 切换进度"]')`,
        ),
      30000,
    );
  }
}

export async function verifySdkFlow({
  evaluate,
  invoke,
  waitFor,
  receiptPath,
}) {
  const n = Number(
    process.argv.find((a) => a.startsWith("--samples="))?.slice(10) ?? 1,
  );
  assert.ok(Number.isSafeInteger(n) && n > 0 && n <= 100);
  await evaluate(invoke("browser_set_agent_control", { enabled: false }));
  if (process.argv.includes("--switch-confirmation")) {
    return verifySwitchConfirmation(evaluate, waitFor, n);
  }
  const click = (selector) =>
    evaluate(`(() => {
    const el=document.querySelector('${selector}');
    el?.click(); return !!el;
  })()`);
  await waitFor(
    "工作台就绪",
    () => click('button[aria-label="新建会话"]'),
    60000,
  );
  await waitFor("隔离项目", () =>
    click('[aria-label="选择项目开始新会话"] button'),
  );
  const input = 'textarea[aria-label="消息输入框"]';
  const send = 'button[aria-label="发送"]:not(:disabled)';
  const model = 'button[aria-label="模型选择"]';
  await waitFor(
    "新会话模型",
    () =>
      evaluate(
        `document.querySelector('${model}')?.getAttribute("data-hint")?.includes("mock/test")`,
      ),
    15000,
  );
  async function selectApprovalMode(label) {
    await waitFor("审批模式", () => click('button[aria-label="审批默认模式"]'));
    await waitFor("启用" + label, () =>
      click(`[role="menuitemradio"][aria-label="${label}"]`),
    );
  }
  await selectApprovalMode("自动放行");
  const rows = async () =>
    (await readFile(receiptPath, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
  const count = (entries) =>
    entries.filter((row) => row.method === "POST" && row.path === "/session")
      .length;
  assert.equal(count(await rows()), 0, "查询模型不能创建会话");
  await evaluate(`(() => {
    const send=window.fetch;
    window.__sdkProbe={sent:[],acks:[]};
    window.fetch=function(url, options,...rest) {
      if(typeof url!=="string"||!url.endsWith("/codeagent_sdk_request")||
        typeof options?.body!=="string"||!options.body.includes('"session.promptAsync"'))
        return send.call(this,url,options,...rest);
      const {started,sent,acks}=window.__sdkProbe;
      sent.push(performance.now()-started);
      const pending=send.call(this,url,options,...rest);
      pending.then(()=>acks.push(performance.now()-started),()=>{});
      return pending;
    };
  })()`);
  async function submit(text, entry) {
    await waitFor("输入框就绪", () =>
      evaluate(`!!document.querySelector('${input}:not(:disabled)')`),
    );
    await evaluate(`(() => {
      const el=document.querySelector('${input}');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,${JSON.stringify(text)});
      el.dispatchEvent(new Event("input",{bubbles:true}));
    })()`);
    await waitFor("发送按钮", () =>
      evaluate(`!!document.querySelector('${send}')`),
    );
    await evaluate(`(() => {
      const el=document.querySelector('${input}');
      const btn=document.querySelector('${send}');
      window.__sdkProbe.started=performance.now();
      ${entry === "Enter" ? 'el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));' : "btn.click();"}
    })()`);
  }
  const ipc = { Enter: [], 按钮: [] },
    server = { Enter: [], 按钮: [] };
  for (let i = 0; i <= 2 * n; i++) {
    const entry = i % 2 ? "Enter" : "按钮";
    await submit("隔离回归 " + (i + 1), entry);
    await waitFor(
      "SDK 回复与思考完成",
      () =>
        evaluate(`(() => {
      const state=window.__aawSessionStore.getState();
      return !state.isAgentRunning && state.items.filter(item=>item.kind==="assistant").length>=${i + 1};
    })()`),
      20000,
    );
    await waitFor(
      "派发回执",
      () => evaluate(`window.__sdkProbe.acks.length>=${i + 1}`),
      2000,
    );
    const result = await evaluate(`(() => {
      const state=window.__aawSessionStore.getState();
      const matches=(kind,value)=>state.items.filter(item=>item.kind===kind&&item.text===value).length;
      return {text:matches("assistant","中文回复"),thought:matches("thought","模拟思考"),...window.__sdkProbe};
    })()`);
    assert.equal(result.text, i + 1, "正文重复或缺失");
    assert.equal(result.thought, i + 1, "思考重复或缺失");
    assert.equal(result.sent.length, i + 1, "每轮应只派发一次");
    const received = (await rows()).filter((row) =>
      row.path?.endsWith("/prompt_async"),
    );
    assert.equal(received.length, i + 1, "每轮只应有一次 HTTP 请求");
    // 同一 WebView 单调时钟。响应回到 JS 时服务已接收请求，只作为派发耗时的上界。
    const ms = result.acks[i];
    if (i) {
      ipc[entry].push(result.sent[i]);
      server[entry].push(ms);
    } else console.log("首次发送耗时（ms）", { ipc: result.sent[i], http: ms });
    if (i === 1)
      await waitFor("两轮正文各展示一次", () =>
        evaluate('document.body.innerText.split("中文回复").length===3'),
      );
  }
  // #766 手动审批独立于耗时采样。先让 SDK 对账两次，再允许。下一轮用 Esc 拒绝。
  await selectApprovalMode("每次询问");
  const dialog = '[role="dialog"][aria-label="权限审批"]';
  const isReply = (row) =>
    row.method === "POST" && row.path.startsWith("/permission/");
  for (const decision of ["once", "reject"]) {
    const offset = (await rows()).length;
    await submit("隔离 Bash 审批", "按钮");
    await waitFor("显示 Bash 完整命令", () =>
      evaluate(`(() => {
        const box = document.querySelector('${dialog}');
        return !!box?.getBoundingClientRect().width &&
          box.querySelector("pre")?.textContent === "powershell -Command Get-Location";
      })()`),
    );
    if (decision === "once") {
      const started = Date.now();
      await waitFor(
        "同一审批静置至两次清单核对",
        async () => {
          const phase = (await rows()).slice(offset);
          assert.ok(!phase.some(isReply), "用户决定前不应发送审批答复");
          const id = phase.find((row) => row.bashRequest)?.bashRequest;
          return (
            id && phase.filter((row) => row.pendingBash === id).length >= 2
          );
        },
        30000,
      );
      if (process.argv.includes("--hold-approval")) {
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, 60_000 - (Date.now() - started))),
        );
        const phase = (await rows()).slice(offset);
        assert.ok(!phase.some(isReply), "静置一分钟内不应发送任何审批答复");
        console.log("人工审批静置通过（毫秒）", Date.now() - started);
      }
    }
    assert.ok(
      await evaluate(`(async () => {
        await new Promise(requestAnimationFrame);
        const box = document.querySelector('${dialog}');
        if (!box?.getBoundingClientRect().width) return false;
        if (${decision === "reject"}) {
          return !box.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Escape", code: "Escape", bubbles: true, cancelable: true,
          }));
        }
        const allow = [...box.querySelectorAll("button:not(:disabled)")]
          .find(button => button.textContent.trim() === "允许");
        allow?.click();
        return !!allow;
      })()`),
      "审批提前消失或无法操作",
    );
    const result = decision === "once" ? "已确认" : "已拒绝";
    await waitFor("Bash 审批" + result, () =>
      evaluate(`(() => {
        const state = window.__aawSessionStore.getState();
        return !document.querySelector('${dialog}') && !state.isAgentRunning &&
          state.items.some(item => item.kind === "assistant" && item.text === "${result}");
      })()`),
    );
  }
  const events = await rows();
  const approvals = events.filter((row) => row.bashRequest);
  assert.equal(approvals.length, 3, "Bash 审批请求数不符");
  assert.deepEqual(
    events.filter(isReply).map((row) => [row.path, row.approvalReply]),
    approvals.map((row, i) => [
      `/permission/${row.bashRequest}/reply`,
      i === 2 ? "reject" : "once",
    ]),
    "Bash 自动放行、手动允许和 Esc 拒绝均应只答复原请求一次",
  );
  assert.ok(
    !events.some((row) => row.path?.endsWith("/abort")),
    "Esc 拒绝审批不应取消整轮",
  );
  console.log("通过 Bash 自动放行、两次清单核对后手动允许及 Esc 拒绝");
  assert.equal(count(events), 1);
  if (process.argv.includes("--multi-root")) {
    assert.equal(
      events.filter((row) => row.boundRoots === 1).length,
      1,
      "未传入 A+B 工作区",
    );
    assert.ok(
      !events.some((row) => row.workspaceRoute),
      "实体 ID 不应作为路由名称",
    );
    assert.ok(
      events.some((row) => row.silentReply),
      "没有执行事件静默样本",
    );
    console.log(
      "多目录真实路径和工作区 ID 分离，事件静默的第二轮从历史恢复一次",
    );
  }
  assert.equal(events.filter((row) => row.ready).length, 1);
  assert.ok(events.some((row) => row.path === "/config/providers"));
  assert.ok(
    events.some((row) => row.path?.endsWith("/context")),
    "没有读取上下文",
  );
  assert.equal(
    events.filter((row) => row.permissionOnce).length,
    1,
    "审批应只放行本次",
  );
  assert.ok(
    events.some((row) => row.gatewayHint && row.connected === 1),
    "共享工具入口未就绪",
  );
  assert.ok(
    events.some((row) => row.tools && row.visual),
    "任务看板清单或可视化 MCP 调用未通过",
  );
  assert.ok(!events.some((row) => row.path === "/provider"));
  for (const entry of ["按钮", "Enter"]) {
    stats(entry + " 至 SDK IPC（ms）", ipc[entry]);
    stats(entry + " 至 HTTP 回执返回（ms）", server[entry]);
  }
  console.log(
    "通过，原生窗口完成",
    2 * n + 1,
    "轮采样，单次派发，回复与思考各一份。另完成两轮手动审批。",
  );
}
