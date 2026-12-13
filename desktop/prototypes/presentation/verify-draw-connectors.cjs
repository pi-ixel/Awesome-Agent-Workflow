/* global state */
const assert = require("node:assert/strict");

module.exports = async function verifyDrawConnectors(
  page,
  frame,
  digest,
  initial,
  sample,
  work,
) {
  // PowerPoint fixture: an unrotated rectangle and ellipse, in that order.
  page.setDefaultTimeout(10000);
  await frame.locator("#canvas .sheet").waitFor();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shapes = frame.locator("#canvas .shape");
  const left = await shapes.nth(0).boundingBox();
  const right = await shapes.nth(1).boundingBox();
  const menu = frame.locator("#homeShapeChoices");
  const tool = frame.locator('[popovertarget="homeShapeMenu"]:visible').first();
  const chooseShape = async (kind, lock = false) => {
    if (!(await tool.count()))
      await frame
        .locator('[popovertarget="homeInsertMenu"]:visible')
        .first()
        .click();
    await tool.click();
    if (
      kind === "elbow3-end" &&
      !(await menu.locator("[data-recent]").count())
    ) {
      await menu.locator("section").first().waitFor();
      const keys = await menu
        .locator("section")
        .first()
        .locator("button")
        .evaluateAll((items) =>
          items.slice(0, 9).map((b) => b.dataset.optionValue),
        );
      assert.deepEqual(
        keys,
        ["line", "elbow3", "curve3"].flatMap((k) => [
          k,
          k + "-end",
          k + "-both",
        ]),
      );
      await menu.screenshot({
        path: require("node:path").join(work, "gallery.png"),
      });
    }
    const item = menu.locator(
      "section:not([data-recent]) [data-option-value='" + kind + "']",
    );
    await item.click({ button: lock ? "right" : "left" });
    if (lock) await frame.getByText("锁定绘图模式", { exact: true }).click();
    await frame.locator("#canvas .object-placement").waitFor();
  };
  const dots = frame.locator("#canvas .connection-port");
  const at = (box, fraction) => [
    box.x + box.width * fraction,
    box.y + box.height / 2,
  ];
  const drag = async (a, b) => {
    await page.mouse.move(...a);
    await page.mouse.down();
    await page.mouse.move(...b, { steps: 6 });
    await page.mouse.up();
  };
  if ((await shapes.count()) === 500) {
    await chooseShape("line");
    const layer = frame.locator(".object-placement");
    const box = await layer.boundingBox();
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    const stats = await layer.evaluate(async (node) => {
      const times = [], costs = [];
      const rect = node.getBoundingClientRect();
      const pointerId = 1;
      if (!node.hasPointerCapture(pointerId)) throw new Error("未捕获鼠标");
      for (let i = 0; i <= 180; i++) {
        times.push(await new Promise(resolve => requestAnimationFrame(resolve)));
        const start = performance.now();
        node.dispatchEvent(new PointerEvent("pointermove", {
          pointerId, buttons: 1, clientX: rect.left + rect.width * (i % 60) / 60,
          clientY: rect.top + rect.height * (i % 49) / 49,
        }));
        costs.push(performance.now() - start);
      }
      const intervals = times.slice(1).map((t,i) => t-times[i]);
      const p95 = xs => xs.sort((a,b) => a-b)[Math.floor(xs.length*0.95)];
      return { frameP95: p95(intervals), handlerP95: p95(costs), max: Math.max(...intervals) };
    });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    console.log("500 shapes", stats);
    assert.deepEqual(errors, []);
    assert.equal(digest(), initial);
    return;
  }
  await page.mouse.move(...at(left, 1));
  assert.equal(await dots.count(), 0);
  await chooseShape("elbow3-end");
  await page.mouse.move(...at(left, 1));
  assert.equal(await dots.count(), 4);
  await page.mouse.down();
  await page.mouse.move(...at(right, 0), { steps: 12 });
  assert.equal(await dots.count(), 8);
  assert.ok(
    await frame.locator(".object-placement path").getAttribute("marker-end"),
  );
  // WebView2 captures can reset the viewport and interrupt a live pointer capture.
  await frame.locator(".connection-port[data-active]").waitFor();
  assert.equal(await dots.count(), 8);
  await page.mouse.up();
  await shapes
    .nth(2)
    .waitFor()
    .catch(async (error) => {
      console.error(await frame.locator("#notice").textContent());
      throw error;
    });
  const readLine = () =>
    shapes
      .first()
      .evaluate(() => state.deck.slides[page].shapes.find((s) => s.endpoints));
  const line = await readLine();
  assert.ok(line.connections.every(Boolean));
  assert.equal(line.geometry.arrows[1].kind, "triangle");
  assert.equal(await dots.count(), 0);
  const end = frame
    .locator(".connector-controls:visible")
    .getByRole("button", { name: "终点" });
  const freePoint = [right.x - 65, right.y - 40];
  const originalHandle = await end.elementHandle();
  await drag(at(await end.boundingBox(), 0.5), freePoint);
  await originalHandle.waitForElementState("hidden");
  await frame
    .locator(
      '.connector-controls:visible [aria-label="终点"]:not([data-connected])',
    )
    .waitFor();
  assert.equal((await readLine()).connections[1], null);
  const freeHandle = await end.elementHandle();
  await drag(freePoint, at(right, 0));
  await freeHandle.waitForElementState("hidden");
  await frame
    .locator('.connector-controls:visible [aria-label="终点"][data-connected]')
    .waitFor();
  assert.deepEqual((await readLine()).connections, line.connections);
  await chooseShape("line-both");
  await drag(at(left, 0), [left.x + 30, left.y + left.height + 80]);
  await shapes.nth(3).waitFor();
  const free = await shapes
    .first()
    .evaluate(() => state.deck.slides[page].shapes.at(-1));
  assert.ok(free.connections[0] && !free.connections[1]);
  assert.ok(free.geometry.arrows.every((a) => a.kind === "triangle"));
  await chooseShape("rect", true);
  await frame
    .locator(".object-placement")
    .click({ position: { x: 30, y: 30 } });
  await shapes.nth(4).waitFor();
  await frame.locator(".object-placement").waitFor();
  await page.keyboard.down("Shift");
  const box = await frame.locator(".object-placement").boundingBox();
  await drag([box.x + box.width - 20, box.y + 40],
    [box.x + box.width - 10, box.y + 150]);
  await page.keyboard.up("Shift");
  await shapes.nth(5).waitFor();
  await page.keyboard.press("Escape");
  await frame.locator(".object-placement").waitFor({ state: "hidden" });
  const square = await shapes
    .first()
    .evaluate(() => state.deck.slides[page].shapes.at(-1));
  const width = await shapes.first().evaluate(() => state.deck.width);
  assert.ok(square.w > 0 && square.x + square.w <= width + 0.001);
  assert.ok(Math.abs(square.w - square.h) < 0.1);
  await tool.click();
  assert.equal(await menu.locator("[data-recent] button").count(), 3);
  await page.keyboard.press("Escape");
  let count = 6;
  for (const kind of ["line", "elbow3", "curve3"]) {
    for (const variant of ["", "-end", "-both"]) {
      await chooseShape(kind + variant);
      await drag(at(left, 1), at(right, 0));
      await shapes.nth(count++).waitFor();
      const created = await shapes
        .first()
        .evaluate(() => state.deck.slides[page].shapes.at(-1));
      assert.equal(created.geometry.kind, kind);
      assert.ok(created.connections.every(Boolean));
      assert.deepEqual(
        (created.geometry.arrows || []).filter((a) => a.kind === "triangle")
          .length,
        variant === "" ? 0 : variant === "-both" ? 2 : 1,
      );
    }
  }
  assert.equal(digest(), initial);
  await frame.locator("#save").click();
  await frame.locator("#save:disabled").waitFor();
  assert.notEqual(digest(), initial);
  assert.deepEqual(errors, []);
  console.log("connector roundtrip", sample);
};
