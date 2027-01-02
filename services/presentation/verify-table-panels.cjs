/* global state, tableFocus, pendingHistory, select, tableFill, tableBody */
const assert = require("node:assert/strict");
const path = require("node:path");

// 使用 3×3 表格、含合并格与上层文本框的「表格交互体验」，或 20×10 拖选样本。
module.exports = async ({ frame, page, work, digest, initial, cli }) => {
  page.setDefaultTimeout(7000);
  const failures = [];
  page.on("pageerror", (e) => {
    failures.push(e.message);
    console.error(e.message);
  });
  const cells = frame.locator("#canvas .table-cell");
  const body = frame.locator("body");
  const panel = frame.locator("#tableEditor");
  const shortcuts = frame.locator("#selectionTools");
  const bar = frame.locator("#tableDesignTools");
  const layout = frame.locator("#tableLayoutTools");
  const rev = () => body.evaluate(() => state.rev);
  const selected = () => frame.locator("#canvas .table-cell.selected").count();
  const at = (row, col) =>
    cells.locator(
      "xpath=self::*[contains(@data-object-id,'/cell[" +
        row +
        "," +
        col +
        "]')]",
    );
  const table = () => body.evaluate(() => state.deck.slides[0].tables[0]);
  const press = async (cell) => {
    await cell.click();
    if (await cell.locator("[data-inline-text]").count())
      await page.keyboard.press("Escape");
  };
  const commit = async (execute) => {
    const start = await rev();
    await execute();
    await body.evaluate(async (_, start) => {
      for (
        let i = 0;
        i < 200 &&
        state.rev === start &&
        !document.getElementById("notice").textContent;
        i++
      )
        await new Promise(requestAnimationFrame);
    }, start);
    assert.equal(
      await rev(),
      start + 1,
      await frame.locator("#notice").textContent(),
    );
  };
  const undo = () => commit(() => page.keyboard.press("Control+z"));
  const tab = (name) => frame.locator('[data-tools="' + name + '"]').click();
  const click = (root, label) =>
    root.getByRole("button", { name: label, exact: true }).click();
  await cells.first().waitFor();
  const count = await cells.count();
  console.log({ work, count });
  await press(cells.first());
  if (count === 8) {
    await page.setViewportSize({ width: 1800, height: 920 });
    await page.locator("iframe").evaluate((i) => (i.width = "1700"));
    assert.equal(await panel.isVisible(), false);
    const roots = () => body.evaluate(() => state.deck.slides[0].roots);
    const old = await roots();
    await tab("tableLayoutTools");
    await commit(() => click(layout, "上移一层"));
    assert.deepEqual(await roots(), old.slice().reverse());
    await commit(() => click(layout, "下移一层"));
    assert.deepEqual(await roots(), old);
    await press(at(2, 1));
    await at(2, 3).click({ modifiers: ["Shift"] });
    assert.equal(await selected(), 3);
    await page.evaluate(() => {
      window.addEventListener("message", (event) => {
        const iframe = document.querySelector("iframe");
        const message = event.data;
        if (
          iframe.contentWindow !== event.source ||
          message?.kind !== "aaw:presentation:context-menu"
        )
          return;
        const next = message.entries.find(
          (entry) => entry.id === "afterRow" && !entry.disabled,
        );
        if (next)
          event.source.postMessage(
            {
              kind: "aaw:presentation:context-action",
              id: message.id,
              command: next.id,
            },
            event.origin,
          );
      });
    });
    await commit(() => at(2, 2).click({ button: "right" }));
    assert.equal((await table()).rows.length, 4);
    await undo();
    assert.equal((await table()).rows.length, 3);
    await press(at(1, 3));
    await at(3, 3).click({ modifiers: ["Shift"] });
    assert.equal(await selected(), 3);
    assert.equal(await shortcuts.locator("[data-table-command^=delete]").count(),0);
    assert.ok(await shortcuts.locator('[data-table-shortcut="merge"]').isEnabled());
    assert.equal(digest(), initial);
    assert.deepEqual(failures, []);
    return;
  }
  if (count === 200) {
    // 样本的自动行高会把末行挤出幻灯片。先用真实字体命令将整表放回页面。
    await page.setViewportSize({ width: 1800, height: 920 });
    await page.locator("iframe").evaluate((i) => (i.width = "1700"));
    await tab("tableLayoutTools");
    await click(layout, "更多表格操作");
    await click(layout, "选择表格");
    assert.equal(await selected(), 200);
    await tab("tableDesignTools");
    const size = bar.locator("#homeFontSize");
    await size.fill("9");
    await commit(() => size.press("Enter"));
    await tab("tableLayoutTools");
    await frame.locator("#footerInspector").click();
    await frame.locator('[data-inspector-panel="frame"]').click();
    const height = frame.locator("#tableFrameControls").getByLabel("高度（厘米）");
    await height.fill("15");
    await commit(() => height.press("Enter"));
    await frame.locator("#closeInspector").click();
    await press(cells.first());
    // 侧栏收起时画布会重新居中。等实际布局稳定，再读首尾格的拖动坐标。
    await body.evaluate(async () => {
      const first = document.querySelector("#canvas .table-cell");
      let last, stable = 0;
      for (let i = 0; i < 120; i++) {
        await new Promise(requestAnimationFrame);
        const box = first.getBoundingClientRect();
        const rect = JSON.stringify(box);
        const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        stable = rect === last && first.contains(target) ? stable + 1 : 0;
        if (stable >= 4) return;
        last = rect;
      }
      throw new Error("首格拖动位置未稳定");
    });
    const a = await cells.first().boundingBox(),
      b = await cells.last().boundingBox();
    const canvas = await frame.locator("#canvas").boundingBox();
    assert.ok(
      b.y + b.height / 2 < canvas.y + canvas.height,
      JSON.stringify({ a, b, canvas, bounds: (await table()).bounds }),
    );
    const before = await rev();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    const trace = await body.evaluateHandle(() => {
      const canvas = document.getElementById("canvas");
      const x = { frames: [], rebuilds: 0 };
      const observer = new MutationObserver((records) => {
        x.rebuilds += records.length;
      });
      observer.observe(canvas, { childList: true });
      let last;
      const track = (t) => {
        if (last) x.frames.push(t - last);
        last = t;
        x.id = requestAnimationFrame(track);
      };
      x.id = requestAnimationFrame(track);
      return () => {
        cancelAnimationFrame(x.id);
        observer.disconnect();
        return x;
      };
    });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 65 });
    await page.mouse.up();
    const { frames, rebuilds } = await trace.evaluate((stop) => stop());
    await trace.dispose();
    assert.equal(rebuilds, 0);
    assert.equal(await selected(), 200);
    assert.equal(await rev(), before);
    assert.ok(frames.length > 1);
    console.log({
      frames: frames.length,
      p95: frames.sort((x, y) => x - y)[Math.floor(frames.length * 0.95)],
      max: Math.max(...frames),
      rebuilds,
    });
    await tab("tableDesignTools");
    // 每次修改都要同时更新画布和缩略图，不能重建 200 个单元格或丢失整表选区。
    await click(bar, "选择边框颜色");
    const timing = await body.evaluate(async () => {
      const canvas = document.getElementById("canvas");
      const thumbnail = document.querySelector("#pages .thumb .sheet");
      const first = canvas.querySelector(".table-cell");
      const miniature = thumbnail.querySelector(".table-cell");
      const ribbon = document.getElementById("tableDesignTools");
      const samples = [];
      for (const property of ["color", "width", "line"]) {
        const start = performance.now(), before = state.rev;
        const old = canvas.querySelector(".table-borders");
        let previewMs;
        const observer = new MutationObserver(() => {
          if (!old.isConnected && state.rev === before) previewMs ??= performance.now() - start;
        });
        observer.observe(old.parentNode, { childList: true });
        if (property === "color") {
          ribbon.querySelector('#tableLineMenu [aria-label="#FFC000"]').click();
        } else if (property === "width") {
          const width = ribbon.querySelector(".table-stroke-weight");
          width.value = "3";
          width.dispatchEvent(new Event("input"));
        } else {
          ribbon.querySelector(".table-edge-split button").click();
        }
        await pendingHistory;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        observer.disconnect();
        const line = canvas.querySelector(".table-borders path");
        const small = thumbnail.querySelector(".table-borders path");
        samples.push({
          property, previewMs, ms: Math.round(performance.now() - start), delta: state.rev - before,
          kept: first.isConnected && miniature.isConnected && !old.isConnected,
          synced: line.getAttribute("stroke") === small.getAttribute("stroke") &&
            line.getAttribute("stroke-width") === small.getAttribute("stroke-width"),
          color: line.getAttribute("stroke").toUpperCase(), width: Number(line.getAttribute("stroke-width")),
        });
      }
      return samples;
    });
    console.log({ borders: timing });
    for (const sample of timing) {
      assert.equal(sample.delta, 1);
      assert.ok(sample.previewMs < sample.ms, "写入完成前应显示框线预览");
      assert.ok(sample.kept && sample.synced);
      assert.equal(sample.color, "#FFC000");
      if (sample.property !== "color") assert.equal(sample.width, 4);
    }
    assert.equal(await selected(), 200);
    // 模拟预览成功后实际写入被拒，不能遗留临时框线或制造撤销记录。
    const rejected = await body.evaluate(async () => {
      const canvas = document.getElementById("canvas");
      const original = canvas.querySelector(".table-borders");
      const version = state.rev;
      const realFetch = window.fetch;
      let previewed = false;
      try {
        window.fetch = (url, options) => {
          if (url === "/cmd" && JSON.parse(options.body).op === "tableLayout") {
            previewed = !original.isConnected;
            return Promise.resolve(new Response(JSON.stringify({error:"写入被拒"}), {status:409}));
          }
          return realFetch(url, options);
        };
        await tableFocus.apply({kind:"setBorders", mode:"color", color:"#FF0000", area:[1,1,20,10], range:"all"});
      } catch (error) {
        return [error.message, previewed, original.isConnected, state.rev === version];
      } finally {
        window.fetch = realFetch;
      }
    });
    assert.deepEqual(rejected, ["写入被拒", true, true, true]);
    await commit(() => bar.locator('[data-table-flag="firstRow"]').click());
    await undo();
    assert.equal(await rev(), before + timing.length + 2);
    // 200 格手工边框，点第三款后在原位等待，不能被重排后的悬停预览覆盖。
    const strip = bar.locator(".table-gallery-strip button:visible");
    const third = strip.nth(2);
    const style = await third.getAttribute("data-style-id");
    const previews = frame.locator("#canvas [data-table-preview]");
    await third.hover();
    await previews.first().waitFor();
    const slot = await third.boundingBox();
    await commit(() => third.click());
    await page.mouse.move(slot.x + slot.width / 2 + 1, slot.y + slot.height / 2);
    assert.equal(await third.getAttribute("data-style-id"), style);
    await body.evaluate(async () => {
      for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
    });
    assert.equal((await table()).style_id, style);
    assert.equal(await previews.count(), 0);
    assert.equal(await selected(), 200);
    assert.ok(
      (await table()).rows.flat().every((c) => !c.cell.direct_borders?.length),
    );
    await strip.first().hover();
    await previews.first().waitFor();
    await bar.locator(".table-gallery-more").hover();
    assert.equal(await previews.count(), 0);
    assert.equal((await table()).style_id, style);
    await undo();
    assert.equal((await table()).rows[0][0].cell.border_strokes.top.width, 4);
    assert.equal(digest(), initial);
    assert.deepEqual(failures, []);
    return;
  }
  assert.equal(count, 9);
  await at(3,3).click({ modifiers: ["Shift"] });
  await tab("tableLayoutTools");
  await click(layout, "删除");
  const deletes = layout.locator("#tableDeleteMenu [data-table-command]");
  assert.deepEqual(await deletes.allTextContents(), ["删除表格"]);
  await page.keyboard.press("Escape");
  await press(at(1,1));
  if (!(await panel.isVisible()))
    await frame.locator("#footerInspector").click();
  await panel.waitFor();
  assert.equal(
    await frame.locator('[data-inspector-kind="shape"]').innerText(),
    "形状",
  );
  assert.equal(await panel.locator("[data-table-command]").count(), 0);
  const edgeMap = panel.locator(".table-border-choices");
  assert.equal(await edgeMap.locator("button").count(), 12);
  assert.equal(await edgeMap.locator("button:disabled").count(), 3);
  await page.screenshot({ path: path.join(work, "table-properties.png") });
  // 同一轮事件中发出连续命令，不能静默丢掉第二次，也不能把旧命令转给新选区。
  const firstRev = await rev();
  await body.evaluate(async () => {
    const ctx = tableFocus;
    const border = (color,widthPt) => ctx.apply({kind:"setBorders",area:[1,1,1,1],range:"top",color,widthPt});
    await Promise.all([
      border("#FF0000", 1), border("#0088FF", 3),
      tableFill(ctx,{color:"#112233",opacity:1}),
      tableFill(ctx,c => ({color:c.cell.fill_style.color,opacity:0.6})),
      tableBody(ctx,"textAnchor","b"),tableBody(ctx,"textAnchor","ctr"),
    ]);
  });
  const rapid = (await table()).rows[0][0].cell;
  assert.equal(await rev(), firstRev + 6);
  assert.equal(rapid.border_colors.top[0].toUpperCase(),"#0088FF");
  assert.equal(rapid.border_strokes.top.width,4);
  assert.equal(rapid.fill_style.color,"#112233");
  assert.equal(rapid.fill_style.opacity,0.6);
  assert.equal(rapid.anchor,"ctr");
  for (let i=0;i<6;i++) await undo();
  await press(at(1,1));
  const rejected = await body.evaluate(async () => {
    const ctx = tableFocus;
    const pending = tableFill(ctx,{color:"#334455",opacity:1});
    select(ctx.table.rows[1][1]);
    return pending.then(()=>"",e=>e.message);
  });
  assert.match(rejected,/选区已改变/);
  assert.equal(await rev(),firstRev + 12);
  // 样式和框线已在点击时确定目标，排队中换格不会丢操作，也不把焦点拉回原格。
  const ordered = await body.evaluate(async () => {
    const ctx = tableFocus;
    const area = [2, 2, 1, 1];
    const writes = [
      ctx.apply({
        kind: "setBorders",
        mode: "range",
        range: "all",
        area,
        color: "#112233",
        widthPt: 3,
      }),
      ctx.apply({
        kind: "setBorders",
        mode: "color",
        range: "all",
        area,
        color: "#FF0000",
      }),
      ctx.apply({
        kind: "style",
        id: "{2D5ABB26-0587-4C30-8999-92F81FD0307C}",
      }),
    ];
    select(ctx.table.rows[2][2]);
    await Promise.all(writes);
    return [tableFocus.area.row, tableFocus.area.col, state.rev];
  });
  assert.deepEqual(ordered, [3, 3, firstRev + 15]);
  assert.equal((await table()).borders.length, 0);
  await undo();
  assert.equal(
    (await table()).rows[1][1].cell.border_colors.top[0].toUpperCase(),
    "#FF0000",
  );
  await undo();
  assert.equal((await table()).rows[1][1].cell.border_strokes.top.width, 4);
  await undo();
  await press(at(1,1));
  await tab("tableDesignTools");
  await bar.locator('[role="group"][aria-label="边框"]').screenshot({path:path.join(work,"border-controls.png")});
  const penWeight = bar.getByLabel("画笔粗细（磅）",{exact:true});
  const paintCell = at(1,1);
  const point = { x: 22, y: 2 };
  await commit(() => penWeight.selectOption("3"));
  assert.equal((await table()).rows[0][0].cell.border_strokes.top.width,4);
  await undo();
  await press(paintCell);
  await tab("tableDesignTools");
  await commit(() => click(bar, "应用边框粗细"));
  assert.equal((await table()).rows[0][0].cell.border_strokes.top.width,4);
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(),0);
  await commit(() => penWeight.selectOption("1.5"));
  assert.equal((await table()).rows[0][0].cell.border_strokes.top.width,2);
  await bar.locator('[popovertarget="tablePenMenu"]').click();
  await click(bar.locator("#tablePenMenu"), "绘制边框");
  await commit(() => paintCell.click({position:point}));
  await commit(() => paintCell.click({position:point,modifiers:["Shift"]}));
  assert.equal((await table()).rows[0][0].cell.border_colors?.top,undefined);
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(),1);
  await page.keyboard.press("Escape");
  await commit(() => penWeight.selectOption("0.75"));
  assert.equal((await table()).rows[0][0].cell.border_colors?.top,undefined);
  for(let i=0;i<5;i++) await undo();
  await press(paintCell);
  await commit(() => click(edgeMap,"斜下框线"));
  assert.ok((await table()).rows[0][0].cell.border_colors.diagonalDown);
  await undo();
  await press(at(1,1));
  await tab("tableLayoutTools");
  const margins = frame.locator("#tableMarginsMenu");
  await click(layout, "单元格边距");
  const top = margins.getByLabel("上边距 (pt)", { exact: true });
  await top.fill("7.2");
  await commit(() => click(margins, "应用边距"));
  await at(2, 2).click({ modifiers: ["Shift"] });
  assert.equal(await selected(), 4);
  await click(layout, "单元格边距");
  assert.equal(await top.inputValue(), "");
  await margins.getByLabel("左边距 (pt)", { exact: true }).fill("8.1");
  await commit(() => click(margins, "应用边距"));
  const rows = (await table()).rows;
  assert.equal(rows[0][0].cell.padding[0], 9.6);
  assert.equal(rows[1][1].cell.padding[0], 4.8);
  assert.equal(rows[1][1].cell.padding[3], 10.8);
  assert.equal(await selected(), 4);
  assert.equal(await edgeMap.locator("button:disabled").count(), 0);
  const ink = "#FFFFFF"; // 修改范围保留原有白色线。
  await commit(() => click(edgeMap, "上框线"));
  assert.equal((await table()).rows[0][0].cell.border_colors.top[0].toUpperCase(), ink.toUpperCase());
  await undo();
  assert.equal((await table()).rows[0][0].cell.border_colors.top[0].toUpperCase(), "#FFFFFF");
  await press(at(1, 1));
  await at(2, 2).click({ modifiers: ["Shift"] });
  await commit(() => panel.locator('[data-border-kind="all"]').click());
  const painted = (await table()).rows;
  for (const [row, col, side] of [
    [0, 0, "top"],
    [1, 1, "left"],
    [1, 2, "left"],
    [2, 0, "top"],
  ])
    assert.equal(
      painted[row][col].cell.border_colors[side][0].toUpperCase(),
      ink.toUpperCase(),
    );
  await commit(() => panel.locator('[data-border-kind="none"]').click());
  assert.equal((await table()).rows[1][2].cell.border_colors?.left, undefined);
  await undo();
  assert.ok((await table()).rows[1][2].cell.border_colors?.left);
  await frame.locator("#closeInspector").click();
  await press(at(1, 1));
  await at(2, 2).click({ modifiers: ["Shift"] });
  await tab("tableDesignTools");
  assert.equal(await bar.locator("[data-table-flag]").count(), 6);
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.locator("iframe").evaluate((i) => (i.width = "1700"));
  await bar.locator("#homeFontFields").waitFor();
  const start = await rev();
  // 字体弹层首帧不允许全量触发本机字体排版。滚动后仅为进入视口的行加载预览。
  const fonts = frame.locator("#homeFontChoices");
  const fontStats = await bar.locator('[aria-label="选择字体"]').evaluate(button => {
    const menu = document.getElementById("homeFontChoices");
    const t = performance.now();
    button.click();
    const height = menu.scrollHeight;
    return { ms:performance.now()-t, height, count:menu.querySelectorAll("[data-family]").length,
      previews:[...menu.querySelectorAll("[data-family]")].filter(row=>row.style.fontFamily).length };
  });
  console.log({fontStats});
  assert.ok(fontStats.count > 0);
  assert.equal(fontStats.previews,0);
  await fonts.locator('button[data-family][style*="font-family"]').first().waitFor();
  assert.equal(await fonts.evaluate(m=>m.scrollHeight),fontStats.height);
  const last = fonts.locator("button[data-family]:not(:has(small))").last();
  await last.scrollIntoViewIfNeeded();
  await last.evaluate(async row => {
    for(let i=0;i<120 && !row.style.fontFamily;i++) await new Promise(requestAnimationFrame);
    if(!row.style.fontFamily) throw Error("字体滚动预览未加载");
  });
  assert.equal(await fonts.evaluate(m=>m.scrollHeight),fontStats.height);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: path.join(work, "table-style.png") });
  await bar.locator(".table-gallery-strip button").first().hover();
  await frame.locator("[data-table-preview]").first().waitFor();
  assert.equal(await frame.locator("[data-table-preview]").count(), 9);
  await bar.locator("[data-table-flag]").first().hover();
  await frame.locator("[data-table-preview]").first().waitFor({state:"detached"});
  assert.equal(await frame.locator("[data-table-preview]").count(), 0);
  assert.equal(await rev(), start);
  await click(bar, "表格样式");
  assert.equal(await frame.locator(".table-style-gallery button[data-style-id]").count(), 74);
  await page.keyboard.press("Escape");
  await click(bar, "选择填充颜色");
  await commit(() =>
    frame.locator('#tableColorMenu [aria-label="#FFC000"]').first().click(),
  );
  assert.equal(
    (await table()).rows[1][1].cell.fill_style.color.toUpperCase(),
    "#FFC000",
  );
  assert.equal(await selected(), 4);
  const originalBold = (await table()).rows[1][1].cell.bold;
  await bar.locator('[data-home-toggle="bold"]').evaluate(async b=>{
    b.click(); b.click(); await pendingHistory;
  });
  assert.equal((await table()).rows[1][1].cell.bold,originalBold);
  await commit(() => click(bar, "粗体"));
  const bold = (await table()).rows;
  assert.equal(bold[0][0].cell.bold, bold[1][1].cell.bold);
  await commit(() => click(bar, "右对齐"));
  assert.equal((await table()).rows[1][1].cell.align, "r");
  assert.equal(await selected(), 4);
  await tab("tableLayoutTools");
  const fold = frame.locator("#foldRibbon");
  await fold.click();
  assert.equal(await layout.isVisible(),false);
  assert.ok(await frame.locator("#homeFind").isVisible());
  await fold.click();
  assert.ok(await layout.isVisible());
  const width = layout.getByLabel("列宽（厘米）");
  await width.focus();
  await width.fill("4.1234");
  assert.equal(await width.inputValue(), "4.1234");
  await commit(() => width.press("Enter"));
  assert.equal(await width.inputValue(), "4.12");
  await width.focus();
  assert.equal(await width.inputValue(), "4.1234");
  await width.press("ArrowUp");
  await commit(() => width.press("Enter"));
  assert.equal(await width.inputValue(), "4.22");
  await width.focus();
  assert.equal(await width.inputValue(), "4.2234");
  await width.blur();
  await layout.getByRole("button",{name:"增加列宽",exact:true}).evaluate(async b=>{
    b.click(); b.click(); await pendingHistory;
  });
  assert.equal(await width.inputValue(), "4.42");
  await undo();
  assert.equal(await width.inputValue(), "4.32");
  await undo();
  assert.equal(await selected(),4);
  assert.equal(await width.inputValue(), "4.22");
  await page.screenshot({ path: path.join(work, "table-layout.png") });
  await click(shortcuts, "垂直对齐");
  await commit(() => click(frame.locator("#tableVerticalMenu"), "垂直居中"));
  assert.equal((await table()).rows[1][1].cell.anchor, "ctr");
  await click(layout, "文字方向");
  await commit(() => frame.locator('#tableDirectionMenu [data-orientation="vert270"]').click());
  assert.equal((await table()).rows[1][1].cell.orientation, "vert270");
  await undo();
  await press(at(1, 1));
  await at(2, 2).click({ modifiers: ["Shift"] });
  await commit(() => click(layout, "合并单元格"));
  assert.equal(await cells.count(), 6);
  await tab("tableDesignTools");
  const penRev = await rev();
  const dash = bar.getByLabel("画笔线型", {exact:true});
  const weight = bar.getByLabel("画笔粗细（磅）", {exact:true});
  assert.equal(await dash.locator("option svg").count(), 8);
  assert.equal(await weight.locator("option svg").count(), 7);
  assert.equal(await weight.inputValue(), "0.75");
  for (const [picker,min] of [[dash,40],[weight,12]]) {
    const preview = await picker.locator("selectedcontent svg").boundingBox();
    assert.ok(preview?.width >= min, "收起的边框画笔应显示线段");
  }
  await commit(() => dash.selectOption("lgDash"));
  await undo();
  await press(at(1,1));
  await tab("tableDesignTools");
  await commit(() => click(bar, "应用边框线型"));
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(),0);
  assert.match(await bar.locator(".table-pen-preview").textContent(), /所有框线/);
  await commit(() => weight.selectOption("2.25"));
  await click(shortcuts, "选择边框颜色");
  assert.equal(await rev(), penRev + 4);
  await commit(() => frame.locator('#floatLineMenu [aria-label="#FFC000"]').first().click());
  assert.equal(await frame.locator("#canvas[data-border-pen]").count(),0);
  const colored = (await table()).rows[0][0].cell;
  assert.equal(colored.border_colors.right[0].toUpperCase(), "#FFC000");
  assert.equal(colored.border_strokes.right.dash, "lgDash");
  assert.equal(colored.border_strokes.right.width, 3);
  await undo();
  await press(at(1,1));
  await tab("tableDesignTools");
  await commit(() => bar.getByRole("button", {name:"边框颜色",exact:true}).click({position:{x:10,y:21}}));
  assert.equal(await bar.locator("#tableLineMenu:popover-open").count(), 0);
  assert.equal((await table()).rows[0][0].cell.border_colors.right[0].toUpperCase(), "#FFC000");
  await click(bar, "边框范围");
  await commit(() => bar.locator('[data-border-kind="none"]').click());
  const emptyRev = await rev();
  await click(bar, "边框颜色");
  await body.evaluate(() => pendingHistory);
  assert.equal(await rev(),emptyRev);
  assert.equal(await frame.locator("#notice").textContent(),"");
  assert.equal((await table()).rows[0][0].cell.border_colors?.right,undefined);
  assert.equal(await bar.getByRole("button",{name:"边框线",exact:true}).textContent(), "边框线");
  await click(bar, "边框范围");
  await bar.locator("#tableBordersMenu").screenshot({path:path.join(work,"border-menu.png")});
  const buttons = bar.locator("#tableBordersMenu [data-border-kind]");
  assert.deepEqual(await buttons.allTextContents(), [
    "无框线","所有框线","外侧框线","内部框线","上框线","下框线","左框线","右框线","内部横框线","内部竖框线","斜下框线","斜上框线",
  ]);
  const boxes = await buttons.evaluateAll(nodes => nodes.map(n => Math.round(n.getBoundingClientRect().top)));
  assert.equal(new Set(boxes).size, 12);
  await commit(() => bar.locator('[data-border-kind="right"]').click());
  const right = (await table()).rows[0][0].cell.border_strokes.right;
  assert.equal(right.dash, "lgDash");
  assert.equal(right.width, 3);
  await undo();
  await press(at(1,1));
  await tab("tableDesignTools");
  await commit(() => click(bar, "边框线"));
  const mergedRows = (await table()).rows;
  for (const row of [0, 1])
    assert.equal(
      mergedRows[row][2].cell.border_colors.left[0].toUpperCase(),
      "#FFC000",
    );
  await click(bar, "边框范围");
  await commit(() => bar.locator('[data-border-kind="all"]').click());
  await tab("tableLayoutTools");
  assert.equal(
    await shortcuts.locator('[data-table-shortcut="split"]').count(),
    1,
  );
  await commit(() =>
    shortcuts.locator('[data-table-shortcut="split"]').click(),
  );
  assert.equal(await cells.count(), 9);
  await commit(() =>
    layout.locator('[data-table-command="afterColumn"]').click(),
  );
  assert.equal((await table()).rows[0].length, 4);
  await undo();
  assert.equal((await table()).rows[0].length, 3);
  for (const [key, axis] of [
    ["beforeRow", "Row"],
    ["afterRow", "Row"],
    ["beforeColumn", "Column"],
    ["afterColumn", "Column"],
  ]) {
    await press(at(2, 2));
    await commit(() =>
      layout.locator('[data-table-command="' + key + '"]').click(),
    );
    assert.equal(await cells.count(), 12);
    await click(layout, "删除");
    await commit(() =>
      layout.locator('[data-table-command="delete' + axis + '"]').click(),
    );
    assert.equal(await cells.count(), 9);
    await undo();
    await undo();
  }
  assert.equal(digest(), initial);
  assert.deepEqual(failures, []);
  await page.screenshot({ path: path.join(work, "table-panels.png") });
  await tab("tableDesignTools");
  const full = await bar.boundingBox();
  const strip = bar.locator(".table-gallery-strip");
  const fullWidth = (await strip.boundingBox()).width;
  await page.locator("iframe").evaluate((i) => (i.width = "1250"));
  await page.waitForFunction(
    () => document.querySelector("iframe").clientWidth === 1250,
  );
  await bar.evaluate(
    () =>
      new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      ),
  );
  assert.ok(
    (await strip.boundingBox())?.width < fullWidth || (await strip.isHidden()),
  );
  await page.locator("iframe").evaluate((i) => (i.width = "680"));
  await bar.getByText("更多", { exact: true }).waitFor();
  assert.equal((await bar.boundingBox()).height, full.height);
  await click(bar, "更多");
  await frame.locator("#tableDesignToolsMore #homeFontFields").waitFor();
  await page.keyboard.press("Escape");
  await tab("startTools");
  assert.equal(
    await frame.locator("#tableDesignToolsMore #homeFontFields").count(),
    0,
  );
  assert.equal(digest(), initial);
  assert.deepEqual(failures, []);
  const previous = (await table()).rows;
  await frame.locator("#save").click();
  await frame
    .locator("#info")
    .filter({ hasText: "已保存" })
    .waitFor({ state: "attached" });
  assert.notEqual(digest(), initial);
  await page.reload();
  await cells.first().waitFor();
  const reopened = (await table()).rows;
  for (const [index, row] of previous.entries())
    for (const [column, expected] of row.entries()) {
      const actual = reopened[index][column];
      assert.equal(actual.text, expected.text);
      for (const key of [
        "padding",
        "align",
        "anchor",
        "bold",
        "border_colors",
        "border_strokes",
        "fill_style",
      ])
        assert.deepEqual(
          actual.cell[key],
          expected.cell[key],
          key + " " + index + "," + column,
        );
    }
  // 同一文稿中经 CLI 写入底边，核对范围、磅值、版本和失败回滚。
  const target = "/slide[1]/table[1]";
  const before = await cli("get", target);
  const change = () => cli("table-edit", target, "--expect-version", String(before.structure_version),
    "--edit", JSON.stringify({kind:"setBorders",area:[3,1,1,2],range:"bottom",color:"#215A96",widthPt:3,dash:"dashDot"}));
  await change();
  const after = await cli("get", target);
  assert.equal(after.rows[2][0].cell.border_colors.bottom[0], "#215A96");
  assert.equal(after.rows[2][1].cell.border_strokes.bottom.width, 4);
  assert.equal(after.rows[2][1].cell.border_strokes.bottom.dash, "dashDot");
  assert.deepEqual(after.rows[2][2].cell.border_colors, before.rows[2][2].cell.border_colors);
  await cli("table-edit", target, "--expect-version", String(after.structure_version),
    "--edit", JSON.stringify({kind:"setBorders",mode:"color",area:[3,1,1,1],range:"bottom",color:"#0088FF"}));
  const tinted = await cli("get",target);
  assert.equal(tinted.rows[2][0].cell.border_colors.bottom[0],"#0088FF");
  assert.deepEqual(tinted.rows[2][0].cell.border_strokes.bottom,after.rows[2][0].cell.border_strokes.bottom);
  const saved = digest();
  await assert.rejects(change());
  assert.equal(digest(), saved);
  assert.deepEqual(failures, []);
};
