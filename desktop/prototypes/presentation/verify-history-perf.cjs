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
  fs.writeFileSync(checkpoint, JSON.stringify(snapshot), { flag: "wx" });
  for (const file of fs.readdirSync(dir)) {
    if (/^history\.[a-f0-9]{64}\.(base|original)$/.test(file))
      fs.copyFileSync(
        path.join(dir, file),
        path.join(root, hash + file.slice(7)),
      );
  }
  const bytes = fs.statSync(checkpoint).size;
  assert.ok(bytes >= cases[count].minBytes, "测试草稿数据量不足");
  return { count, bytes, checkpoint };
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
          while (state.rev === rev && now() - start < 2500) await tick();
          if (
            state.rev !== rev + 1 ||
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
          await tick();
          times[id].push(now() - start);
        }
      }
      return times;
    },
    { count, pages: cases[count].pages },
  );
}

function checkPerformance(metrics) {
  function limit(name, value, max) {
    assert.ok(
      Number.isFinite(value) && value > 0 && value <= max,
      name + " 实测 " + value + " ms，上限 " + max + " ms",
    );
  }
  limit("服务启动", metrics.serviceMs, 1800);
  limit("首屏", metrics.firstPaintMs, 3000);
  limit("可编辑", metrics.editorReadyMs, 3000);
  for (const key of ["homeHighlight", "homeColor", "menu"]) {
    const samples = metrics[key];
    assert.equal(samples.length, key === "menu" ? 14 : 7);
    for (const ms of samples) limit(key + " 单次", ms, 400);
    const sorted = [...samples].sort((a, b) => a - b);
    limit(
      key + " 中位数",
      sorted[Math.floor(sorted.length / 2)],
      key === "menu" ? 85 : 135,
    );
  }
}

async function verifyHistory(frame, info, timings) {
  const { count, bytes, checkpoint } = info;
  const measurements = await measureColors(frame, count);
  const saved = JSON.parse(fs.readFileSync(checkpoint, "utf8"));
  assert.equal(saved.history.length, count + 14, "每次选色必须完成草稿落盘");
  const metrics = { count, bytes, ...timings, ...measurements };
  console.log(
    JSON.stringify(metrics, (_, v) =>
      typeof v === "number" ? Math.round(v) : v,
    ),
  );
  checkPerformance(metrics);
  await require("./verify-zoom.cjs").verifyZoom(frame);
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
    run("cargo", [
      "test",
      "--locked",
      "tests::build_history_perf_fixtures",
      "--",
      "--ignored",
      "--exact",
    ]);
    if (!native.length) {
      run("cargo", ["build", "--locked"]);
      env.AAW_SLIDES_EXE = path.resolve(
        __dirname,
        env.CARGO_TARGET_DIR || "target",
        "debug",
        "aaw-slides.exe",
      );
      execFileSync(env.AAW_SLIDES_EXE, ["--help"], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    for (const count of Object.keys(cases)) {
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
        const edge = path.join(
          process.env["ProgramFiles(x86)"],
          "Microsoft",
          "Edge",
          "Application",
          "msedge.exe",
        );
        run(process.execPath, [
          "verify-desktop-editor.cjs",
          fixture,
          edge,
          "--history-perf",
        ]);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { prepareHistory, verifyHistory, checkPerformance };
if (require.main === module) run();
