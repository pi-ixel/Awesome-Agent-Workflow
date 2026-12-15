/* global state */
const assert = require("node:assert/strict");
const path = require("node:path");

// 使用 verify-table-panels.ps1 生成的 merged.pptx，第一行前两格已合并。
module.exports = async ({ frame, page, work, digest, initial }) => {
  page.setDefaultTimeout(6000);
  const failures = [];
  page.on("pageerror", (e) => {
    failures.push(e.message);
    console.error(e.message);
  });
  const panel = frame.locator("#tableEditor");
  const inspector = frame.locator("#inspector");
  const cells = frame.locator("#canvas .table-cell");
  const body = frame.locator("body");
  const table = () => body.evaluate(() => state.deck.slides[0].tables[0]);
  const rev = () => body.evaluate(() => state.rev);
  const commit = async (execute) => {
    const start = await rev();
    await execute();
    await body.evaluate(async (_, start) => {
      for (let i = 0; i < 200 && state.rev === start; i++)
        await new Promise(requestAnimationFrame);
    }, start);
    assert.equal(
      await rev(),
      start + 1,
      await frame.locator("#notice").innerText(),
    );
  };
  const range = async () => {
    await cells.first().click();
    if (await cells.first().locator("[data-inline-text]").count())
      await page.keyboard.press("Escape");
    await cells
      .locator('xpath=self::*[contains(@data-object-id,"/cell[2,2]")]')
      .click({ modifiers: ["Shift"] });
    assert.equal(
      await frame.locator("#canvas .table-cell.selected").count(),
      3,
    );
  };
  const fills = async () =>
    (await table()).rows.flat().map((c) => c.cell.fill_style);
  const pictures = async () =>
    (await table()).rows
      .flat()
      .flatMap((c, i) => (c.cell.fill_picture ? [i] : []));
  await cells.first().waitFor();
  assert.equal(await cells.count(), 8);
  const image = await cells.first().screenshot();
  await range();
  if (!(await panel.isVisible()))
    await frame.locator("#footerInspector").click();
  await panel.waitFor();
  assert.equal(
    await inspector.locator("h2:visible").first().innerText(),
    "设置形状格式",
  );
  assert.deepEqual(
    await inspector.locator("[data-inspector-kind]:visible").allInnerTexts(),
    ["形状", "文本"],
  );
  assert.deepEqual(
    await inspector.locator("[data-inspector-panel]:visible").allInnerTexts(),
    ["填充与边框", "大小与位置"],
  );
  const groups = panel.locator(":scope > details[open] > summary");
  assert.deepEqual(await groups.allInnerTexts(), ["填充", "边框"]);
  const borders = panel.locator(".table-border-choices button");
  assert.equal(await borders.count(), 12);
  assert.equal(await borders.locator("svg").count(), 12);
  assert.equal(
    await borders.evaluateAll(
      (items) => new Set(items.map((b) => b.offsetTop)).size,
    ),
    3,
  );
  await groups.first().click();
  assert.equal(await groups.count(), 1);
  await panel.getByText("填充", { exact: true }).first().click();
  await commit(() => panel.getByRole("radio", { name: "无填充" }).click());
  for (const i of [0, 3, 4]) assert.ok(!(await fills())[i]?.color);
  await commit(() => panel.getByRole("radio", { name: "纯色填充" }).click());
  await panel.getByRole("button", { name: "填充颜色", exact: true }).click();
  const swatch = panel
    .locator(".home-tone-menu:popover-open .home-color-grid button")
    .nth(4);
  const color = await swatch.getAttribute("aria-label");
  await commit(() => swatch.click());
  for (const i of [0, 3, 4])
    assert.equal((await fills())[i].color.toUpperCase(), color);
  await commit(() => panel.getByRole("slider").press("ArrowRight"));
  for (const i of [0, 3, 4]) assert.ok((await fills())[i].opacity < 1);
  await inspector.screenshot({ path: path.join(work, "table-fill.png") });
  await commit(() => panel.getByRole("radio", { name: "渐变填充" }).click());
  for (const i of [0, 3, 4]) assert.ok((await fills())[i].gradient);
  await commit(() =>
    panel.getByRole("button", { name: "图案填充", exact: true }).click(),
  );
  for (const i of [0, 3, 4]) assert.equal((await fills())[i].preset, "pct25");
  const before = await fills();
  await commit(async () => {
    const chooser = page.waitForEvent("filechooser");
    await panel.getByRole("radio", { name: "图片填充" }).click();
    await (
      await chooser
    ).setFiles({ name: "cell.png", mimeType: "image/png", buffer: image });
  });
  assert.deepEqual(await pictures(), [0, 3, 4]);
  assert.equal(
    await frame.locator("#canvas [data-cell-picture-fill]").count(),
    3,
  );
  assert.equal(await frame.locator("#canvas .table-cell.selected").count(), 3);
  await commit(() => page.keyboard.press("Control+z"));
  assert.deepEqual(await pictures(), []);
  assert.deepEqual(await fills(), before);
  await range();
  await commit(() => panel.locator('[data-border-kind="all"]').click());
  await panel
    .getByRole("button", { name: "选择边框颜色", exact: true })
    .click();
  const borderSwatch = panel
    .locator(".home-tone-menu:popover-open .home-color-grid button")
    .nth(5);
  const borderColor = await borderSwatch.getAttribute("aria-label");
  await commit(() => borderSwatch.click());
  const appliedColor = await panel
    .getByRole("button", { name: "边框颜色", exact: true })
    .evaluate((b) => getComputedStyle(b).backgroundColor);
  const rgb = borderColor
    .slice(1)
    .match(/../g)
    .map((pair) => parseInt(pair, 16));
  assert.equal(appliedColor, "rgb(" + rgb.join(", ") + ")");
  const rows = (await table()).rows;
  for (const [r, c] of [
    [0, 0],
    [1, 0],
    [1, 1],
  ])
    assert.equal(
      rows[r][c].cell.border_colors.top[0].toUpperCase(),
      borderColor,
    );
  await inspector.getByRole("button", { name: "大小与位置" }).click();
  const fields = inspector.locator("#tableFrameControls");
  await fields.getByRole("checkbox").check();
  const set = async (label, value) => {
    const input = fields.getByLabel(label + "（厘米）");
    await input.click();
    await input.fill(value);
    assert.equal(await input.inputValue(), value);
    await commit(() => input.press("Enter"));
  };
  const [, , w, h] = (await table()).bounds;
  await set("宽度", "18");
  const [, , w2, h2] = (await table()).bounds;
  assert.ok(Math.abs((w2 * 2.54) / 96 - 18) < 0.001);
  assert.ok(Math.abs(w / h - w2 / h2) < 0.001);
  await inspector.screenshot({ path: path.join(work, "table-frame.png") });
  await fields.getByRole("checkbox").uncheck();
  await set("高度", "6");
  const [, , w3, h3] = (await table()).bounds;
  assert.equal(w3, w2);
  assert.ok(Math.abs((h3 * 2.54) / 96 - 6) < 0.001);
  await set("水平位置", "-0.5");
  await set("垂直位置", "1.5");
  const [x, y] = (await table()).bounds;
  assert.ok(
    Math.abs((x * 2.54) / 96 + 0.5) < 0.001 &&
      Math.abs((y * 2.54) / 96 - 1.5) < 0.001,
  );
  assert.deepEqual(failures, []);
  assert.equal(digest(), initial);
};
