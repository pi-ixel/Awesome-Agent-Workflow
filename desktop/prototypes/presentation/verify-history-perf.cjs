/* global state, select */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const cases = {
  83: { pages: 3, minBytes: 2_300_000 },
  286: { pages: 1, minBytes: 7_500_000 },
};

// copyFileSync 返回时缓存写入可能尚未落盘。仅同步隔离副本，避免影响首轮计时。
function syncFixtureCopy(file) {
  const fd = fs.openSync(file, "r+");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// 只迁移本次测试生成的草稿到隔离目录，按与服务相同的规范路径定位。
function prepareHistory(fixture, sample, profile) {
  const dir = path.dirname(fixture);
  const count = Number(path.basename(dir));
  assert.ok(cases[count]);
  const snapshot = JSON.parse(
    fs.readFileSync(path.join(dir, "history.json"), "utf8"),
  );
  assert.equal(snapshot.history.length, count);
  assert.equal(snapshot.rev, count);
  snapshot.path = path.toNamespacedPath(fs.realpathSync.native(sample));
  const hash = createHash("sha256").update(snapshot.path).digest("hex");
  const root = path.join(profile, "AAW-Presentation-Lab", "drafts");
  fs.mkdirSync(root, { recursive: true });
  const checkpoint = path.join(root, hash + ".json");
  syncFixtureCopy(sample);
  fs.writeFileSync(checkpoint, JSON.stringify(snapshot), { flag: "wx", flush: true });
  for (const file of fs.readdirSync(dir)) {
    if (!/^history\.[a-f0-9]{64}\.(base|original)$/.test(file)) continue;
    const copy = path.join(root, hash + file.slice(7));
    fs.copyFileSync(path.join(dir, file), copy, fs.constants.COPYFILE_EXCL);
    syncFixtureCopy(copy);
  }
  const bytes = fs.statSync(checkpoint).size;
  assert.ok(bytes >= cases[count].minBytes, "测试草稿数据量不足");
  return { count, bytes, checkpoint };
}

// 在页面脚本执行前监听。首张幻灯片绘制两帧后核验真实对象和编辑状态，
// 记录页面时间戳，避免把自动化协议的轮询时间计入，也不能拿空白容器充当首屏。
function observeOpening() {
  const tasks = [];
  const observer = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) tasks.push([e.startTime, e.duration]);
  });
  observer.observe({ type: "longtask" });
  window.addEventListener(
    "aaw:first-slide",
    () => {
      const sheet = document.querySelector("#canvas > .sheet");
      const item = [...(sheet?.querySelectorAll(".shape") ?? [])].find((node) =>
        node.textContent.includes("汇报指标 0"),
      );
      if (
        !item?.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        })
      )
        return;
      const rect = item.getBoundingClientRect();
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= innerWidth ||
        rect.top >= innerHeight
      )
        return;
      const firstPaintAt = performance.timeOrigin + performance.now();
      if (
        !document.querySelector("#addSlide:enabled") ||
        !state.deck.slides[0].shapes.some(
          (shape) => shape.editable && shape.text === "汇报指标 0",
        )
      )
        return;
      // 实际点选文字，验证编辑命令可用。禁用按钮或只读页面都不能通过。
      item.click();
      if (
        !item.classList.contains("selected") ||
        !document.querySelector("#homeColor:enabled") ||
        !document.querySelector("#homeHighlight:enabled")
      )
        return;
      observer.disconnect();
      window.presentationOpening = {
        tasks,
        firstPaintAt,
        editorReadyAt: performance.timeOrigin + performance.now(),
      };
    },
    { once: true },
  );
}

async function openingTimes(frame) {
  return frame.locator("#canvas .sheet").evaluate(async () => {
    const deadline = performance.now() + 3000;
    while (!window.presentationOpening) {
      if (performance.now() > deadline)
        throw Error("未检测到可见且可编辑的首页");
      await new Promise(requestAnimationFrame);
    }
    return window.presentationOpening;
  });
}

// 在编辑器自己的时钟上测到连续两帧，排除自动化协议的等待和轮询时间。
async function measureColors(frame, count) {
  return frame.locator("#canvas").evaluate(
    async (canvas, config) => {
      const { count, pages } = config;
      if (
        state.history.length !== count ||
        state.rev !== count ||
        state.deck.slides.length !== pages
      )
        throw Error("文稿未恢复预期的历史记录或页数");
      const shapes = state.deck.slides[0].shapes;
      if (shapes.length < 48) throw Error("同页对象数量不足");
      const target = shapes.find((s) => s.editable && s.text === "汇报指标 0");
      if (!target) throw Error("缺少可编辑的测试文本框");
      select(target);
      const tick = () => new Promise(requestAnimationFrame);
      const now = () => performance.now();
      await tick();
      await tick();
      const times = { homeHighlight: [], homeColor: [], menu: [] };
      const phases = [];
      for (let i = 0; i < 7; i++) {
        for (const [id, color] of [
          ["homeHighlight", i % 2 ? "#92D050" : "#FFFF00"],
          ["homeColor", i % 2 ? "#0070C0" : "#C00000"],
        ]) {
          const button = document.getElementById(id);
          if (!button.getClientRects().length) {
            const font = document.querySelector(
              '[popovertarget="homeFontMenu"]',
            );
            if (!font.getClientRects().length)
              throw Error("未找到紧凑字体菜单");
            font.click();
            await tick();
          }
          if (!button.getClientRects().length || button.disabled)
            throw Error(id + " 不可见或不可用");
          const rev = state.rev;
          const opening = now();
          button.click();
          await tick();
          await tick();
          const menu = document.getElementById(id + "Menu");
          if (!menu.matches(":popover-open") || state.rev !== rev)
            throw Error("未正常展开色板");
          times.menu.push(now() - opening);
          const item = menu.querySelector(
            '[aria-label="标准色"] button[aria-label="' + color + '"]',
          );
          const start = now();
          item.click();
          const dispatched = now();
          const name =
            id === "homeColor"
              ? "pptx-pending-color"
              : "pptx-pending-highlight";
          const preview = CSS.highlights.get(name);
          if (
            !preview ||
            [...preview].map((range) => range.toString()).join("") !==
              "汇报指标 0" ||
            canvas.style.getPropertyValue("--" + name).toUpperCase() !== color
          )
            throw Error(id + " 未立即在所选文字上预览颜色");
          while (state.rev === rev && now() - start < 2500) await tick();
          const committed = now();
          if (
            state.rev !== rev + 1 ||
            CSS.highlights.has(name) ||
            button.style
              .getPropertyValue("--paint-preview")
              .trim()
              .toUpperCase() !== color
          )
            throw Error(id + " 未应用指定颜色");
          const prop = id === "homeColor" ? "color" : "backgroundColor";
          const rgb =
            "rgb(" +
            color
              .slice(1)
              .match(/../g)
              .map((v) => parseInt(v, 16))
              .join(", ") +
            ")";
          if (
            ![...canvas.querySelectorAll(".shape.selected *")].some(
              (el) =>
                el.textContent === "汇报指标 0" &&
                getComputedStyle(el)[prop] === rgb,
            )
          )
            throw Error(id + " 画布颜色未更新");
          const verified = now();
          await tick();
          const end = now();
          times[id].push(end - start);
          phases.push({ id, start, dispatched, committed, verified, end });
        }
      }
      // 人为阻塞一次提交，检查预览确实跨帧可见，并且拒绝写入后能回退。
      const rev = state.rev;
      const originalFetch = window.fetch;
      const key = "pptx-pending-color";
      const notice = document.getElementById("notice");
      const originalText = notice.textContent;
      let release;
      try {
        window.fetch = (url, init) => {
          if (
            url === "/cmd" &&
            ["formatRange", "setRun"].includes(JSON.parse(init.body).op)
          ) {
            return new Promise((resolve) => {
              release = () =>
                resolve(
                  Response.json({ error: "回归测试拒绝改色" }, { status: 409 }),
                );
            });
          }
          return originalFetch(url, init);
        };
        const button = document.getElementById("homeColor");
        if (!button.getClientRects().length) {
          document.querySelector('[popovertarget="homeFontMenu"]').click();
          await tick();
        }
        button.click();
        await tick();
        document
          .querySelector(
            '#homeColorMenu [aria-label="标准色"] button[aria-label="#0070C0"]',
          )
          .click();
        await tick();
        await tick();
        const range = CSS.highlights.get(key)?.values().next().value;
        if (
          !release ||
          !range ||
          state.rev !== rev ||
          getComputedStyle(
            range.startContainer.parentElement,
            "::highlight(" + key + ")",
          ).color !== "rgb(0, 112, 192)"
        )
          throw Error("待提交字体颜色缺少真实预览");
        release();
        await tick();
        if (
          CSS.highlights.has(key) ||
          state.rev !== rev ||
          !notice.textContent.includes("回归测试拒绝改色") ||
          button.style
            .getPropertyValue("--paint-preview")
            .trim()
            .toUpperCase() !== "#C00000"
        )
          throw Error("改色失败后未保留原颜色与版本");
      } finally {
        release?.();
        window.fetch = originalFetch;
        notice.textContent = originalText;
      }
      // Read the performance timeline only after all timed samples. Include
      // durations and overlap, never request names, URLs or slide content.
      const requests = performance.getEntriesByType("resource");
      return {
        ...times,
        colorPhases: phases.map(({ id, start, dispatched, committed, verified, end }) => ({
          id,
          dispatchMs: dispatched - start,
          revisionWaitMs: committed - dispatched,
          verifyMs: verified - committed,
          nextFrameMs: end - verified,
          overlaps: requests
            .filter((r) => r.startTime < end && r.responseEnd > start)
            .map((r) => [r.startTime - start, r.responseEnd - start]),
        })),
      };
    },
    { count, pages: cases[count].pages },
  );
}

// Only this module can classify an otherwise green, fully measured sample.
class IsolatedColorSpike extends Error {}

async function verifyDesktopSample(runSample) {
  try {
    await runSample();
  } catch (error) {
    if (!(error instanceof IsolatedColorSpike)) throw error;
    console.warn(error.message + "。用全新草稿、服务和浏览器完整复验 286 条历史样本一次。");
    try {
      await runSample();
    } catch (retryError) {
      throw new AggregateError([error, retryError], "286 条历史样本复验失败", { cause: retryError });
    }
  }
}

function checkPerformance(metrics) {
  function limit(name, value, max) {
    assert.ok(
      Number.isFinite(value) && value > 0 && value <= max,
      name + " 实测 " + value + " ms，上限 " + max + " ms",
    );
  }
  const openingBudgetMs = 1_000;
  limit("点击到可编辑", metrics.editorReadyMs, openingBudgetMs);
  limit("首屏", metrics.firstPaintMs, openingBudgetMs);
  limit("服务启动", metrics.serviceMs, openingBudgetMs);
  assert.ok(
    metrics.firstPaintMs >= metrics.serviceMs &&
      metrics.editorReadyMs >= metrics.firstPaintMs,
    "首屏与可编辑时间必须包含启动耗时",
  );
  let spike;
  const singleLimit = 400;
  for (const key of ["homeHighlight", "homeColor", "menu"]) {
    const samples = metrics[key];
    assert.equal(samples.length, key === "menu" ? 14 : 7);
    for (const ms of samples) {
      if (
        metrics.count === 286 && key !== "menu" && !spike &&
        Number.isFinite(ms) && ms > singleLimit && ms <= 650
      ) {
        spike = new IsolatedColorSpike(
          key + " 单次实测 " + ms + " ms，上限 " + singleLimit + " ms",
        );
      } else {
        limit(key + " 单次", ms, singleLimit);
      }
    }
    const sorted = [...samples].sort((a, b) => a - b);
    limit(
      key + " 中位数",
      sorted[Math.floor(sorted.length / 2)],
      key === "menu" ? 85 : 135,
    );
  }
  // Other failures (including a second spike or a slow median) take precedence.
  if (spike) throw spike;
}

async function verifyHistory(frame, info, timings, verifyOriginal) {
  const { count, bytes, checkpoint } = info;
  const measurements = await measureColors(frame, count);
  const thumb = frame.locator('#pages .thumb[aria-current="true"]');
  if (await thumb.isVisible()) {
    await thumb
      .locator(":scope > .sheet .shape")
      .first()
      .waitFor({ state: "attached", timeout: 1500 });
    assert.equal(
      await thumb.locator(":scope > .sheet").count(),
      1,
      "当前页缩略图丢失或重复",
    );
  }
  // 判断首张幻灯片的真实字体是否把不同汉字都绘制成同一个缺字方框。
  const distinctGlyphs = await frame.locator("#canvas .sheet").first().evaluate((sheet) => {
    const target = [...sheet.querySelectorAll(".shape")].find((el) => el.textContent.includes("汇报指标 0"));
    if (!target) return false;
    const style = getComputedStyle(target.querySelector("[data-font-preview-run]") ?? target);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext("2d");
    ctx.font = "32px " + style.fontFamily;
    const glyph = (char) => {
      ctx.clearRect(0, 0, 48, 48);
      ctx.fillText(char, 2, 36);
      return canvas.toDataURL();
    };
    return new Set([..."汇报指标"].map(glyph)).size === 4;
  });
  assert.ok(distinctGlyphs, "首页中文缺字，请检查运行器的中文字体");
  const saved = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
  assert.equal(saved.rev, count + 14, "改色版本必须连续");
  assert.equal(saved.history.length, count + 14, "每次选色必须完成草稿落盘");
  const phases = await frame.locator("#canvas").evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const read = performance.getEntriesByType("resource").find((r) => r.name.endsWith("/cmd"));
    return {
      marks: Object.fromEntries(performance.getEntriesByType("mark")
        .filter((e) => e.name.startsWith("slides:"))
        .map((e) => [e.name.slice(7), e.startTime])),
      tasks: window.presentationOpening.tasks,
      navigationMs: nav.responseStart,
      htmlMs: nav.responseEnd,
      readMs: read?.responseEnd,
      domReadyMs: nav.domContentLoadedEventEnd,
      framePaintMs: window.presentationOpening.firstPaintAt - performance.timeOrigin,
    };
  });
  const metrics = { count, bytes, ...timings, phases, ...measurements };
  console.log(
    JSON.stringify(metrics, (_, v) =>
      typeof v === "number" ? Math.round(v) : v,
    ),
  );
  // 首屏超限也要保留本轮缩放和改色的测量结果。
  await require("./verify-zoom.cjs").verifyZoom(frame);
  verifyOriginal?.();
  checkPerformance(metrics);
}

function run() {
  const native = process.argv.slice(2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aaw-history-perf-"));
  const env = {
    ...process.env,
    AAW_SLIDES_PERF_DIR: dir,
    RUST_MIN_STACK: "16777216",
  };
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      cwd: __dirname,
      env,
      stdio: "inherit",
      windowsHide: true,
    });
  try {
    const compiled = !native.length && env.AAW_SLIDES_CI_BIN === "true";
    const bin = path.join(__dirname, "target", "ci-tests");
    run(compiled ? path.join(bin, "slides-tests.exe") : "cargo", [
      ...(compiled ? [] : ["test", "--locked"]),
      "tests::build_history_perf_fixtures",
      ...(compiled ? [] : ["--"]),
      "--ignored",
      "--exact",
    ]);
    if (compiled) {
      env.AAW_SLIDES_EXE = path.join(bin, "aaw-slides.exe");
    } else if (!native.length) {
      run("cargo", ["build", "--locked"]);
      env.AAW_SLIDES_EXE = path.resolve(
        __dirname,
        env.CARGO_TARGET_DIR || "target",
        "debug",
        "aaw-slides.exe",
      );
    }
    const failures = [];
    const edge = path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft", "Edge", "Application", "msedge.exe");
    for (const count of Object.keys(cases)) {
      try {
        const fixture = path.join(dir, count, "sample.pptx");
        assert.ok(fs.existsSync(fixture), "缺少性能样本 " + count);
        if (native.length) {
          const [exe, identifier, origin] = native;
          run(process.execPath, [
            "verify-native-presentation.cjs",
            exe,
            fixture,
            identifier,
            origin,
            "--history-perf",
          ]);
        } else {
          run(process.execPath, [
            "verify-desktop-editor.cjs",
            fixture,
            edge,
            "--history-perf",
          ]);
        }
      } catch (error) {
        failures.push(error);
      }
    }
    if (!native.length) {
      try {
        run(process.execPath, ["verify-desktop-editor.cjs", path.join(dir, "divider-3.pptx"), edge, "--divider-stability"]);
      } catch (error) {
        failures.push(error);
      }
      for (const pages of [3, 30, 100]) {
        try {
          const fixture = path.join(dir, `divider-${pages}.pptx`);
          run(process.execPath, ["verify-desktop-editor.cjs", fixture, edge, "--divider-perf"]);
          if (pages === 30)
            run(process.execPath, ["verify-desktop-editor.cjs", fixture, edge, "--thumbnails"]);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length) throw new AggregateError(failures, "演示文稿性能门禁未通过");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = {
  prepareHistory,
  verifyHistory,
  verifyDesktopSample,
  checkPerformance,
  observeOpening,
  openingTimes,
};
if (require.main === module) run();
