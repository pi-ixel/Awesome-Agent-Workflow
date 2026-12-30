/* global state, setCanvasZoom, setLivePaneResize, startShow, selectInlineText, shownCanvasZoom */
const assert = require("node:assert/strict");

function checkZoomFrames(samples) {
  assert.equal(samples.length, 40);
  const sorted = [...samples].sort((a, b) => a - b);
  const p95 = sorted[37];
  // Windows 共享运行器保留调度余量，同时拦截持续掉帧和长停顿。
  assert.ok(
    sorted.every((ms) => Number.isFinite(ms) && ms > 0 && ms <= 200) &&
      p95 <= 67,
    "连续缩放帧间隔超限 " + JSON.stringify(samples),
  );
  return { p95, max: sorted.at(-1) };
}

async function verifyZoom(frame) {
  const canvas = frame.locator("#canvas");
  const result = await canvas.evaluate(async (root) => {
    const get = (id) => document.getElementById(id);
    const tick = () => new Promise(requestAnimationFrame);
    const settle = async () => {
      await tick();
      await tick();
    };
    const area = get("canvases");
    const sheet = root.firstElementChild;
    const { width, height } = state.deck;
    const rev = state.rev;
    const check = (condition, why) => {
      if (!condition) throw Error(why);
    };
    const near = (a, b, label, limit = 0.5) =>
      check(Math.abs(a - b) <= limit, label + " " + a + " / " + b);
    // 相对坐标不能发现整页一起缩到左上角，需独立核对实际绘制区域。
    const checkCanvasFit = () => {
      const page = sheet.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      near(page.width, box.width, "画布实际宽度");
      near(page.height, box.height, "画布实际高度");
      near(page.left, box.left, "画布水平位置");
      near(page.top, box.top, "画布垂直位置");
    };
    const snapshot = (node) => {
      const box = node.getBoundingClientRect();
      check(box.width > 0, "页面不可见");
      const k = width / box.width;
      near(box.height * k, height, "幻灯片比例");
      const points = [];
      const point = (x, y) => points.push((x - box.x) * k, (y - box.y) * k);
      const shapes = [...node.querySelectorAll(".shape")];
      check(
        shapes.length >= 51 && node.querySelector(".shape-geometry"),
        "缺少图形样本",
      );
      for (const shape of shapes) {
        const b = shape.getBoundingClientRect();
        point(b.left, b.top);
        point(b.right, b.bottom);
      }
      const path = node.querySelector(".connector-path path");
      check(path?.getTotalLength() > 0, "缺少连接符");
      for (const length of [0, path.getTotalLength()]) {
        const p = path
          .getPointAtLength(length)
          .matrixTransform(path.getScreenCTM());
        point(p.x, p.y);
      }
      const text = shapes.find((s) => s.textContent.startsWith("跨倍率排版"));
      const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const breaks = [];
      let previous,
        offset = 0;
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        for (let i = 0; i < t.length; i++) {
          range.setStart(t, i);
          range.setEnd(t, i + 1);
          const r = range.getBoundingClientRect();
          if (!previous || Math.abs(r.y - previous.y) > r.height / 2)
            breaks.push(offset);
          point(r.x, r.y);
          previous = r;
          offset++;
        }
      }
      check(breaks.length > 1, "样本文字未换行");
      return { points, breaks: breaks.join(",") };
    };
    await document.fonts.ready;
    await settle();
    checkCanvasFit();
    setCanvasZoom(100);
    await settle();
    const ref = snapshot(sheet);
    const compare = (label, node = sheet) => {
      const now = snapshot(node);
      check(now.breaks === ref.breaks, label + " 断行改变");
      check(now.points.length === ref.points.length, label + " 图文数量改变");
      now.points.forEach((v, i) =>
        near(v, ref.points[i], label + " 坐标 " + i),
      );
    };
    const handle = sheet.querySelector(
      ".shape.selected + .transform-controls .grip",
    );
    const size = handle?.getBoundingClientRect().width;
    check(size > 0, "未选中测试文本框");
    for (const value of [40, 75, 150, 200, 400, 100, null]) {
      setCanvasZoom(value);
      await settle();
      checkCanvasFit();
      if (value)
        near(
          sheet.getBoundingClientRect().width,
          (width * value) / 100,
          "手动倍率",
        );
      compare(String(value));
      near(handle.getBoundingClientRect().width, size, "缩放控制点");
    }
    const thumb = get("pages").firstElementChild;
    const preview = thumb.querySelector(".sheet");
    near(
      preview.getBoundingClientRect().width,
      thumb.clientWidth,
      "缩略图实际宽度",
      1,
    );
    compare("缩略图", preview);
    startShow(state.deck, state.deck.slides, 0, get("footerSlideshow"), true);
    await settle();
    const stage = get("slideshowStage");
    const frame = get("slideshowFrame");
    // 避免舞台恰好等于文稿原始尺寸，令没有缩放的放映也能通过。
    for (const size of ["65%", ""]) {
      stage.style.width = size;
      await settle();
      const view = stage.getBoundingClientRect();
      const slide = frame.getBoundingClientRect();
      near(
        slide.width,
        Math.min(view.width, (view.height * width) / height),
        "放映适应窗口",
      );
      near(slide.x + slide.width / 2, view.x + view.width / 2, "放映水平居中");
      near(
        slide.y + slide.height / 2,
        view.y + view.height / 2,
        "放映垂直居中",
      );
      compare("放映", frame.firstElementChild);
    }
    get("slideshow").close();
    await settle();
    const center = () => {
      const v = area.getBoundingClientRect(),
        b = sheet.getBoundingClientRect();
      return [
        v.left + area.clientWidth / 2 - b.left,
        v.top + area.clientHeight / 2 - b.top,
      ];
    };
    for (const value of [null, 150]) {
      setCanvasZoom(value);
      await settle();
      const anchor = center();
      const before = sheet.getBoundingClientRect().width;
      setLivePaneResize(true);
      area.style.width =
        Math.floor(Math.min(before, area.clientWidth) * 0.72) + "px";
      await settle();
      checkCanvasFit();
      compare("拖动侧栏");
      const live = sheet.getBoundingClientRect().width;
      if (value) {
        near(live, before, "拖动改变手动倍率");
        center().forEach((p, i) => near(p, anchor[i], "中心偏移", 1));
      } else check(live < before, "适应窗口未更新");
      if (value) {
        const w = area.getBoundingClientRect().width;
        for (let i = 1; i <= 8; i++) {
          area.style.width = w - i + "px";
          await tick();
        }
        await settle();
        center().forEach((p, i) => near(p, anchor[i], "连续拖动中心偏移", 1));
      }
      setLivePaneResize(false);
      await settle();
      near(sheet.getBoundingClientRect().width, live, "松手跳动");
      compare("松手");
      area.style.width = "";
      await settle();
    }
    const samples = [];
    let last = await tick();
    for (let i = 0; i < 45; i++) {
      setCanvasZoom(100 + Math.round(55 * Math.sin(i * 0.22)));
      const now = await tick();
      if (i >= 5) samples.push(now - last);
      last = now;
    }
    setCanvasZoom(null);
    await settle();
    check(
      sheet === root.firstElementChild && state.rev === rev,
      "缩放重建画布或产生编辑",
    );
    compare("往返缩放");
    return { samples, rev };
  });
  const times = checkZoomFrames(result.samples);
  console.log("zoom frame ms", times);
  const cell = canvas.locator(".table-cell").first();
  await cell.click();
  await cell.locator("[data-inline-text]").press("Escape");
  const border = canvas
    .locator('[data-table-frame] [data-hint="移动表格"]')
    .first();
  const mouse = canvas.page().mouse;
  for (const value of [40, 150]) {
    await canvas.evaluate((_, zoom) => setCanvasZoom(zoom), value);
    await border.scrollIntoViewIfNeeded();
    const edge = await border.boundingBox();
    const before = await cell.boundingBox();
    assert.ok(Math.abs(edge.width - 7) < 0.5, "外框命中范围随倍率变化");
    const x = edge.x + 3,
      y = edge.y + edge.height * 0.35;
    await mouse.move(x, y);
    await mouse.down();
    try {
      await mouse.move(x + 24, y + 12);
      const moved = await cell.boundingBox();
      assert.ok(
        Math.abs(moved.x - before.x - 24) < 1 &&
          Math.abs(moved.y - before.y - 12) < 1,
        "表格拖动偏离鼠标",
      );
    } finally {
      await border.dispatchEvent("pointercancel");
      await mouse.up();
    }
  }
  await canvas.evaluate(() => setCanvasZoom(null));
  const shape = canvas
    .locator(".shape")
    .filter({ hasText: "汇报指标 0" })
    .first();
  await shape.press("F2");
  const input = canvas.locator("[data-inline-text]");
  await input.fill("未提交输入");
  await input.evaluate((el) => selectInlineText(el, 1, 3));
  const slider = frame.locator("#canvasZoom");
  const old = await slider.inputValue();
  const x = Number(old) > 100 ? 8 : (await slider.boundingBox()).width - 8;
  await slider.click({ position: { x, y: 6 } });
  assert.notEqual(await slider.inputValue(), old);
  await frame.locator("#zoomOptions").click();
  const percent = frame.locator("#zoomInput");
  await percent.fill("150");
  await percent.press("Enter");
  for (const id of [
    "footerInspector",
    "toggleThumbnails",
    "footerInspector",
    "toggleThumbnails",
  ]) {
    await frame.locator("#" + id).click();
    await canvas.evaluate(async () => {
      await Promise.all(
        [...document.querySelectorAll("[data-pptx-drawer]")].flatMap((panel) =>
          panel.getAnimations().map((a) => a.finished),
        ),
      );
    });
    assert.deepEqual(
      await canvas.evaluate(() => [
        shownCanvasZoom(),
        document.activeElement.hasAttribute("data-inline-text"),
        getSelection().toString(),
      ]),
      [150, true, "提交"],
    );
  }
  await input.evaluate(async (el) => {
    await new Promise((r) =>
      requestAnimationFrame(() => requestAnimationFrame(r)),
    );
    if (document.activeElement !== el || getSelection().toString() !== "提交")
      throw Error("缩放丢失选区");
    selectInlineText(el, 2, 2);
    el.dispatchEvent(
      new WheelEvent("wheel", {
        ctrlKey: true,
        deltaY: -120,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.deepEqual(
    await input.evaluate((el) => [
      el.textContent,
      document.activeElement === el,
      getSelection().anchorOffset,
      shownCanvasZoom(),
      state.rev,
    ]),
    ["未提交输入", true, 2, 160, result.rev],
  );
}

module.exports = { verifyZoom, checkZoomFrames };
