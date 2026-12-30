/* global state */
const assert = require("node:assert/strict");
const path = require("node:path");
module.exports = async ({ frame, page, work, digest, initial, cli }) => {
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.stack);
  });
  const at = (id) => frame.locator("#" + id);
  const shapes = frame.locator("#canvas .shape[data-object-id]");
  const tools = at("selectionTools");
  const panel = at("inspectorFrameForm");
  const button = (name) => tools.getByRole("button", { name, exact: true });
  const field = (name) => panel.getByLabel(name, { exact: true });
  await shapes.first().waitFor();
  const rev = () => at("canvas").evaluate(() => state.rev);
  const read = () => at("canvas").evaluate(() => state.deck.slides[0].shapes);
  const write = async (task) => {
    const before = await rev();
    await task();
    await at("canvas").evaluate(async (_, v) => {
      for (let i = 0; i < 100 && state.rev === v; i++)
        await new Promise(requestAnimationFrame);
    }, before);
    assert.equal(await rev(), before + 1, await at("notice").innerText());
  };
  const enter = async (name, value) =>
    write(async () => {
      await field(name).fill(value);
      await field(name).press("Enter");
    });
  const click = async (index, modifiers = []) =>
    shapes.nth(index).click({ position: { x: 10, y: 10 }, modifiers });
  await click(0);
  const choose = async (key, name, hex) => {
    const before = await rev();
    await button("选择" + name).click();
    assert.equal(await rev(), before);
    await write(() =>
      at("selection-" + key)
        .getByRole("button", { name: hex, exact: true })
        .first()
        .click(),
    );
  };
  // 改选中对象时保留邻居及缩略图，避免整页重绘和控制点重复。
  const peers = await at("canvas").evaluateHandle(() => [
    document.querySelectorAll("#canvas .shape[data-object-id]")[1],
    document.querySelectorAll("#pages .sheet [data-anim-shape]")[1],
    document.querySelector("#paintEditor select[data-shape-preset]"),
  ]);
  const stablePeers = async () => {
    assert.ok(
      await peers.evaluate((nodes) => nodes.every((node) => node?.isConnected)),
    );
    assert.equal(
      await frame
        .locator("#canvas .shape.selected + .transform-controls")
        .count(),
      1,
    );
  };
  const bold = frame.locator('[data-home-toggle="bold"]');
  const initialBold = await bold.getAttribute("aria-pressed");
  for (const pressed of [
    initialBold === "true" ? "false" : "true",
    initialBold,
  ]) {
    await write(() => bold.click());
    assert.equal(await bold.getAttribute("aria-pressed"), pressed);
    assert.equal((await read())[0].text, "Alpha0");
    await stablePeers();
  }
  // 连续切换文字高亮和字体颜色，不应丢失选区、重建整张幻灯片或写回原件。
  for (const [id, color] of [
    ["homeHighlight", "#FFFF00"],
    ["homeColor", "#0070C0"],
    ["homeHighlight", "#92D050"],
    ["homeColor", "#C00000"],
  ]) {
    await at(id).click();
    await write(() =>
      at(id + "Menu")
        .getByRole("group", { name: "标准色" })
        .getByRole("button", { name: color, exact: true })
        .click(),
    );
    assert.equal(
      await at(id).evaluate((el) =>
        el.style.getPropertyValue("--paint-preview").trim().toUpperCase(),
      ),
      color,
    );
    await stablePeers();
  }
  assert.equal(digest(), initial);
  await tools.screenshot({ path: path.join(work, "float.png") });
  await button("文字垂直对齐").click();
  await write(() =>
    at("selection-anchor").getByRole("button", { name: "顶端对齐" }).click(),
  );
  await choose("stroke", "边框颜色", "#C00000");
  assert.equal((await read())[0].geometry.line.toUpperCase(), "#C00000");
  assert.equal((await read())[0].geometry.lineWidth, 3);
  await stablePeers();
  await button("大小与位置").click();
  await panel.waitFor();
  await panel.screenshot({ path: path.join(work, "frame.png") });
  const start = await rev();
  await field("水平位置参照点").selectOption("0.5");
  assert.ok(Number(await field("水平位置（cm）").inputValue()) < 0);
  await field("水平位置参照点").selectOption("0");
  await field("角度（°）").fill("45");
  await field("角度（°）").press("Escape");
  assert.equal(await rev(), start);
  await panel.getByLabel("锁定纵横比").check();
  await enter("缩放宽度（%）", "130");
  await enter("缩放宽度（%）", "110");
  assert.equal(Math.round((await read())[0].h), 88);
  await stablePeers();
  await peers.dispose();
  await panel.getByLabel("锁定纵横比").uncheck();
  await click(1, ["Control"]);
  assert.equal(await field("宽度（cm）").inputValue(), "");
  const undo = () => write(() => page.keyboard.press("Control+z"));
  await choose("fill", "填充颜色", "#FFC000");
  const firstTwo = async () => (await read()).slice(0, 2);
  assert.ok(
    (await firstTwo()).every(
      (o) => o.geometry.fill.toUpperCase() === "#FFC000",
    ),
  );
  await undo();
  assert.ok(
    (await firstTwo()).every(
      (o) => o.geometry.fill.toUpperCase() !== "#FFC000",
    ),
  );
  await click(0);
  await click(1, ["Control"]);
  await button("大小与位置").click();
  await enter("宽度（cm）", "5");
  assert.ok(
    (await firstTwo()).every((o) => Math.abs(o.w - (5 * 96) / 2.54) < 0.01),
  );
  await click(2);
  await button("大小与位置").click();
  await enter("缩放宽度（%）", "105");
  await write(() => button("边框颜色").click());
  assert.ok(
    (await read())
      .slice(2, 4)
      .every((o) => o.geometry.line.toUpperCase() === "#C00000"),
  );
  const annotate = async () => {
    await at("selectionAnnotate").click();
    await at("note").fill("Test");
    await at("append").click();
    await at("note").waitFor({ state: "hidden" });
    return page.locator("#composer").inputValue();
  };
  assert.match(await annotate(), /组合 .*Alpha2.*Alpha3/);
  await click(1, ["Control"]);
  await button("大小与位置").click();
  const groupWidth = () =>
    at("canvas").evaluate(
      () => state.deck.slides[0].groups[0].transform.bounds[2],
    );
  const priorWidth = await groupWidth();
  await enter("宽度（cm）", "4");
  assert.equal(await groupWidth(), 4 * 360000);
  assert.ok(Math.abs((await read())[1].w - (4 * 96) / 2.54) < 0.01);
  await undo();
  assert.equal(await groupWidth(), priorWidth);
  assert.ok(Math.abs((await read())[1].w - (5 * 96) / 2.54) < 0.01);
  await click(2);
  await shapes.nth(2).dblclick();
  await frame.locator("[data-inline-text]").waitFor();
  await page.keyboard.press("Control+a");
  await button("字体颜色").waitFor();
  assert.equal(await button("填充颜色").count(), 0);
  assert.match(await annotate(), /选中文字「Alpha2」/);
  await shapes.nth(2).dblclick();
  await page.keyboard.press("Control+a");
  await choose("color", "字体颜色", "#FF0000");
  await write(() => button("文本高亮颜色").click());
  await page.keyboard.press("Escape");
  await shapes.nth(4).evaluate((n) => n.click());
  await button("边框颜色").waitFor();
  assert.equal(await button("填充颜色").count(), 0);
  await button("大小与位置").click();
  await enter("宽度（cm）", "6");
  assert.ok(Math.abs((await read())[4].w - (6 * 96) / 2.54) < 0.01);
  const cells = frame.locator("#canvas .table-cell");
  await cells.first().click();
  await cells.last().click({ modifiers: ["Shift"] });
  assert.match(await annotate(), /第1至2行，第1至2列.*First.*Last/);
  await at("tableFrameControls").waitFor({ state: "attached" });
  assert.equal(
    await at("tableFrameControls").getByLabel("角度（°）").count(),
    0,
  );
  // 表格之后框选空白区域不能再沿用单元格或组合批注。
  await at("region").evaluate((n) => n.click());
  const sheet = await frame.locator("#canvas .sheet").boundingBox();
  await page.mouse.move(
    sheet.x + sheet.width * 0.52,
    sheet.y + sheet.height * 0.6,
  );
  await page.mouse.down();
  await page.mouse.move(
    sheet.x + sheet.width * 0.63,
    sheet.y + sheet.height * 0.8,
    { steps: 5 },
  );
  await page.mouse.up();
  await frame.locator("[data-region-selection]").waitFor();
  await at("selectionAnnotate").waitFor();
  assert.equal(await tools.getByRole("button").count(), 1);
  assert.match(await annotate(), /区域/);
  const named = async (name) => {
    const shape = (await read()).find((item) => item.name === name);
    return frame.locator('#canvas [data-object-id="' + shape.id + '"]');
  };
  const picture = await named("Picture");
  await picture.click();
  await button("大小与位置").waitFor();
  assert.equal(await button("填充颜色").count(), 0);
  assert.match(
    await annotate(),
    new RegExp(
      (await picture.getAttribute("data-object-id")).split("#").pop() + " 原文",
    ),
  );
  await (await named("Borderless")).click();
  await button("填充颜色").waitFor();
  assert.equal(await button("边框颜色").count(), 0);
  await click(1, ["Control"]);
  await write(() => button("边框颜色").click());
  assert.equal((await read())[1].geometry.line.toUpperCase(), "#C00000");
  await click(1);
  await button("大小与位置").click();
  const dial = panel.locator(".frame-angle");
  await dial.scrollIntoViewIfNeeded();
  const box = await dial.boundingBox();
  await write(async () => {
    await page.keyboard.down("Shift");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width, box.y + box.height, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
  });
  assert.equal((await read())[1].rotation, 45);
  assert.equal(digest(), initial);
  await at("save").click();
  for (let i = 0; i < 100 && digest() === initial; i++)
    await page.waitForTimeout(45);
  assert.notEqual(digest(), initial);
  await page.locator("iframe").evaluate((node) => (node.width = "860"));
  await panel.waitFor();
  await panel.screenshot({ path: path.join(work, "narrow.png") });
  assert.ok(
    await panel.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  );
  const target = "/slide[1]/shape[1]";
  const shape = await cli("get", target);
  const recolor = () =>
    cli(
      "set",
      target,
      "--expect-version",
      String(shape.stroke_version ?? 0),
      "--prop",
      "lineColor=#007ACC",
    );
  await recolor();
  assert.equal(
    (await cli("get", target)).geometry.line.toUpperCase(),
    "#007ACC",
  );
  const after = digest();
  await assert.rejects(recolor());
  assert.equal(digest(), after);
  assert.deepEqual(errors, []);
};
