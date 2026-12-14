/* global state */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ frame, page, work, digest, initial, fixture }) => {
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const body = frame.locator("body");
  const cells = frame.locator("#canvas .table-cell");
  const bar = frame.locator("#tableDesignTools");
  const strip = bar.locator(".table-gallery-strip");
  const menu = bar.locator("#tableStylesMenu");
  const more = bar.getByRole("button", { name: "表格样式", exact: true });
  const rev = () => body.evaluate(() => state.rev);
  const table = () => body.evaluate(() => state.deck.slides[0].tables[0]);
  const wait = async (condition) => {
    for (let i = 0; i < 160; ++i) {
      if (await condition()) return;
      await body.evaluate(() => new Promise(requestAnimationFrame));
    }
    assert.fail(
      JSON.stringify({
        errors,
        notice: await frame.locator("#notice").textContent(),
      }),
    );
  };
  const commit = async (action) => {
    const previous = await rev();
    await action();
    await wait(async () => (await rev()) > previous);
    assert.equal(await rev(), previous + 1);
  };
  const compare = async (index) => {
    const shot = await frame.locator("#canvas > .sheet").screenshot();
    fs.writeFileSync(path.join(work, "style-" + index + ".png"), shot);
    const ref = fs.readFileSync(
      path.join(path.dirname(fixture), "ref-" + index + ".png"),
    );
    const pixels = await page.evaluate(
      async (images) => {
        return Promise.all(
          images.map(async (src) => {
            const image = new Image();
            image.src = "data:image/png;base64," + src;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = 960;
            canvas.height = 540;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(image, 0, 0, 960, 540);
            // 第一格可能带有选区蒙层，取第二列避开文字和选区。
            return [100, 160, 220, 280].map((y) => [
              ...ctx.getImageData(330, y, 1, 1).data,
            ]);
          }),
        );
      },
      [shot.toString("base64"), ref.toString("base64")],
    );
    const delta = Math.max(
      ...pixels[0].flat().map((n, i) => Math.abs(n - pixels[1].flat()[i])),
    );
    console.log({ index, delta, samples: JSON.stringify(pixels) });
    assert.ok(delta <= 8, "PowerPoint 与编辑器的逐行底色偏差过大");
  };
  await cells.first().waitFor();
  await compare(2);
  await cells.first().click();
  if (await cells.locator("[data-inline-text]").count())
    await page.keyboard.press("Escape");
  await frame.locator('[data-tools="tableDesignTools"]').click();
  const original = await rev();
  const visible = await strip.locator("button:visible").count();
  assert.ok(visible >= 3 && visible <= 5, "顶栏应显示 3 至 5 个样式");
  const pressed = strip.locator("[aria-pressed=true]");
  assert.equal(await pressed.count(), 1);
  const sampleSize = await pressed.locator("canvas").boundingBox();
  assert.ok(
    Math.abs(sampleSize.width - 66) <= 1 &&
      Math.abs(sampleSize.height - 36) <= 1,
  );
  const first = await cells.first().elementHandle();
  await strip.locator("[data-style-id]").first().hover();
  const preview = frame.locator("#canvas [data-table-preview]");
  await preview.first().waitFor();
  assert.equal(await preview.count(), 16);
  assert.equal(
    await frame.locator("#canvas [data-table-background]").count(),
    0,
  );
  assert.equal(
    await preview.nth(4).evaluate((n) => getComputedStyle(n).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await more.hover();
  assert.equal(await preview.count(), 0);
  assert.ok(await first.evaluate((n) => n.isConnected), "移出应恢复原节点");
  await first.dispose();
  assert.equal(await rev(), original);
  await more.click();
  const buttons = menu.locator("[data-style-id]");
  assert.equal(await buttons.count(), 74);
  assert.equal(await menu.locator(":scope > div").count(), 11);
  await wait(() =>
    buttons.evaluateAll((nodes) =>
      nodes.every((n) => {
        const canvas = n.querySelector("canvas");
        const data = canvas.getContext("2d").getImageData(0, 0, 132, 72).data;
        return data.some((value, index) => index % 4 === 3 && value);
      }),
    ),
  );
  const hashes = await buttons.evaluateAll((nodes) =>
    nodes.map((n) => n.querySelector("canvas").toDataURL()),
  );
  assert.notEqual(hashes[0], hashes[7], "无样式两种边框必须可辨");
  assert.equal(
    new Set(hashes.slice(8, 14)).size,
    6,
    "主题样式 2 应区分六个强调色",
  );
  const refs = hashes.map((_, i) =>
    fs
      .readFileSync(path.join(path.dirname(fixture), "ref-" + (i + 1) + ".png"))
      .toString("base64"),
  );
  const names = await buttons.evaluateAll((nodes) =>
    nodes.map((n) => n.ariaLabel),
  );
  const checks = await page.evaluate(
    async ({ hashes, names, refs }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 960;
      canvas.height = 540;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const results = [];
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = 132;
      thumbCanvas.height = 72;
      const thumb = thumbCanvas.getContext("2d", { willReadFrequently: true });
      for (const [i, name] of names.entries()) {
        const image = new Image();
        image.src = "data:image/png;base64," + refs[i];
        await image.decode();
        ctx.drawImage(image, 0, 0);
        image.src = hashes[i];
        await image.decode();
        thumb.drawImage(image, 0, 0);
        let delta = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 4; col++) {
            const native = ctx.getImageData(
              185 + 150 * col,
              76 + 60 * row,
              1,
              1,
            ).data;
            const actual = thumb.getImageData(
              28 + 32 * col,
              6 + 17 * row,
              1,
              1,
            ).data;
            delta = Math.max(
              delta,
              ...[0, 1, 2].map((c) => Math.abs(native[c] - actual[c])),
            );
          }
        }
        results.push({ name, delta });
      }
      return results;
    },
    { hashes, names, refs },
  );
  console.log({
    styles: checks.length,
    maxDelta: Math.max(...checks.map((c) => c.delta)),
  });
  assert.deepEqual(
    checks.filter((c) => c.delta > 8),
    [],
    "整表缩略图逐格颜色与 PowerPoint 不符",
  );
  await page.screenshot({ path: path.join(work, "gallery.png") });
  await buttons.nth(8).hover();
  await preview.first().waitFor();
  assert.equal(await preview.count(), 16);
  assert.equal(await rev(), original);
  await page.keyboard.press("Escape");
  assert.equal(await frame.locator("[data-table-preview]").count(), 0);
  assert.equal(await rev(), original);
  await more.click();
  await commit(() => buttons.nth(8).click());
  assert.equal(
    (await table()).style_id,
    "{D113A9D2-9D6B-4929-AA2D-F23B5EE8CBE7}",
  );
  const custom = (await table()).rows[3][3].cell;
  assert.equal(custom.fill, "#FF0066");
  assert.ok(custom.direct_borders.length);
  await compare(9);
  await commit(() => page.keyboard.press("Control+z"));
  assert.equal(
    (await table()).style_id,
    "{3C2FFA5D-87B4-456A-9821-1D502468CF0F}",
  );
  await compare(2);
  await cells.first().click();
  if (await cells.locator("[data-inline-text]").count())
    await page.keyboard.press("Escape");
  await frame.locator('[data-tools="tableDesignTools"]').click();
  await more.click();
  await commit(() => menu.locator(".table-gallery-reset").click());
  const clean = (await table()).rows[3][3].cell;
  assert.ok(!clean.direct_fill && !clean.direct_borders);
  await commit(() => page.keyboard.press("Control+z"));
  assert.equal((await table()).rows[3][3].cell.fill, "#FF0066");
  assert.equal(digest(), initial);
  assert.deepEqual(errors, []);
};
