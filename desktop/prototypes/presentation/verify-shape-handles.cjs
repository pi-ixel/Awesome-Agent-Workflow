/* global shapeGalleryPresets, shapeHandlePresets, resolveHandleGuides, dragShapeHandle, state, cmd, receive, render, select, setCanvasZoom */
const assert = require("node:assert/strict");

module.exports = async function verifyShapeHandles(
  page,
  frame,
  digest,
  initial,
  sample,
) {
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const sheet = frame.locator("#canvas .sheet");
  await sheet.waitFor();
  // 用 Rust 实际下发的预设和调整点顺序检查覆盖范围。
  const catalog = await sheet.evaluate(() => {
    let presets = 0,
      handles = 0;
    const seen = new Set();
    for (const [kind, route, connector, presetScale] of Object.values(
      shapeGalleryPresets,
    )) {
      if (seen.has(kind) || connector || !route?.length) continue;
      seen.add(kind);
      presets++;
      const geometry = { kind, route, presetScale },
        w = 240,
        h = 116;
      const at = resolveHandleGuides(geometry, route, w, h);
      const covered = new Set();
      for (const handle of shapeHandlePresets[kind].handles) {
        const [x, y, axes] = handle;
        handles++;
        if (![at(x), at(y)].every(Number.isFinite))
          throw Error("手柄坐标无效 " + kind);
        const drag = dragShapeHandle({ geometry, w, h }, handle);
        const a = drag(31, 23),
          b = drag(-19, -17);
        for (const [, index, min, max] of axes) {
          if (
            ![at(min), at(max), a[index], b[index]].every(Number.isFinite) ||
            a[index] === b[index]
          )
            throw Error("调整点不可拖动 " + kind + "/" + index);
          covered.add(index);
        }
        for (const next of [drag(1e5, 1e5), drag(-1e5, -1e5)]) {
          const bound = resolveHandleGuides(geometry, next, w, h);
          for (const [, index, min, max] of axes) {
            const units = Math.round(next[index] * 100000);
            if (!(units >= bound(min) && units <= bound(max)))
              throw Error("拖动越界 " + kind + "/" + index);
          }
        }
      }
      if (covered.size !== route.length) throw Error("缺少调整点 " + kind);
    }
    return { presets, handles };
  });
  assert.ok(catalog.presets >= 114);
  const controls = frame.locator(
    "#canvas .shape.selected + .transform-controls",
  );
  const yellow = controls.locator(".shape-adjustment");
  const insert = async (kind, count, zoom = 75) => {
    await sheet.evaluate(
      async (_, { kind, zoom }) => {
        const { width, height } = state.deck;
        const result = await cmd({
          op: "insertShape",
          path: "/slide[1]",
          version: state.orderVersion,
          geometry: kind,
          drag: [
            width / 2 - 120,
            height / 2 - 60,
            width / 2 + 120,
            height / 2 + 60,
          ],
        });
        receive(result);
        render();
        select(
          state.deck.slides[0].shapes.find(
            (s) => s.id === result.insertedObject,
          ),
        );
        setCanvasZoom(zoom);
      },
      { kind, zoom },
    );
    await controls.waitFor();
    assert.equal(await yellow.count(), count);
  };
  const read = () =>
    sheet.evaluate(() => {
      const last = state.deck.slides[0].shapes.at(-1);
      const {
        x,
        y,
        w,
        h,
        rotation,
        geometry: { route },
      } = last;
      const scale =
        document.querySelector("#canvas .sheet").getBoundingClientRect().width /
        state.deck.width;
      return { x, y, w, h, rotation, route, scale, rev: state.rev };
    });
  const center = async (target) => {
    const b = await target.boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const close = (value, expected, tolerance = 0.001) =>
    assert.ok(Math.abs(value - expected) < tolerance, value + " ≠ " + expected);
  const drag = async (grip, dx, dy, keys = [], cancel = false) => {
    const before = await read();
    await grip.scrollIntoViewIfNeeded();
    const hit = await grip.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return (
        document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        ) === node
      );
    });
    assert.ok(hit, "手柄被遮住 " + (await grip.getAttribute("class")));
    const [x, y] = await center(grip);
    for (const key of keys) await page.keyboard.down(key);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx * before.scale, y + dy * before.scale, {
      steps: 6,
    });
    assert.deepEqual(errors, []);
    assert.ok(
      await grip.evaluate((node) => node.hasPointerCapture(1)),
      "手柄未捕获鼠标",
    );
    assert.equal((await read()).rev, before.rev);
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    for (const key of keys) await page.keyboard.up(key);
    if (cancel) return assert.deepEqual(await read(), before);
    await sheet.evaluate(
      (_, rev) =>
        new Promise((resolve, reject) => {
          const start = performance.now();
          function check() {
            if (state.rev > rev) resolve();
            else if (performance.now() - start > 3000)
              reject(
                Error(
                  "拖动未提交 " + document.querySelector("#notice").textContent,
                ),
              );
            else requestAnimationFrame(check);
          }
          check();
        }),
      before.rev,
    );
    const after = await read();
    assert.equal(after.rev, before.rev + 1);
    return after;
  };
  await insert("roundRect", 1, 50);
  assert.equal(
    await controls.locator(".grip:not(.rotate,.shape-adjustment)").count(),
    8,
  );
  const rotate = controls.locator(".rotate");
  assert.ok(
    (await center(rotate))[1] < (await center(controls.locator(".n")))[1],
  );
  const original = await read();
  await drag(yellow, 27, 0, [], true);
  const radius = await drag(yellow, 100, 0);
  assert.deepEqual(radius.route, [0.5]);
  await frame.locator("#undo").click();
  await frame.locator("#redo:enabled").waitFor();
  assert.deepEqual((await read()).route, original.route);
  await frame.locator("#redo").click();
  await frame.locator("#redo:disabled").waitFor();
  assert.deepEqual((await read()).route, radius.route);
  await drag(rotate, 70, 25, [], true);
  const turned = await drag(rotate, 70, 25, ["Shift"]);
  assert.equal(turned.rotation, 45);
  const corner = controls.locator(".se");
  await drag(corner, 16, 45, ["Control", "Shift"], true);
  const scaled = await drag(corner, 16, 45, ["Control", "Shift"]);
  close(scaled.w / scaled.h, 2);
  assert.ok(scaled.w > original.w);
  close(scaled.x + scaled.w / 2, original.x + original.w / 2);
  close(scaled.y + scaled.h / 2, original.y + original.h / 2);
  const smaller = await drag(yellow, -21, -21);
  close(smaller.route[0], 0.5 - Math.hypot(21, 21) / scaled.h, 0.015);
  const wider = await drag(controls.locator(".e"), 14, 14, ["Control"]);
  close(wider.w, scaled.w + 2 * Math.hypot(14, 14), 1);
  close(wider.h, scaled.h);
  close(wider.x + wider.w / 2, scaled.x + scaled.w / 2);
  close(wider.y, scaled.y);
  const fixed = await center(controls.locator(".nw"));
  const proportional = await drag(corner, -8, -35, ["Shift"]);
  close(proportional.w / proportional.h, wider.w / wider.h);
  const opposite = await center(controls.locator(".nw"));
  fixed.forEach((coordinate, axis) => close(coordinate, opposite[axis], 0.1));
  await insert("leftRightArrow", 2, 100);
  const arrow = await drag(yellow.first(), 0, -45);
  assert.deepEqual(arrow.route, [1, 0.5]);
  assert.deepEqual((await drag(yellow.last(), 90, 0)).route, [1, 1]);
  await insert("star5", 1);
  assert.deepEqual((await drag(yellow, 0, 60)).route, [0]);
  await insert("wedgeRoundRectCallout", 2);
  const tip = await drag(yellow.first(), 60, -30);
  close(tip.route[0], -0.20833 + 0.25, 0.01);
  close(tip.route[1], 0.625 - 0.25, 0.01);
  close(tip.route[2], 0.16667);
  await insert("callout3", 4);
  const callout = await read();
  const moved = await drag(yellow.nth(2), 24, 24);
  close(moved.route[4], callout.route[4] + 0.2, 0.01);
  close(moved.route[5], callout.route[5] + 0.1, 0.01);
  await insert("arc", 2, 100);
  await drag(controls.locator(".n"), 0, -25, [], true);
  await drag(controls.locator(".e"), 32, 0, [], true);
  const arc = await drag(yellow.first(), -120, 60);
  close(arc.route[0], 108, 0.5);
  assert.equal(arc.route[1], 0);
  assert.equal(digest(), initial);
  await frame.locator("#save").click();
  await frame.locator("#save:disabled").waitFor();
  assert.notEqual(digest(), initial);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      ...catalog,
      sample,
      zoom: [50, 75, 100],
      rotation: turned.rotation,
      arc: arc.route,
    }),
  );
};
