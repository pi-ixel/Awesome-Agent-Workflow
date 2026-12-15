import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { expect, it } from "vitest";

const { checkPerformance } = createRequire(import.meta.url)(
  "../../prototypes/presentation/verify-history-perf.cjs",
) as { checkPerformance: (metrics: Record<string, number | number[]>) => void };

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
  expect(runner).toMatch(/83: \{ pages: 3, minBytes: 2_300_000/);
  expect(runner).toMatch(/286: \{ pages: 1, minBytes: 7_500_000/);
  expect(runner).toContain("state.history.length !== count");
  expect(runner).toContain("getComputedStyle(el)[prop]");
  expect(runner).toContain("checkPerformance(metrics);");
  expect(runner).toContain(
    'await require("./verify-zoom.cjs").verifyZoom(frame)',
  );
  for (const host of ["desktop-editor", "native-presentation"]) {
    const harness = readFileSync(root + "verify-" + host + ".cjs", "utf8");
    expect(harness).toContain("prepareHistory(");
    expect(harness).toContain("verifyHistory(");
  }
});

it("首屏、可编辑、色板、文字高亮和字体色任一超限或缺测均阻断", () => {
  const normal = {
    serviceMs: 500,
    firstPaintMs: 1000,
    editorReadyMs: 900,
    homeHighlight: Array<number>(7).fill(65),
    homeColor: Array<number>(7).fill(70),
    menu: Array<number>(14).fill(33),
  };
  expect(() => checkPerformance(normal)).not.toThrow();
  for (const regression of [
    { serviceMs: 1801 },
    { firstPaintMs: 3001 },
    { editorReadyMs: 3001 },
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

it("缩放使用文稿原始尺寸，不得在拖动结束后重新排版", () => {
  const root = "prototypes/presentation/";
  const editor = readFileSync(root + "src/editor.html", "utf8");
  expect(editor).toMatch(
    /:is\(#canvas, \.thumb\) > \.sheet\s*\{[^}]*width: var\(--page-width\);[^}]*scale: var\(--view-scale\)/,
  );
  expect(editor).toMatch(
    /#slideshowFrame\s*\{[^}]*width: var\(--page-width\);[^}]*scale:/,
  );
  const resize = editor
    .split("function setLivePaneResize(active) {")[1]
    ?.split("}")[0];
  expect(resize).toContain("toggleAttribute");
  expect(resize).not.toMatch(/paintCanvas|replaceChildren|\.style\./);
  const zoom = readFileSync(root + "verify-zoom.cjs", "utf8");
  for (const required of [
    "getPointAtLength",
    "range.getBoundingClientRect",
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
