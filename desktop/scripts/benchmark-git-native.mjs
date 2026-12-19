import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const [executable, output, baseline] = process.argv.slice(2);
assert.ok(
  executable && output,
  "需要隔离原生测试程序和输出目录，可选对照版本 desktop 目录",
);
const statusOnly = process.env.AAW_GIT_STATUS_ONLY === "1";
const origin = "http://127.0.0.1:4198";
const directory = path.resolve(output);
await mkdir(directory, { recursive: true });
const profile = await mkdtemp(path.join(directory, ".profile-"));
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));

const { createServer: serve } = await import("vite");
const { readFile } = await import("node:fs/promises");
const server = await serve({
  plugins: baseline
    ? [
        {
          name: "baseline-git",
          enforce: "pre",
          async load(id) {
            const rel = path
              .relative(process.cwd(), id.split("?")[0])
              .replaceAll("\\", "/");
            if (rel.startsWith("src/plugins/git/") && /\.tsx?$/.test(rel))
              return readFile(path.resolve(baseline, rel), "utf8");
          },
        },
      ]
    : [],
  server: { host: "127.0.0.1", port: 4198, strictPort: true },
});
await server.listen();
const desktop = spawn(path.resolve(executable), [], {
  windowsHide: true,
  stdio: "ignore",
  env: {
    ...process.env,
    GIT_TRACE2_EVENT: path.join(profile, "trace.json"),
    AAW_CORDIS_SMOKE_IDENTIFIER: "com.aaw.cordis-smoke.gitp6",
    AAW_DEV_INSTANCE_DIR: path.join(profile, "instance"),
    WEBVIEW2_USER_DATA_FOLDER: path.join(profile, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
  },
});
spawn(
  "python",
  [
    "-u",
    "-c",
    `
import psutil,time,sys
p=psutil.Process(int(sys.argv[1]))
peak=0
while p.is_running():
 try:
  rss=sum(x.memory_info().private for x in [p]+p.children(recursive=True))
  if rss>peak:
   peak=rss
   print("PEAK",peak)
 except psutil.Error: pass
 time.sleep(.1)
`,
    String(desktop.pid),
  ],
  { windowsHide: true, stdio: "inherit" },
);
const ps = promisify(execFile);

async function sampleTree() {
  const { stdout } = await ps(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `
    $tree = [System.Collections.Generic.HashSet[int]]::new()
    [void] $tree.Add(${desktop.pid})
    $processes = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId
    do {
      $previous = $tree.Count
      foreach ($process in $processes) {
        if ($tree.Contains($process.ParentProcessId)) { [void] $tree.Add($process.ProcessId) }
      }
    } while ($tree.Count -ne $previous)
    $live = Get-Process -Id @($tree) -ErrorAction SilentlyContinue
    @{cpuMs=($live | ForEach-Object TotalProcessorTime | ForEach-Object TotalMilliseconds | Measure-Object -Sum).Sum;
      privateBytes=($live | Measure-Object PrivateMemorySize64 -Sum).Sum;
      processCount=@($live).Count} | ConvertTo-Json -Compress
  `,
    ],
    { windowsHide: true, timeout: 10000 },
  );
  return JSON.parse(stdout);
}

let browser;
try {
  await expect
    .poll(
      async () =>
        (await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => null))
          ?.ok,
      { timeout: 30000 },
    )
    .toBe(true);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = () => browser.contexts().flatMap((context) => context.pages());
  await expect
    .poll(() => pages().length, { timeout: 10000 })
    .toBeGreaterThan(0);
  const page =
    pages().find((entry) => entry.url().startsWith(origin)) ?? pages()[0];
  assert.ok(page, "找不到原生 WebView2 测试页");
  await expect
    .poll(() => /^https?:\/\//.test(page.url()), { timeout: 15000 })
    .toBe(true);
  await page.setViewportSize({ width: 1560, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });

  assert.equal(new URL(page.url()).origin, origin);
  await page.waitForFunction(() => !!globalThis.__TAURI_INTERNALS__?.invoke);
  const root = path.join(profile, "repo");
  const tree = path.join(profile, "linked");
  const extra = path.join(profile, "extra");
  const git = (...args) => ps("git", args, { windowsHide: true });
  await git("init", root);
  await writeFile(path.join(root, "test.txt"), "a");
  await git("-C", root, "add", ".");
  await git(
    "-C",
    root,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.org",
    "commit",
    "-m",
    "test",
  );
  await git("-C", root, "worktree", "add", "-b", "other", tree);
  await git("clone", root, extra);
  await page.waitForLoadState("domcontentloaded");
  if (!statusOnly) {
    const { stdout: log } = await git(
      "-C",
      root,
      "log",
      "--topo-order",
      "-201",
      "--decorate=short",
      "--format=%H%x00%P%x00%s%x00%an%x00%ct%x00%D",
      "--all",
      "--",
    );
    const [local, remote] = await page.evaluate(
      async ({ project, log }) => {
        const invoke = globalThis.__TAURI_INTERNALS__.invoke;
        return Promise.all([
          invoke("panel_git_history", { project, query: {} }),
          invoke("panel_ssh_git_graph", { log, query: {} }),
        ]);
      },
      { project: root, log },
    );
    assert.equal(local.rows[0].subject, "test");
    assert.deepEqual(remote, local);
    console.log("PASS native SSH graph matches local history");
  }
  if (process.env.AAW_GIT_CHECK_DELETE === "1") {
    await git("-C", root, "branch", "to-review");
    const check = () =>
      page.evaluate(
        (project) =>
          globalThis.__TAURI_INTERNALS__.invoke("panel_git_action", {
            project,
            action: { kind: "delete", branch: "to-review" },
          }),
        root,
      );
    const preview = await check();
    assert.ok(
      preview.token && preview.text.includes("to-review"),
      "删除必须先返回影响预览",
    );
    await git("-C", root, "rev-parse", "--verify", "refs/heads/to-review");
    await page.evaluate(
      ({ project, token }) =>
        globalThis.__TAURI_INTERNALS__.invoke("panel_git_action", {
          project,
          action: { kind: "delete", branch: "to-review", token },
        }),
      { project: root, token: preview.token },
    );
    assert.equal(
      (await git("-C", root, "branch", "--list", "to-review")).stdout,
      "",
    );
    console.log("PASS native delete preview and confirmation");
  }
  await delay(25000);
  const before = await sampleTree();
  const t = Date.now();
  await delay(5000);
  const after = await sampleTree();
  console.log({ before, after, elapsed: Date.now() - t });
  const count = async () =>
    (await readFile(path.join(profile, "trace.json"), "utf8").catch(() => ""))
      .split("\n")
      .filter((l) => l.includes('"event":"start"')).length;
  console.log("initial calls", await count());
  const assertCleanStatus = (text) => {
    const commands = text
      .split("\n")
      .filter((l) => l.includes('"event":"start"'))
      .map((l) => JSON.parse(l).argv);
    assert.ok(commands.some((argv) => argv.includes("status")));
    assert.equal(
      commands.filter((argv) => argv.includes("--numstat")).length,
      0,
      "干净仓库不需要计算变更行数",
    );
  };
  for (const paths of [[root], [root, tree], [root, extra], [root]]) {
    const initial = await count();
    const stats = await page.evaluate(
      async ({ paths, statusOnly }) => {
        const results = [];
        for (const op of statusOnly
          ? ["panel_git_status"]
          : ["panel_git_status", "panel_git_history"])
          for (let i = 0; i < 2; i++) {
            const start = performance.now();
            const replies = await Promise.all(
              paths.map((project) =>
                globalThis.__TAURI_INTERNALS__.invoke(op, {
                  project,
                  query: {},
                }),
              ),
            );
            results.push([
              op,
              i,
              performance.now() - start,
              replies.map((r) => (r.rows ?? r.changes).length),
            ]);
          }
        return results;
      },
      { paths, statusOnly },
    );
    console.log(
      paths.map((p) => path.basename(p)),
      JSON.stringify(stats),
      "calls",
      (await count()) - initial,
    );
    if (!statusOnly && paths.length === 1 && initial === 0)
      assertCleanStatus(
        await readFile(path.join(profile, "trace.json"), "utf8"),
      );
    if (paths.length === 2 && paths[1] === extra) {
      for (let i = 0; i < 2000; i++)
        await writeFile(path.join(root, "new" + i + ".txt"), "x");
    }
  }
  assert.ok((await count()) > 0, "Git Trace2 未产生进程记录");
  console.log("active", await sampleTree());
  if (!statusOnly) {
    const payload = "汉字".repeat(370000) + "last\n";
    await writeFile(path.join(extra, "test.txt"), payload);
    const parts = await page.evaluate(async (project) => {
      const invoke = globalThis.__TAURI_INTERNALS__.invoke;
      const { changes } = await invoke("panel_git_status", { project });
      const [change] = changes;
      const a = await invoke("panel_git_diff", { project, change });
      if (!a.next) throw new Error("缺少下一块");
      const b = await invoke("panel_git_diff", {
        project,
        change: { ...change, cursor: a.next },
      });
      return [
        a.next[0],
        !!b.next,
        (a.patch + b.patch).endsWith("+" + "汉字".repeat(370000) + "last\n"),
      ];
    }, extra);
    assert.ok(parts[0] <= 2097152 && !parts[1] && parts[2]);
    console.log("native diff chunks", parts);
    await page.goto(
      origin + "/tests/visual/uiScaleFixture.html?git-navigation&large-diff",
    );
    const right = page.getByLabel("修改后", { exact: true });
    await right.waitFor({ timeout: 20000 });
    console.log(
      "rendered",
      await right.locator("code").count(),
      await sampleTree(),
    );
    console.log(
      "heap",
      await page.evaluate(() => performance.memory.usedJSHeapSize),
    );
  }
} finally {
  try {
    await browser?.close();
  } finally {
    desktop.kill();
    await server.close();
  }
}
