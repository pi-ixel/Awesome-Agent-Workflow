/* global state */
const assert = require("node:assert/strict");

// 模拟 Desktop 固定 iframe 宽度、裁剪右栏并逐帧通知编辑器的协议。
// 左侧用相同长度的中文信息流，避免右栏只测到空白宿主。
function checkDivider(result) {
  assert.equal(result.frames, 72);
  assert.ok(
    result.widths >= 10 && result.chatHeights >= 10,
    "聊天或画布没有实时重排",
  );
  assert.ok(
    result.live === 1 && result.bitmaps > 0 && result.bitmaps <= 20,
    "缩略图未回收或未缓存",
  );
  assert.ok(
    result.p95 > 0 &&
      result.p95 <= 50.5 &&
      result.max >= result.p95 &&
      result.max <= 200,
    "分隔栏拖动超时 " + JSON.stringify(result),
  );
}
async function verifyDivider(host, frame, url, fixture) {
  const root = frame.locator("#canvas");
  await frame.locator("#pages .thumb[aria-current=true] > .sheet").waitFor();
  const count = await root.evaluate(() =>
    state.deck.slides.every((slide) => slide.shapes.length >= 20)
      ? state.deck.slides.length
      : 0,
  );
  assert.ok([3, 30, 100].includes(count));
  assert.equal(fixture, `divider-${count}.pptx`);
  await host.evaluate(() => {
    const iframe = document.querySelector("iframe");
    // 不移动已加载的 iframe，避免浏览器重新导航。
    iframe.style.cssText = "position:fixed;top:0;right:0;border:0";
    const chat = document.createElement("article");
    chat.textContent = "项目进度与交付情况，下一步安排。".repeat(120);
    chat.style.cssText =
      "position:fixed;left:0;top:0;width:70px;background:white;font:14px sans-serif";
    document.body.append(chat);
  });
  const run = async (phase) => {
    await host.waitForTimeout(500);
    await root.evaluate((c) => {
      window.dividerWidths = new Set();
      window.dividerObserver = new ResizeObserver(() => {
        const paper = c.firstElementChild.getBoundingClientRect();
        if (Math.abs(paper.width - c.clientWidth) < 1)
          window.dividerWidths.add(Math.round(paper.width));
      });
      window.dividerObserver.observe(c);
    });
    const { times, chatHeights } = await host.evaluate(async (origin) => {
      const iframe = document.querySelector("iframe");
      const chat = document.querySelector("article");
      const tick = () => new Promise(requestAnimationFrame);
      const send = (width) =>
        iframe.contentWindow.postMessage(
          { kind: "aaw:presentation:pane-resize", width },
          origin,
        );
      const times = [];
      const heights = new Set();
      const observer = new ResizeObserver((entries) =>
        heights.add(entries[0].contentRect.height),
      );
      observer.observe(chat);
      let last = await tick();
      for (let i = 0; i < 72; i++) {
        const width = Math.round(1040 + 230 * Math.cos((i * Math.PI) / 12));
        chat.style.width = innerWidth - width + "px";
        iframe.style.clipPath = "inset(0 0 0 " + (1280 - width) + "px)";
        send(width);
        const now = await tick();
        times.push(now - last);
        last = now;
      }
      send(0);
      iframe.style.clipPath = "";
      chat.style.width = "70px";
      await tick();
      await tick();
      observer.disconnect();
      return { times: times.sort((a, b) => a - b), chatHeights: heights.size };
    }, new URL(url).origin);
    const stats = await root.evaluate(() => {
      window.dividerObserver.disconnect();
      return {
        widths: window.dividerWidths.size,
        live: document.querySelectorAll(".thumb > .sheet").length,
        bitmaps: document.querySelectorAll(".thumb > canvas").length,
      };
    });
    const result = {
      count,
      phase,
      ...stats,
      frames: times.length,
      chatHeights,
      p95: +times[Math.ceil(times.length * 0.95) - 1].toFixed(1),
      max: +times.at(-1).toFixed(1),
    };
    console.log("divider", JSON.stringify(result));
    return result;
  };
  const first = await run("open");
  await root.evaluate(async () => {
    const tick = () => new Promise(requestAnimationFrame);
    for (const item of document.querySelectorAll("#pages .thumb")) {
      item.scrollIntoView({ block: "nearest" });
      await tick();
      await tick();
    }
    document.getElementById("slideList").scrollTop = 0;
    await tick();
    await tick();
  });
  const visited = await run("visited");
  for (const result of [first, visited]) checkDivider(result);
  // 校验实际截图，防止空白画布也通过性能门禁。
  const preview = await frame
    .locator("#pages .thumb")
    .nth(1)
    .locator(":scope > canvas")
    .screenshot();
  const ink = await host.evaluate(async (data) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    let hits = 0;
    for (let y = 0; y < c.height * 0.8; y++)
      for (let x = 0; x < c.width; x++) {
        if (pixels[4 * (y * c.width + x)] < 220) hits++;
      }
    return hits;
  }, preview.toString("base64"));
  assert.ok(ink > 100, "缩略图缺少图文 " + ink);
}
module.exports = { verifyDivider, checkDivider };
