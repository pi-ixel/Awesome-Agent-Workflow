/* global state */
const assert = require("node:assert/strict");
const path = require("node:path");
module.exports = async ({ frame, page, work, digest, initial, cli }) => {
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const canvas = frame.locator("#canvas .sheet");
  const shapes = canvas.locator(".shape[data-object-id]");
  const panel = frame.locator("#inspector");
  const shot = () => panel.screenshot({ path: path.join(work, "effects.png") });
  const effect = (key, scope = "shape") =>
    panel.locator(
      '[data-object-effects="' + scope + '"] [data-effect="' + key + '"]',
    );
  const rev = () => canvas.evaluate(() => state.rev);
  const commit = async (execute) => {
    const start = await rev();
    await execute();
    await frame.locator("body").evaluate(async (_, start) => {
      for (let i = 0; i < 120 && state.rev === start; i++)
        await new Promise(requestAnimationFrame);
    }, start);
    assert.equal(
      await rev(),
      start + 1,
      await frame.locator("#notice").innerText(),
    );
  };
  const frames = [];
  await canvas.waitFor();
  await shapes.first().evaluate((node) => node.click());
  await frame.locator("#footerInspector").click();
  await panel.locator('[data-inspector-panel="effects"]').click();
  const shadow = effect("shadow");
  await shadow.waitFor();
  const preview = shadow.locator(".effect-gallery button").first();
  const filter = () => shapes.first().evaluate((node) => node.style.filter);
  const base = await filter(),
    start = await rev();
  await preview.hover();
  await page.waitForTimeout(100);
  assert.notEqual(await filter(), base);
  await shadow.locator("summary").hover();
  assert.equal(await filter(), base);
  assert.equal(await rev(), start);
  assert.ok(
    await shadow.evaluate(
      (node) =>
        Math.abs(
          node.clientWidth -
            node.querySelector(".inspector-paint-controls").clientWidth,
        ) < 2,
    ),
  );
  await shot();
  const slider = shadow.locator("input[type=range]").nth(1);
  const box = await slider.boundingBox();
  await commit(async () => {
    const canvasNode = await canvas.elementHandle();
    await page.mouse.move(box.x + 8, box.y + box.height / 2);
    await canvas.evaluate((node) => {
      const samples = [];
      const tick = (time) => {
        samples.push(time);
        node.animationFrame = requestAnimationFrame(tick);
      };
      node.samples = samples;
      node.animationFrame = requestAnimationFrame(tick);
    });
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, {
      steps: 24,
    });
    assert.equal(await rev(), start);
    assert.ok(await canvasNode.evaluate((n) => n.isConnected));
    frames.push(
      ...(await canvas.evaluate((node) => {
        cancelAnimationFrame(node.animationFrame);
        return node.samples.slice(1).map((time, i) => time - node.samples[i]);
      })),
    );
    await page.mouse.up();
  });
  assert.notEqual(await filter(), base);
  await commit(() => frame.locator("#undo").click());
  assert.equal(await filter(), base);
  await commit(() => frame.locator("#redo").click());
  assert.notEqual(await filter(), base);
  for (const key of [
    "glow",
    "reflection",
    "softEdge",
    "format3d",
    "rotation3d",
  ]) {
    const section = effect(key);
    await section.locator("summary").click();
    await commit(() =>
      section.locator(".effect-gallery button").nth(1).click(),
    );
  }
  await panel.locator('[data-inspector-kind="text"]').click();
  await commit(() =>
    effect("fill", "text").locator(".effect-gallery button").nth(1).click(),
  );
  await panel.locator('[data-inspector-kind="shape"]').click();
  await panel.locator('[data-inspector-panel="effects"]').click();
  const pick = async (i, ctrlKey = false) =>
    shapes
      .nth(i)
      .evaluate(
        (n, ctrlKey) =>
          n.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey })),
        ctrlKey,
      );
  await pick(1, true);
  assert.equal(
    await shadow.locator("input[data-param=blur]").getAttribute("placeholder"),
    "混合",
  );
  await commit(() =>
    effect("glow").locator(".effect-gallery button").nth(3).click(),
  );
  assert.equal(
    await canvas.evaluate(() =>
      state.deck.slides[page].shapes
        .slice(0, 2)
        .every((s) => s.effects.shape.glow.color === "#FFC000"),
    ),
    true,
  );
  await commit(() => frame.locator("#undo").click());
  assert.equal(
    await canvas.evaluate(
      () => state.deck.slides[page].shapes[1].effects?.shape?.glow,
    ),
    undefined,
  );
  await pick(2);
  assert.equal(await effect("format3d").count(), 0);
  await commit(() =>
    effect("glow").locator(".effect-gallery button").nth(2).click(),
  );
  await commit(() => effect("glow").locator("button.effect-reset").click());
  await pick(4);
  await commit(() =>
    effect("glow").locator(".effect-gallery button").nth(2).click(),
  );
  await commit(() =>
    panel.getByRole("button", { name: "重置全部形状效果" }).click(),
  );
  assert.equal(digest(), initial);
  await frame.locator("#save").click();
  for (let i = 0; i < 100 && digest() === initial; i++)
    await page.waitForTimeout(45);
  assert.deepEqual(errors, []);
  assert.notEqual(
    digest(),
    initial,
    await frame.locator("#notice").innerText(),
  );
  // UI 保存后用 Agent 的真实 CLI 路径改第二个形状。过期写入不能覆盖已写回的效果。
  const target = "/slide[1]/shape[2]";
  const shape = await cli("get", target);
  const before = digest();
  const glow = (radius) =>
    cli("set", target, "--expect-version", String(shape.effects_version ?? 0),
      "--prop", 'effects={"shape":{"glow":{"radius":' + radius + ',"color":"#007ACC"}}}');
  await glow(6);
  const after = digest();
  assert.notEqual(after, before);
  const updated = await cli("get", target);
  assert.equal(updated.effects.shape.glow.radius, 6);
  assert.ok(updated.effects_version > (shape.effects_version ?? 0));
  await assert.rejects(glow(8));
  assert.equal(digest(), after);
  frames.sort((a, b) => a - b);
  assert.ok(frames.length);
  return {
    frames: frames.length,
    p95: frames[Math.ceil(frames.length * 0.95) - 1],
    max: frames.at(-1),
  };
};
