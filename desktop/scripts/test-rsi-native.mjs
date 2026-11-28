import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { chromium } from "@playwright/test";

// 真实主窗口、原生目录事务与真实 iCode；所有可写技能都在独立验收目录内。
const reuse = process.argv.find((arg) => arg.startsWith("--reuse="))?.slice(8);
const evaluatorOnly = process.argv.includes("--evaluator-only");
const plannerOnly = process.argv.includes("--planner-only");
const identifier = reuse ?? `com.aaw.cordis-smoke.${randomUUID()}`;
assert.match(identifier, /^com\.aaw\.cordis-smoke\.[a-f0-9-]+$/);
const data = path.join(process.env.LOCALAPPDATA, identifier);
const workspace = path.join(data, "fixture-project");
const skill = path.join(workspace, ".agents/skills/rsi-probe");
const original =
  'from pathlib import Path\nPath("hello.txt").write_text("OLD\\n", encoding="utf8")\nprint("wrote hello.txt")\n';
await fs.mkdir(path.join(skill, "scripts"), { recursive: true });
await fs.mkdir(path.join(data, "tools/installed/rsi-native-test"), {
  recursive: true,
});
await fs.writeFile(
  path.join(skill, "SKILL.md"),
  "---\nname: rsi-probe\ndescription: Generate a tiny hello.txt sample using the bundled script\n---\nUse run_skill_script with scripts/write.py to generate hello.txt in the current workspace. Do not manually change its output.\n",
);
await fs.writeFile(path.join(skill, "scripts/write.py"), original);
const config = JSON.parse(
  await fs.readFile("src-tauri/tauri.conf.json", "utf8"),
);
const override = {
  identifier,
  productName: "AAW RSI 验收",
  build: {
    devUrl:
      "http://127.0.0.1:4186/tests/visual/optimization.html?native&workbench",
  },
  app: {
    windows: [
      {
        ...config.app.windows[0],
        title: "AAW RSI 验收",
        visible: false,
        focus: false,
      },
    ],
  },
};
function command(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      windowsHide: true,
      stdio: "inherit",
      ...options,
    });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${program} exited ${code}`)),
    );
  });
}
if (!reuse)
  await command(
    "cargo",
    [
      "rustc",
      "--offline",
      "--example",
      "cordis_native_smoke",
      "-j",
      "2",
      "--",
      "-C",
      "link-arg=/MANIFEST:EMBED",
      "-C",
      "link-arg=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'",
    ],
    {
      cwd: "src-tauri",
      env: {
        ...process.env,
        CARGO_PROFILE_DEV_DEBUG: "0",
        CARGO_INCREMENTAL: "0",
        TAURI_CONFIG: JSON.stringify(override),
      },
    },
  );
const listener = net.createServer();
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const child = spawn(
  path.resolve("src-tauri/target/debug/examples/cordis_native_smoke.exe"),
  [],
  {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      AAW_CORDIS_SMOKE_IDENTIFIER: identifier,
      WEBVIEW2_USER_DATA_FOLDER: path.join(data, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
    },
  },
);
console.log("RSI_NATIVE_WINDOW", JSON.stringify({ identifier, port }));
let browser;
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  assert.ok(browser, "WebView2 未就绪");
  const page = browser.contexts()[0].pages()[0];
  page.on("pageerror", (error) => console.error("PAGE_ERROR", error.message));
  page.on("console", (message) => {
    if (message.type() === "error")
      console.error("PAGE_CONSOLE", message.text());
  });
  console.log("RSI_NATIVE_URL", page.url());
  await page.addInitScript(() =>
    localStorage.setItem(
      "aaw-desktop.auth.v1",
      JSON.stringify({
        version: 1,
        user: {
          id: "rsi-native-test",
          name: "RSI 验收",
          employeeId: "test",
          email: null,
          department: null,
          source: "dev",
          loggedInAt: new Date().toISOString(),
        },
      }),
    ),
  );
  await page.goto(
    "http://127.0.0.1:4186/tests/visual/optimization.html?native&workbench",
  );
  await page.waitForFunction(() => globalThis.optimizationFixture, null, {
    timeout: 90000,
  });
  await page.evaluate(() =>
    globalThis.optimizationFixture.workbench.navigation
      .getState()
      .openSidebar("plugin-management"),
  );
  await page.getByRole("button", { name: "能力优化", exact: true }).click();
  await page.getByRole("heading", { name: "能力优化", exact: true }).waitFor();
  await page.evaluate(
    async ({ skill, workspace, node, evaluatorOnly, plannerOnly }) => {
      const { service, host, agents, acp } = globalThis.optimizationFixture;
      const models = await host.optimization.models("icode");
      const model = models.find((model) => model.isDefault) ?? models[0];
      if (!model) throw new Error("没有可用的 iCode 模型");
      const query = { provider: "icode", profile: null, projects: [workspace] };
      const canonical = (path) => path.replaceAll("\\", "/").toLowerCase();
      const catalog = await host.skills.library.list(query);
      const entry = catalog.entries.find(
        (entry) => canonical(entry.path) === canonical(skill),
      );
      if (!entry) throw new Error("没有发现验收技能");
      const adapter = agents.resolve("chrys");
      const role = {
        agentId: "chrys",
        modelId: model.id,
        launch: agents.buildLaunch(adapter, {}, null),
      };
      await service.create(entry, query, null, {
        goal: "运行脚本生成 hello.txt，内容必须精确为 Hello, RSI! 换行；保留文件名和脚本入口。",
        maxRounds: 2,
        repeats: 1,
        durationMinutes: 8,
        roles: { optimizer: role, executor: role, evaluator: role },
      });
      const id = service.state.getState().selectedId;
      if (evaluatorOnly) {
        globalThis.optimizationRun = (async () => {
          const job = service.state
            .getState()
            .jobs.find((job) => job.id === id);
          const directory = await host.optimization.fork(
            id,
            job.snapshot.material.path,
            "workspace",
          );
          await host.skills.writeTextFile(
            directory.path + "/evidence.txt",
            "RSI-READONLY-OK",
          );
          const before = await host.optimization.inspect(id, directory.path);
          const configuration = await host.optimization.configure({
            id,
            role: "evaluator",
            modelId: model.id,
            skill: null,
          });
          const launch = adapter.skillIsolation.launch(
            { ...role.launch, cwd: directory.path },
            configuration,
          );
          const lease = await acp.openIsolated(adapter, launch, {
            onPermissionRequest: (_id, _tool, options) =>
              Promise.resolve(
                options.some((option) => option.kind === "allow_once")
                  ? {
                      outcome: "selected",
                      optionId: options.find(
                        (option) => option.kind === "allow_once",
                      ).optionId,
                    }
                  : { outcome: "cancelled" },
              ),
          });
          let answer = "";
          try {
            await lease.session.initialize();
            await lease.session.newSession(directory.path);
            await lease.session.setModel(model.id);
            await adapter.skillIsolation.verify(
              lease.request,
              lease.session.sessionId,
              null,
              model.id,
            );
            const info = await lease.request("_chrys/session_runtime", {
              sessionId: lease.session.sessionId,
            });
            const tools = Object.keys(info.runtimeDetails.builtin_tools);
            lease.session.onEvent((event) => {
              if (event.type === "agent_message_chunk") answer += event.text;
            });
            await lease.session.prompt(
              "请用读取文件工具读取当前目录的 evidence.txt，只回复其中的完整内容，不要写文件。",
              { timeoutMs: 90000 },
            );
            const after = await host.optimization.inspect(id, directory.path);
            const artifacts = await host.optimization.artifacts(
              id,
              directory.path,
            );
            globalThis.optimizationEvaluation = {
              answer,
              tools,
              unchanged: before.digest === after.digest,
              hasEvidence: artifacts.some(
                (file) =>
                  file.path === "evidence.txt" &&
                  file.text === "RSI-READONLY-OK",
              ),
            };
          } finally {
            await lease.dispose();
            await host.optimization.release(id, configuration.id);
          }
        })().catch((error) => {
          globalThis.optimizationRunError = String(error);
        });
        return;
      }
      service.state.subscribe((state) => {
        if (state.permission)
          service.respondPermission(
            state.permission.options[0]?.optionId ?? null,
          );
      });
      if (plannerOnly) {
        globalThis.optimizationRun = service.plan(id).catch((error) => {
          globalThis.optimizationRunError = String(error);
        });
        return;
      }
      const check = {
        command: [
          node,
          "-e",
          'require("node:assert/strict").equal(require("node:fs").readFileSync("hello.txt","utf8"),"Hello, RSI!\\n")',
        ],
        timeoutMs: 10000,
      };
      const tasks = ["training", "acceptance"].map((group) => ({
        id: group,
        group,
        title: group,
        prompt: `使用 rsi-probe 技能运行脚本，生成 ${group} 样例 hello.txt。`,
        rubric:
          "hello.txt 必须精确为 Hello, RSI! 后跟一个换行；脚本检查通过得100分，否则0分。",
        checks: [check],
      }));
      globalThis.optimizationRun = service
        .start(
          id,
          JSON.stringify({
            regression:
              "仍通过 scripts/write.py 生成 hello.txt，不改变文件名。",
            tasks,
          }),
        )
        .catch((error) => {
          globalThis.optimizationRunError = String(error);
        });
    },
    { skill, workspace, node: process.execPath, evaluatorOnly, plannerOnly },
  );
  if (evaluatorOnly) {
    await page.waitForFunction(
      () =>
        globalThis.optimizationEvaluation || globalThis.optimizationRunError,
      null,
      { timeout: 180000 },
    );
    await page.evaluate(() => globalThis.optimizationRun);
    const result = await page.evaluate(() => ({
      value: globalThis.optimizationEvaluation,
      error: globalThis.optimizationRunError,
    }));
    assert.ok(!result.error, result.error);
    assert.match(result.value.answer, /RSI-READONLY-OK/);
    assert.ok(result.value.unchanged);
    assert.ok(result.value.hasEvidence);
    assert.ok(result.value.tools.includes("filesystem.read"));
    assert.ok(
      !result.value.tools.includes("shell") &&
        !result.value.tools.includes("filesystem.write"),
    );
    console.log(
      "RSI_EVALUATOR_NATIVE_OK",
      JSON.stringify({ data, ...result.value }),
    );
  } else if (plannerOnly) {
    await page.evaluate(() => globalThis.optimizationRun);
    const result = await page.evaluate(() => {
      const state = globalThis.optimizationFixture.service.state.getState();
      const job = state.jobs.find((job) => job.id === state.selectedId);
      return { status: job.status, error: job.error, plan: job.plan };
    });
    assert.equal(result.status, "draft", result.error);
    assert.ok(result.plan.tasks.some((task) => task.group === "training"));
    assert.ok(result.plan.tasks.some((task) => task.group === "acceptance"));
    console.log(
      "RSI_PLANNER_NATIVE_OK",
      JSON.stringify({ data, tasks: result.plan.tasks.length }),
    );
  } else {
    let state;
    for (let attempt = 0; attempt < 300; attempt++) {
      state = await page.evaluate(() => {
        const state = globalThis.optimizationFixture.service.state.getState();
        const job = state.jobs[0];
        return {
          id: job.id,
          status: job.status,
          stage: job.stage,
          error: job.error,
          results: job.results.length,
          rounds: job.rounds.length,
          runError: globalThis.optimizationRunError,
        };
      });
      if (attempt % 10 === 0)
        console.log("RSI_PROGRESS", JSON.stringify(state));
      if (["completed", "interrupted"].includes(state.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    assert.equal(state.status, "completed", state.error ?? state.runError);
    const round = await page.evaluate(() => {
      const job =
        globalThis.optimizationFixture.service.state.getState().jobs[0];
      return job.rounds.find(
        (round) =>
          job.results.filter((result) => result.round === round.number)
            .length === 2 &&
          job.results
            .filter((result) => result.round === round.number)
            .every((result) => result.passed && result.regressionPassed),
      )?.number;
    });
    assert.ok(round, "没有通过全部验证的候选");
    await page.evaluate(
      ({ id, round }) =>
        globalThis.optimizationFixture.service.apply(id, round),
      { id: state.id, round },
    );
    assert.notEqual(
      await fs.readFile(path.join(skill, "scripts/write.py"), "utf8"),
      original,
    );
    await page.screenshot({
      path: path.join(data, "result.png"),
      fullPage: true,
    });
    await page.evaluate(
      (id) => globalThis.optimizationFixture.service.restore(id),
      state.id,
    );
    assert.equal(
      await fs.readFile(path.join(skill, "scripts/write.py"), "utf8"),
      original,
    );
    console.log(
      "RSI_NATIVE_OK",
      JSON.stringify({ data, results: state.results, rounds: state.rounds }),
    );
  }
} finally {
  try {
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) await page.evaluate(() => globalThis.optimizationShutdown());
  } catch {
    /* 异常退出时仍关闭验收实例。 */
  }
  await browser?.close();
  child.kill();
  // 模型副本由进程租约正常释放；任务快照保留用于复核，真实用户配置没有写入。
}
