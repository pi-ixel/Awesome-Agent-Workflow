import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { checkPerformance, verifyDesktopSample } = createRequire(import.meta.url)(
  "../../prototypes/presentation/verify-history-perf.cjs",
) as {
  checkPerformance: (metrics: Record<string, number | number[]>) => void;
  verifyDesktopSample: (run: () => Promise<void>) => Promise<void>;
};

it("拖动直接改变编辑器视口，跨进程合成帧必须通过位置门禁", () => {
  const root = "prototypes/presentation/";
  const runner = readFileSync(root + "verify-history-perf.cjs", "utf8");
  const panel = readFileSync("src/plugins/office/ui/PresentationEditor.tsx", "utf8");
  const editor = readFileSync(root + "src/editor.html", "utf8");
  const harness = readFileSync(root + "verify-divider-stability.cjs", "utf8");
  const drag = readFileSync(root + "verify-divider.cjs", "utf8");
  expect(panel).not.toMatch(/pinnedWidth|\.style\.width\s*=/);
  expect(editor).not.toMatch(/--pane-width|root\.style\.width\s*=\s*data\.width/);
  expect(editor).toContain("setLivePaneResize(data.active)");
  expect(drag).toContain("iframe.style.width");
  expect(drag).not.toContain("clipPath");
  expect(runner).toContain('"--divider-stability"');
  expect(readFileSync(root + "verify-native-presentation.cjs", "utf8")).toContain(
    'require("./verify-divider-stability.cjs").checkRail(main, iframe)',
  );
  for (const step of [
    "调整右栏宽度", "Emulation.setCPUThrottlingRate", "Page.screencastFrame",
    "page.mouse.down()", "page.mouse.up()", "checkPositions(positions, left, right);",
  ]) expect(harness).toContain(step);

  const { checkPositions } = createRequire(import.meta.url)(
    "../../prototypes/presentation/verify-divider-stability.cjs",
  ) as { checkPositions: (samples: number[], left: number, right: number) => void };
  const ok = [704, 703, 704, 702, 704, 701, 704, 704];
  expect(() => checkPositions(ok, 701, 704)).not.toThrow();
  for (const samples of [[], [704], Array<number>(12).fill(704)]) {
    expect(() => checkPositions(samples, 701, 704)).toThrow();
  }
  for (const bad of [-1, NaN, 699, 706, 1094]) {
    expect(() => checkPositions([...ok, bad, ...ok], 701, 704)).toThrow();
  }
});

it("分隔栏门禁覆盖短稿、长稿和浏览全稿后，两侧必须持续重排", () => {
  const root = "prototypes/presentation/";
  const runner = readFileSync(root + "verify-history-perf.cjs", "utf8");
  const harness = readFileSync(root + "verify-desktop-editor.cjs", "utf8");
  const divider = readFileSync(root + "verify-divider.cjs", "utf8");
  const thumbnails = readFileSync(root + "src/thumbnails.js", "utf8");
  const editor = readFileSync(root + "src/editor.html", "utf8");
  expect(runner).toMatch(/for \(const pages of \[3, 30, 100\]\)[^]*?"--divider-perf"/);
  expect(runner).toContain('"--thumbnails"');
  expect(harness).toContain('require("./verify-divider.cjs").verifyDivider');
  expect(harness).toContain("重新进入视口的未修改页应直接复用离屏位图");
  expect(editor).not.toMatch(/:root\s*\{[^}]*container:\s*editor-pane/);
  for (const width of [400, 630, 900]) expect(editor).toContain(`@media (max-width: ${width}px)`);
  expect(divider).toContain("aaw:presentation:pane-resize");
  expect(divider).toContain("scrollIntoView");
  expect(divider).toContain("checkDivider(result)");
  expect(editor).toContain("thumbnails.reset()");
  expect(thumbnails).toContain("new IntersectionObserver");
  expect(thumbnails).toMatch(/cache.size\s*>\s*32/);
  // 缓存只持有已离屏的快照。重新进屏时应转交给页面，避免和新快照争用容量。
  expect(thumbnails).toMatch(/const tile = detach\(target\)[^]*?cache.set\(target, tile\)/);
  expect(thumbnails).toMatch(/cache.delete\(button\);\s*button.prepend\(saved\)/);
  expect(thumbnails).toContain("preview.parentNode !== button");
  const { checkDivider } = createRequire(import.meta.url)(
    "../../prototypes/presentation/verify-divider.cjs",
  ) as { checkDivider: (result: Record<string, number>) => void };
  const ok = { frames: 72, widths: 13, chatHeights: 13, live: 1, bitmaps: 4, p95: 33.4, max: 50 };
  expect(() => checkDivider(ok)).not.toThrow();
  for (const regression of [
    { frames: 71 }, { widths: 1 }, { chatHeights: 1 }, { live: 30 },
    { bitmaps: 0 }, { bitmaps: 100 }, { p95: NaN }, { p95: 51, max: 60 }, { max: 201 },
  ]) {
    expect(() => checkDivider({ ...ok, ...regression })).toThrow();
  }
});

it("Windows 的 Slides 必过任务实际运行带历史的性能检查", () => {
  const workflow = readFileSync("../.github/workflows/desktop.yml", "utf8");
  const rust =
    workflow
      .replaceAll("\r", "")
      .split("\n  rust:\n")[1]
      ?.split(/\n {2}[a-z_]+:\n/)[0] ?? "";
  expect(rust).toMatch(/suite: \[[^\]]*presentation/);
  expect(rust).toMatch(
    /if: matrix.suite == 'presentation'\s+uses: .\/desktop\/scripts\/ci-node/,
  );
  expect(rust).toMatch(
    /if: matrix.suite == 'presentation'\s+timeout-minutes: \d+\s+run: npm run test:presentation-perf\s*$/m,
  );
  expect(rust).not.toContain("continue-on-error: true");
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  expect(pkg.scripts["test:presentation-perf"]).toBe(
    "node prototypes/presentation/verify-history-perf.cjs",
  );
  const root = "prototypes/presentation/";
  const runner = readFileSync(root + "verify-history-perf.cjs", "utf8");
  expect(runner).toContain("tests::build_history_perf_fixtures");
  expect(runner).not.toContain('execFileSync(env.AAW_SLIDES_EXE, ["--help"]');
  expect(readFileSync("scripts/build-presentation.mjs", "utf8")).not.toContain(
    "spawnSync(executable",
  );
  expect(rust).not.toMatch(/Get-FileHash[^\n]*Fonts/);
  expect(runner).toMatch(/83: \{ pages: 3, minBytes: 2_300_000/);
  expect(runner).toMatch(/286: \{ pages: 1, minBytes: 7_500_000/);
  expect(runner).toContain("state.history.length !== count");
  expect(runner).toContain("getComputedStyle(el)[prop]");
  expect(runner).toContain("checkPerformance(metrics);");
  expect(runner).toContain("throw new AggregateError(failures");
  const panel = readFileSync("src/plugins/office/ui/PresentationEditor.tsx", "utf8");
  expect(panel).toContain("useState(isActive)");
  expect(panel).toMatch(/useLayoutEffect\(\(\) => \{\s*if \(!hasOpened\) return;[^]*?host\.open\(path\)/);
  expect(runner).toContain("item?.checkVisibility(");
  expect(runner).toContain("item.click()");
  expect(runner).toContain("#homeColor:enabled");
  expect(runner).toContain("#homeHighlight:enabled");
  expect(runner).toContain("CSS.highlights.get(name)");
  expect(runner).toContain("CSS.highlights.has(name)");
  expect(runner).toContain("saved.history.length");
  expect(runner).toContain("当前页缩略图丢失或重复");
  expect(runner).toContain("回归测试拒绝改色");
  expect(runner).toContain("window.fetch = originalFetch");
  expect(runner).toContain(
    'await require("./verify-zoom.cjs").verifyZoom(frame)',
  );
  for (const host of ["desktop-editor", "native-presentation"]) {
    const harness = readFileSync(root + "verify-" + host + ".cjs", "utf8");
    expect(harness).toContain(
      host === "desktop-editor"
        ? "performance.now() - serviceStartedAt"
        : "serviceMs: cold.mountedMs",
    );
    expect(harness).toContain("addInitScript(historyPerf.observeOpening)");
    expect(harness).toContain("historyPerf.openingTimes(frame)");
    if (host === "native-presentation") {
      expect(harness).toContain("timestamp - clickedAt");
    } else {
      expect(harness).toContain('prepared.locator("#open").click()');
      expect(harness).toContain("window.clickedAt");
      expect(harness).toContain("firstPaintAt - startedAt");
      expect(harness).toContain("editorReadyAt - startedAt");
    }
    expect(harness).toContain("prepareHistory(");
    expect(harness).toContain("verifyHistory(");
  }
});

it("点击到首屏可编辑上限为 1000 ms，色板和改色任一超限或缺测均阻断", () => {
  const normal = {
    serviceMs: 20,
    firstPaintMs: 1_000,
    editorReadyMs: 1_000,
    homeHighlight: Array<number>(7).fill(65),
    homeColor: Array<number>(7).fill(70),
    menu: Array<number>(14).fill(33),
  };
  expect(() => checkPerformance(normal)).not.toThrow();
  for (const regression of [
    { serviceMs: 1_001 },
    { serviceMs: NaN },
    { firstPaintMs: 1_001, editorReadyMs: 1_010 },
    { editorReadyMs: 1_000.1 },
    { firstPaintMs: 10 },
    { editorReadyMs: NaN },
    { homeColor: [401, ...normal.homeColor.slice(1)] },
    { menu: Array<number>(14).fill(86) },
    { homeColor: Array<number>(7).fill(136) },
    { homeHighlight: Array<number>(7).fill(136) },
    { homeHighlight: [401, ...normal.homeHighlight.slice(1)] },
    { homeColor: [] },
    { firstPaintMs: NaN },
  ]) {
    expect(() => checkPerformance({ ...normal, ...regression })).toThrow();
  }
});

it("只复验 286 条历史中一次孤立的选色抖动，复验仍执行全部门禁", async () => {
  const normal = {
    count: 286,
    serviceMs: 20,
    firstPaintMs: 100,
    editorReadyMs: 110,
    homeHighlight: Array<number>(7).fill(65),
    homeColor: Array<number>(7).fill(70),
    menu: Array<number>(14).fill(33),
  };
  const spike = { ...normal, homeHighlight: [483.9, ...normal.homeHighlight.slice(1)] };
  const run = (first: typeof normal | Error, second: typeof normal | Error = normal) => {
    let calls = 0;
    const result = verifyDesktopSample(() => {
      const sample = ++calls === 1 ? first : second;
      if (sample instanceof Error) throw sample;
      checkPerformance(sample);
      return Promise.resolve();
    });
    return { result, calls: () => calls };
  };
  const eligible: [typeof normal, number][] = [
    [normal, 1],
    [{ ...normal, homeColor: [400, ...normal.homeColor.slice(1)] }, 1],
    [spike, 2],
    [{ ...normal, homeColor: [650, ...normal.homeColor.slice(1)] }, 2],
  ];
  for (const [first, expected] of eligible) {
    const attempt = run(first);
    await expect(attempt.result).resolves.toBeUndefined();
    expect(attempt.calls()).toBe(expected);
  }
  for (const first of [
    new Error("文稿未恢复预期的历史记录或页数"),
    new Error("homeHighlight 单次实测 483.9 ms，上限 400 ms"),
    { ...spike, count: 83 },
    { ...spike, homeHighlight: [650.1, ...normal.homeHighlight.slice(1)] },
    { ...spike, homeHighlight: [401, 402, ...normal.homeHighlight.slice(2)] },
    { ...spike, homeColor: [401, ...normal.homeColor.slice(1)] },
    { ...spike, homeColor: [NaN, ...normal.homeColor.slice(1)] },
    { ...spike, homeColor: [] },
    { ...spike, homeColor: Array<number>(7).fill(136) },
    { ...normal, menu: [401, ...normal.menu.slice(1)] },
    { ...spike, menu: Array<number>(14).fill(86) },
    { ...spike, editorReadyMs: 1001 },
  ]) {
    const attempt = run(first);
    await expect(attempt.result).rejects.toThrow();
    expect(attempt.calls()).toBe(1);
  }
  for (const second of [spike, { ...normal, firstPaintMs: NaN }, new Error("草稿恢复失败")]) {
    const attempt = run(spike, second);
    await expect(attempt.result).rejects.toThrow(AggregateError);
    expect(attempt.calls()).toBe(2);
    if (second instanceof Error) {
      await expect(attempt.result).rejects.toMatchObject({ errors: [expect.any(Error), second] });
    }
  }
});

it("性能宿主启动、开页或清理失败时释放真实回环监听与样本目录，直接失败", () => {
  const probe = `
    const fs = require("node:fs");
    const http = require("node:http");
    const path = require("node:path");
    const runner = path.resolve(process.argv[1]);
    const history = require(path.join(path.dirname(runner), "verify-history-perf.cjs"));
    const fault = process.argv[2];
    let work, launches = 0, closes = 0, listening = false, closed = false, waited = false;
    history.prepareHistory = (_, sample, dir) => { work = dir; return { count: 286 }; };
    const create = http.createServer;
    http.createServer = (...args) => {
      const server = create(...args);
      server.on("listening", () => { listening = true; });
      const close = server.close.bind(server);
      server.close = (callback) => close((error) => {
        setImmediate(() => {
          waited = fs.existsSync(work);
          closed = !server.listening;
          callback(error);
        });
      });
      return server;
    };
    require.cache[require.resolve("playwright")] = { loaded: true, exports: {
      chromium: { async launch() {
        launches++;
        if (fault === "launch") throw Error("forced-launch");
        return {
          async newPage() { throw Error("forced-page"); },
          async close() { closes++; throw Error("forced-close"); }
        };
      } }
    }};
    process.on("exit", () => console.log(JSON.stringify({
      launches, closes, listening, closed, waited, removed: !!work && !fs.existsSync(work)
    })));
    process.argv = [process.execPath, runner, runner, "unused", "--history-perf"];
    require(runner);
  `;
  for (const fault of ["launch", "page"]) {
    const result = spawnSync(process.execPath, [
      "-e", probe, "./prototypes/presentation/verify-desktop-editor.cjs", fault,
    ], { encoding: "utf8", timeout: 5000, windowsHide: true });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("forced-" + fault);
    if (fault === "page") expect(result.stderr).toContain("forced-close");
    expect(JSON.parse(result.stdout)).toEqual({
      launches: 1, closes: fault === "page" ? 1 : 0, listening: true,
      closed: true, waited: true, removed: true,
    });
  }
});

it("文稿加载与脚本解析并行，首次绘制完成后再绘制可见缩略图", () => {
  const editor = readFileSync(
    "prototypes/presentation/src/editor.html",
    "utf8",
  );
  expect(editor).toMatch(
    /openingRead = cmd\(\{ op: "get", editorLease \}\);[^]*?<style>/,
  );
  expect(editor).toContain("firstRead ?? cmd(");
  expect(editor).toContain("<main inert>");
  expect(editor).toContain("main[inert]:not([data-mounted])");
  // 首屏的新增按钮复用页签字重，避免 Windows 冷启动时为单个按钮另查中英文字体。
  expect(editor).toMatch(/#addSlide\s*\{[^}]*font-weight: 600;/);
  expect(editor).toMatch(
    /\$\("canvas"\)\.replaceChildren\(el\);[^]*?editorRoot\.dataset\.mounted = "";[^]*?updateCanvasZoom\(\)/,
  );
  expect(editor).toMatch(
    /receive\(s\);\s*render\(\);[^]*?editorRoot\.inert = false/,
  );
  expect(editor).toContain("!deferPreviews && index === page");
  expect(editor).toContain(
    'addEventListener("aaw:first-slide", observeVisiblePages',
  );
});

it("缩放使用文稿原始尺寸，不得在拖动结束后重新排版", () => {
  const root = "prototypes/presentation/";
  const editor = readFileSync(root + "src/editor.html", "utf8");
  expect(editor).toMatch(
    /:is\(#canvas, \.thumb\) > \.sheet\s*\{[^}]*width: var\(--page-width\);[^}]*scale: var\(--view-scale\)/,
  );
  expect(editor).toMatch(
    /#slideshowFrame\s*\{[^}]*width: var\(--page-width\);[^}]*scale:/,
  );
  // Chromium 131 直接在 atan2 中使用容器单位会把 100cqw 误算成 100px。
  expect(editor).toMatch(/@property --view-width\s*\{[^}]*syntax: "<length>"/);
  for (const selector of [":is(#canvas, .thumb) > .sheet", "#slideshowFrame"]) {
    const rule = editor.split(selector + " {")[1]?.split("}")[0];
    expect(rule).toMatch(/--view-width:[^;]*100cqw/);
    expect(rule).toContain("atan2(var(--view-width), var(--page-width))");
  }
  const resize = editor
    .split("function setLivePaneResize(active) {")[1]
    ?.split("}")[0];
  expect(resize).toContain("toggleAttribute");
  expect(resize).not.toMatch(/paintCanvas|replaceChildren|\.style\./);
  const zoom = readFileSync(root + "verify-zoom.cjs", "utf8");
  for (const required of [
    "getPointAtLength",
    "range.getBoundingClientRect",
    "checkCanvasFit();",
    "缩略图实际宽度",
    "放映适应窗口",
    "startShow(",
    "setLivePaneResize(true)",
    "setLivePaneResize(false)",
    "checkZoomFrames(result.samples)",
    "state.rev === rev",
  ]) {
    expect(zoom).toContain(required);
  }
});

it("连续缩放样本缺失、持续掉帧或发生长停顿时阻断", () => {
  const { checkZoomFrames } = createRequire(import.meta.url)(
    "../../prototypes/presentation/verify-zoom.cjs",
  ) as { checkZoomFrames: (times: number[]) => void };
  const normal = Array<number>(40).fill(16.7);
  expect(() => checkZoomFrames(normal)).not.toThrow();
  for (const times of [
    [],
    normal.slice(1),
    [NaN, ...normal.slice(1)],
    [201, ...normal.slice(1)],
    [68, 68, 68, ...normal.slice(3)],
  ]) {
    expect(() => checkZoomFrames(times)).toThrow();
  }
});

it("左右分隔栏统一逐帧提交真实宽度，按下和松手才切换拖动态", () => {
  const workbench = "src/plugins/workbench/ui/";
  const panel = readFileSync(workbench + "right-panel/RightPanel.tsx", "utf8");
  const shell = readFileSync(workbench + "WorkbenchShell.tsx", "utf8");
  const divider = readFileSync("src/shared/ui/controls/ColumnResizer.tsx", "utf8");
  expect(panel + divider).not.toMatch(/previewMode|movingGuide|isPresentationActive/);
  expect(panel).toContain("widthHold.publish(sliding)");
  expect(panel).toContain("data-panel-dragging={resizingLeft || !!drag}");
  expect(divider).toContain("frame.schedule(() => apply(width))");
  expect(shell).toContain("sidebarDragMaximum(");
  for (const source of [panel, shell]) {
    expect(source).toContain("onPreviewWidth=");
    expect(source).toContain(".style.gridTemplateColumns =");
  }
});

it("贴底对齐只作用于整列消息，在正常排版时完成，不对每一轮消息重新测量或变换", () => {
  const view = readFileSync("src/plugins/project/conversation/ui/SessionView.tsx", "utf8");
  const css = readFileSync("src/shared/styles/index.css", "utf8");
  expect(view).toMatch(/<ol\s+className=\{`conversation-turns\s/);
  const rule = css.match(/\.conversation-turns\s*\{([^}]+)\}/)?.[1] ?? "";
  expect(rule).toContain("block-size: calc-size(auto, round(up, size, 4px))");
  expect(rule).toContain("align-content: end");
  expect(rule).not.toMatch(/transform|will-change|transition|line-height/);
});

it("原生拖动必须同时量两栏行程、正文换行、进程树私有内存与帧耗时", () => {
  const root = "prototypes/presentation/";
  const runner = readFileSync(root + "verify-native-presentation.cjs", "utf8");
  const probe = readFileSync(root + "verify-pane-resize.cjs", "utf8");
  expect(runner).toContain("AAW_RESIZE_PANE");
  expect(runner).toContain("AAW_RESIZE_FEED");
  expect(runner).toContain("result.rounds.every(r => r.live)");
  expect(runner).toContain("budget.frames && budget.cpu && budget.privateMemory");
  for (const check of [
    "ParentProcessId", "PrivateMemorySize64", "left.heights >= 2", "left.widths >= 10",
    "Math.abs(left.widthTravel - widthTravel)", "cpuDeltaPoints < 5",
    "box.bottom > viewport.top", "box.top < viewport.bottom",
    "peakPrivateMiB", "endPrivateDeltaMiB", "afterPrivateDeltaMiB",
    "peakPrivateDeltaMiB <= 10", "pane.within20Percent >= 95", "pane.maxMs < 50",
  ]) expect(probe).toContain(check);
  expect(probe).not.toMatch(/collectGarbage|HeapProfiler|globalThis\.gc\(/);
});
