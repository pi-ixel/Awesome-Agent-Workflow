const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

async function startHost(work) {
  const { createServer } = await import("vite");
  const root = path.resolve(__dirname, "../..");
  const vite = await createServer({
    root,
    cacheDir: path.join(work, "vite"),
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      fs: { allow: [root, fs.realpathSync(path.join(root, "node_modules"))] },
    },
  });
  return vite.listen();
}

// 只允许缩略图沿实际拖动范围移动，容忍 1px 的设备像素取整。消失也算失败。
function checkPositions(positions, left, right) {
  assert.ok(positions.length >= 8, "缺少分隔栏合成帧");
  for (const [i, x] of positions.entries()) {
    assert.ok(
      Number.isFinite(x) && x >= left - 1 && x <= right + 1,
      `第 ${i + 1} 帧缩略图异常：x=${x}，应在 ${left}–${right} 附近`,
    );
  }
  assert.ok(
    Math.max(...positions) - Math.min(...positions) >= 2,
    "没有采到实际拖动",
  );
}

async function verifyStability(page, origin, url) {
  await page.setViewportSize({ width: 1450, height: 800 });
  await page.addInitScript(
    ({ origin, url }) => {
      if (location.origin === origin) window.dividerEditorUrl = url;
    },
    { origin, url },
  );
  await page.goto(
    origin +
      "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&presentation",
  );
  await page.getByTestId("side-pane-toggle").click();
  const iframe = page.locator('iframe[aria-label="divider.pptx"]');
  await checkRail(page, iframe, true);
}

async function checkRail(page, iframe, slowChild = false) {
  const divider = page.getByRole("separator", { name: "调整右栏宽度" });
  const editor = await (await iframe.elementHandle()).contentFrame();
  const rail = editor.locator("#slideList");
  await rail.locator(".thumb > .sheet").first().waitFor();
  await page.locator("[data-panel-slide]").waitFor({ state: "detached" });
  // DOM 读数正确时合成器仍可能显示上一帧。给实际缩略图栏加一个屏幕位置标记。
  await rail.evaluate((element) => {
    const marker = document.createElement("style");
    marker.textContent =
      "#slideList::after{content:'';position:absolute;inset:0 auto 0 0;width:8px;background:#f0f;z-index:99;pointer-events:none}";
    document.head.append(marker);
    if (
      getComputedStyle(element, "::after").backgroundColor !==
      "rgb(255, 0, 255)"
    )
      throw new Error("缩略图位置标记未生效");
  });
  await rail.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const screen = await page.context().newCDPSession(page);
  // 跨站测试只减速子进程。原生窗口直接记录实际合成帧。
  const child = slowChild ? await page.context().newCDPSession(editor) : null;
  const frames = [];
  screen.on("Page.screencastFrame", ({ data, sessionId }) => {
    void screen.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    frames.push(data);
  });
  const initial = (await rail.boundingBox()).x;
  let left = initial,
    right = initial,
    maxGap = 0;
  await child?.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  await screen.send("Page.startScreencast", {
    format: "png",
    everyNthFrame: 1,
  });
  try {
    for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
      const b = await divider.boundingBox();
      const x = b.x + b.width / 2,
        y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y);
      await page.waitForTimeout(65);
      maxGap = Math.max(
        maxGap,
        await iframe.evaluate((el) =>
          Math.abs(el.clientWidth - el.parentElement.clientWidth),
        ),
      );
      await page.mouse.up();
      await page.waitForTimeout(240);
      const end = (await rail.boundingBox()).x;
      assert.ok(
        Math.abs(end - initial - (delta < 0 ? delta : 0)) <= 1,
        `松手位置异常 ${end}`,
      );
      left = Math.min(left, end);
      right = Math.max(right, end);
    }
  } finally {
    await screen.send("Page.stopScreencast");
    await child?.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await child?.detach();
    await screen.detach();
  }
  // 采样结束后才解码，避免把截图分析计入拖动成本。
  const positions = await page.evaluate(async (frames) => {
    const line = document.createElement("canvas");
    line.width = innerWidth;
    line.height = 1;
    const ctx = line.getContext("2d", { willReadFrequently: true });
    const result = [];
    for (const frame of frames) {
      const image = new Image();
      image.src = "data:image/png;base64," + frame;
      await image.decode();
      // 高分屏的合成帧使用物理像素，换回与 boundingBox 一致的 CSS 像素。
      ctx.drawImage(
        image,
        0,
        Math.floor(image.height / 2),
        image.width,
        1,
        0,
        0,
        line.width,
        1,
      );
      const pixels = ctx.getImageData(0, 0, line.width, 1).data;
      let x = -1;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 245 && pixels[i + 1] < 10 && pixels[i + 2] > 245) {
          x = i / 4;
          break;
        }
      }
      result.push(x);
    }
    return result;
  }, frames);
  console.log(
    "divider stability",
    JSON.stringify({
      left,
      right,
      maxGap,
      frames: positions.length,
      min: Math.min(...positions),
      max: Math.max(...positions),
    }),
  );
  checkPositions(positions, left, right);
  assert.ok(maxGap <= 1, "轻拖时编辑器视口突然扩宽 " + maxGap);
}

module.exports = { startHost, verifyStability, checkRail, checkPositions };
