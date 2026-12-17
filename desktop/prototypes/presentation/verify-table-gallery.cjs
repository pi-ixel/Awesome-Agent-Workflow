/* global state, tableFocus, pendingHistory */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({
  frame,
  page,
  work,
  digest,
  initial,
  fixture,
  sample,
}) => {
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
  assert.ok(!custom.direct_fill && !custom.direct_borders?.length);
  assert.notEqual(custom.fill, "#FF0066");
  await compare(9);
  await commit(() => page.keyboard.press("Control+z"));
  assert.equal(
    (await table()).style_id,
    "{3C2FFA5D-87B4-456A-9821-1D502468CF0F}",
  );
  await compare(2);
  const restored = (await table()).rows[3][3].cell;
  assert.equal(restored.fill, "#FF0066");
  assert.ok(restored.direct_borders.length);
  await cells.first().click();
  if (await cells.locator("[data-inline-text]").count())
    await page.keyboard.press("Escape");
  await frame.locator('[data-tools="tableDesignTools"]').click();
  // 同款重选也必须重置，预览阶段不修改原表，退出绘制后仍保留选区。
  await bar.locator('[popovertarget="tablePenMenu"]').click();
  await bar
    .locator("#tablePenMenu")
    .getByRole("button", { name: "绘制边框", exact: true })
    .click();
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(), 1);
  await pressed.hover();
  await preview.first().waitFor();
  assert.equal((await table()).rows[3][3].cell.fill, "#FF0066");
  await commit(() => pressed.click());
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(), 0);
  assert.equal(await preview.count(), 0);
  assert.ok(!(await table()).rows[3][3].cell.direct_fill);
  await commit(() => page.keyboard.press("Control+z"));
  assert.equal((await table()).rows[3][3].cell.fill, "#FF0066");
  await more.click();
  await commit(() => menu.locator(".table-gallery-reset").click());
  const clean = (await table()).rows[3][3].cell;
  assert.ok(!clean.direct_fill && !clean.direct_borders);
  await commit(() => page.keyboard.press("Control+z"));
  assert.equal((await table()).rows[3][3].cell.fill, "#FF0066");
  assert.equal(digest(), initial);

  // 仅暂停一次指定请求，其余操作仍通过真实草稿服务。使用显式闸门避开机器速度差异。
  const hold = async (op, edit, reject = false) => {
    await body.evaluate(
      (_, { op, edit, reject }) => {
        const raw = window.fetch;
        window.fetch = async (url, init) => {
          if (url !== "/cmd" || JSON.parse(init.body).op !== op)
            return raw(url, init);
          window.fetch = raw;
          await new Promise((resolve) => {
            window.resumeWrite = resolve;
          });
          if (reject)
            return new Response(JSON.stringify({ error: "拒绝框线写入" }), {
              status: 409,
            });
          return raw(url, init);
        };
        window.tableWrite = tableFocus.apply(edit).then(
          () => "",
          (e) => e.message,
        );
      },
      { op, edit, reject },
    );
    await wait(() => body.evaluate(() => !!window.resumeWrite));
  };
  const resume = () =>
    body.evaluate(() => {
      window.resumeWrite();
      delete window.resumeWrite;
      return window.tableWrite;
    });
  const border = {
    kind: "setBorders",
    area: [1, 1, 1, 1],
    range: "all",
    mode: "paint",
    color: "#CA310E",
    widthPt: 3,
  };
  const lines = frame.locator("#canvas .table-borders path");
  const strokes = () =>
    lines.evaluateAll((nodes) => nodes.map((n) => n.getAttribute("stroke")));
  const originalStrokes = await strokes();
  const beforeFailure = await rev();
  await hold("tableLayout", border, true);
  assert.ok((await strokes()).includes(border.color));
  await strip.locator("button:visible").first().hover();
  await preview.first().waitFor();
  await body.evaluate(() => document.getElementById("save").click());
  assert.match(await resume(), /拒绝框线写入/);
  await more.hover();
  assert.equal(await preview.count(), 0);
  assert.deepEqual(await strokes(), originalStrokes);
  assert.equal(await rev(), beforeFailure);
  assert.equal(digest(), initial);

  // 在框线预览和整表重绘期间换格打字，回包后仍能在原光标处继续编辑。
  const style = await strip
    .locator("button:visible")
    .nth(2)
    .getAttribute("data-style-id");
  for (const [op, edit, index] of [
    ["previewTableBorders", border, 5],
    ["tableLayout", { kind: "style", id: style }, 6],
  ]) {
    await hold(op, edit);
    await cells.nth(index).click();
    const input = cells.nth(index).locator("[data-inline-text]");
    await input.waitFor();
    await page.keyboard.press("End");
    await page.keyboard.type("before!");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await resume(), "");
    assert.ok(await input.evaluate((el) => el === document.activeElement));
    await page.keyboard.type("after");
    assert.match(await input.textContent(), /beforeafter!$/);
    assert.equal(await frame.locator("#tableDraftTexts textarea").count(), 0);
    await page.keyboard.press("Tab");
  }

  // 同一格旧文字正在提交时继续键入，不能由旧响应删除新输入。
  await cells.nth(7).click();
  await page.keyboard.press("End");
  await page.keyboard.type("first");
  await hold("set", border);
  await page.keyboard.type("second");
  assert.equal(await resume(), "");
  assert.match(
    await cells.nth(7).locator("[data-inline-text]").textContent(),
    /firstsecond$/,
  );
  await page.keyboard.press("Tab");

  // 另存和原件保存都必须等待先前的框线，解包核对实际落盘结果。
  const copy = path.join(work, "queue-copy.pptx");
  await page.evaluate((destination) => {
    function choose(event) {
      if (event.data?.kind !== "aaw:presentation:save-copy-path") return;
      window.removeEventListener("message", choose);
      event.source.postMessage(
        {
          id: event.data.id,
          kind: event.data.kind + "-result",
          ok: true,
          destination,
        },
        event.origin,
      );
    }
    window.addEventListener("message", choose);
  }, copy);
  for (const [button, file, color] of [
    ["saveCopy", copy, "#005C89"],
    ["save", sample, border.color],
  ]) {
    await hold(button === "save" ? "previewTableBorders" : "tableLayout", {
      ...border,
      color,
    });
    await body.evaluate((_, id) => {
      window.priorWrite = pendingHistory;
      document.getElementById(id).click();
    }, button);
    await wait(() => body.evaluate(() => pendingHistory !== window.priorWrite));
    assert.equal(digest(), initial);
    assert.equal(await resume(), "");
    await body.evaluate(() => pendingHistory);
    const xml = Buffer.from(
      require("fflate").unzipSync(fs.readFileSync(file))[
        "ppt/slides/slide1.xml"
      ],
    ).toString();
    assert.ok(xml.includes(color.slice(1)), button + " 漏掉框线");
    assert.equal(xml.match(/beforeafter!/g)?.length, 2, button + " 漏掉输入");
    assert.match(xml, /firstsecond/);
  }
  assert.equal(await body.evaluate(() => state.dirty), false);
  assert.deepEqual(errors, []);
};
