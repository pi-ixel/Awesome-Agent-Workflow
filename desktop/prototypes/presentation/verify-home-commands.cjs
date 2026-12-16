/* global cmd, objects, page, selected, state, select, receive, render, setCanvasTextMode */
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { writeFileSync } = require("node:fs");
const { expect } = require("@playwright/test");

async function verifyHomeCommands({ main, editor, project, work }) {
  await main.setViewportSize({ width: 1770, height: 910 });
  const divider = main.getByRole("separator", { name: "调整右栏宽度" });
  const resize = (preferred) => divider.evaluate((node, { project, preferred }) => {
    const workspace = node.closest("[data-panel-dragging]");
    globalThis.optimizationFixture.workbench.panels.getState()
      .resize(project, preferred / workspace.clientWidth);
  }, { project, preferred });
  await resize(1100);
  const canvas = editor.locator("#canvas");
  await expect(canvas.locator(".sheet")).toBeVisible();
  await main.evaluate(() => document.documentElement.classList.add("theme-warm"));
  const footer = editor.locator("main > .editor-footer");
  const thumbnails = footer.getByRole("button", { name: "收起缩略图" });
  await expect(footer.locator("#footerPageCount")).toHaveText("第 1 页 / 共 2 页");
  await expect.poll(() => footer.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    return Math.abs(bounds.width - node.parentElement.clientWidth) < 1 &&
      Math.abs(bounds.bottom - node.parentElement.clientHeight) < 1;
  })).toBe(true);
  const dimensions = () => editor.locator("main > .layout").evaluate((layout) => {
    const canvas = layout.querySelector(".center").getBoundingClientRect();
    const list = layout.querySelector("#slideList").getBoundingClientRect();
    const panel = layout.querySelector("#inspector").getBoundingClientRect();
    return { offset: canvas.left - layout.getBoundingClientRect().left,
      width: canvas.width, thumbnailWidth: list.width, panelLeft: panel.left };
  });
  const verifyThumbnailCollapse = async () => {
    const expanded = await dimensions();
    assert.ok(expanded.thumbnailWidth > 0);
    await thumbnails.click();
    await expect(editor.locator("#slideList")).toBeHidden();
    await expect.poll(dimensions).toEqual({
      offset: 0, width: expanded.width + expanded.thumbnailWidth,
      thumbnailWidth: 0, panelLeft: expanded.panelLeft,
    });
    await footer.getByRole("button", { name: "展开缩略图" }).click();
    await expect.poll(dimensions).toEqual(expanded);
  };
  await footer.getByRole("button", { name: "打开属性栏" }).click();
  await verifyThumbnailCollapse();
  await footer.getByRole("button", { name: "关闭属性栏" }).click();
  await verifyThumbnailCollapse();
  await footer.getByRole("button", { name: "打开备注" }).click();
  await expect(editor.locator("#speakerNotesPanel")).toBeVisible();
  await footer.getByRole("button", { name: "收起备注" }).click();
  await expect(editor.locator("#speakerNotesPanel")).toBeHidden();
  const fit = footer.getByRole("button", { name: "按当前窗口调整幻灯片大小" });
  await footer.getByRole("slider", { name: "缩放百分比" }).press("Home");
  await expect(fit).toHaveAttribute("aria-pressed", "false");
  await fit.click();
  await expect(fit).toHaveAttribute("aria-pressed", "true");
  const play = footer.getByRole("button", { name: "开始演示" });
  await play.click();
  await expect(editor.locator("#slideshow")).toBeVisible();
  await editor.locator("#slideshowFrame").press("Escape");
  await expect(play).toBeFocused();
  await fit.hover();
  await expect(main.getByRole("tooltip").filter({ hasText: "按当前窗口调整幻灯片大小" })).toBeVisible();
  await canvas.hover();
  await footer.screenshot({ path: join(work, "PPT 底栏.png") });
  const ribbon = editor.locator("#startTools");
  const tabs = editor.getByRole("group", { name: "工具分组" });
  const button = (name) => ribbon.getByRole("button", { name, exact: true });
  const menu = (id) => editor.locator("#" + id);
  const verifyTypographyGrid = async () => menu("homeFontFields").evaluate((fields) => {
    const [top, bottom] = [...fields.children].map((line) =>
      [...line.children].map((control) => control.getBoundingClientRect()));
    const aligned = (a, b) => Math.abs(a - b) < 1;
    return aligned(top[0].left, bottom[0].left) &&
      aligned(top[0].right, bottom[5].right) &&
      top.slice(1).every((box, index) =>
        aligned(box.left, bottom[index + 6].left) && aligned(box.right, bottom[index + 6].right)) &&
      [top, bottom].every((row) => row.every((box) =>
        box.width >= 22 && aligned(box.top, row[0].top) && aligned(box.bottom, row[0].bottom)));
  });
  const readSelected = () => canvas.evaluate(() => {
    const object = objects(state.deck.slides[page]).find(({ id }) => id === selected);
    return object ? { id: object.id, run: (object.paragraphs ?? [object.plainFlow])[0].runs[0] } : null;
  });
  const revision = () => canvas.evaluate(() => state.rev);
  const changes = async (label, command) => {
    const before = await revision();
    await command();
    await expect.poll(revision, { message: label }).toBeGreaterThan(before);
    console.log(label);
  };
  const placement = canvas.locator(".object-placement");
  await button("清除文字格式").hover();
  const hint = main.getByRole("tooltip").filter({ hasText: "清除文字格式" });
  await expect(hint).toBeVisible();
  await expect(hint).toHaveCSS("border-top-left-radius", "8px");
  await expect(hint).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(hint).toHaveCSS("opacity", "1");
  await hint.screenshot({ path: join(work, "Slides 工具提示.png") });
  const subtitle = canvas.getByRole("button", { name: "研发工作方式升级", exact: true });
  await subtitle.click({ button: "right" });
  const textContext = main.getByRole("menu", { name: /文本框菜单|形状菜单/ });
  await expect(textContext).toBeVisible();
  await expect(textContext).toHaveCSS("border-top-left-radius", "12px");
  await expect(textContext).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(textContext.getByRole("menuitem", { name: /^编辑文字/ })).toBeVisible();
  await expect(textContext.getByRole("menuitem", { name: "复制文字" })).toBeVisible();
  await expect(textContext.getByRole("menuitem", { name: "删除幻灯片" })).toHaveCount(0);
  await textContext.getByRole("menuitem", { name: "对齐", exact: true }).press("ArrowRight");
  await expect(main.getByRole("menuitem", { name: "靠左", exact: true })).toBeVisible();
  await main.keyboard.press("Escape");
  await textContext.screenshot({ path: join(work, "Slides 对象右键.png") });
  await textContext.getByRole("menuitem", { name: /^编辑文字/ }).click();
  const inlineContext = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
  await expect(inlineContext).toBeFocused();
  await inlineContext.press("Control+a");
  await inlineContext.click({ button: "right" });
  const editContext = main.getByRole("menu", { name: "文字编辑菜单" });
  await expect(editContext.getByRole("menuitem", { name: /^剪切/ })).toBeEnabled();
  await expect(editContext.getByRole("menuitem", { name: /^全选/ })).toBeVisible();
  await editContext.getByRole("menuitem", { name: /^全选/ }).click();
  await expect(inlineContext).toBeFocused();
  assert.ok(await inlineContext.evaluate((input) =>
    getSelection().toString() === input.textContent));
  await main.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", {
    configurable: true,
    value: async (text) => { document.body.dataset.testClipboard = text; },
  }));
  try {
    await inlineContext.click({ button: "right" });
    await editContext.getByRole("menuitem", { name: /^剪切/ }).click();
    await expect(main.locator("body")).toHaveAttribute("data-test-clipboard", "研发工作方式升级");
    await expect(inlineContext).toHaveText("");
  } finally {
    await main.evaluate(() => Reflect.deleteProperty(navigator.clipboard, "writeText"));
  }
  await inlineContext.press("Escape");
  await menu("pages").getByRole("button", { name: /^幻灯片 1/ }).click({ button: "right" });
  const slideContext = main.getByRole("menu", { name: "幻灯片菜单" });
  await expect(slideContext.getByRole("menuitem", { name: "复制幻灯片" })).toBeVisible();
  await expect(slideContext.getByRole("menuitem", { name: "编辑文字" })).toHaveCount(0);
  await slideContext.getByRole("menuitem", { name: "复制幻灯片" }).press("Escape");
  await expect(slideContext).toBeHidden();
  await canvas.locator(".sheet").click({ button: "right", position: { x: 4, y: 4 } });
  const canvasContext = main.getByRole("menu", { name: "画布菜单" });
  await expect(canvasContext.getByRole("menuitem", { name: "粘贴文字" })).toBeVisible();
  await expect(canvasContext.getByRole("menuitem", { name: "编辑文字" })).toHaveCount(0);
  await canvasContext.getByRole("menuitem", { name: "粘贴文字" }).press("Escape");
  await expect(canvasContext).toBeHidden();
  const dragToPlace = async (label, [left, top, right, bottom] = [0.2, 0.2, 0.48, 0.44], verifyPreview) => {
    await expect(placement).toBeVisible();
    await expect(placement).toHaveCSS("cursor", /crosshair$/);
    const { x, y, width, height } = await placement.boundingBox();
    await changes(label, async () => {
      await main.mouse.move(x + width * left, y + height * top);
      await main.mouse.down();
      try {
        const before = await revision();
        await main.mouse.move(x + width * right, y + height * bottom, { steps: 4 });
        assert.equal(await revision(), before);
        await verifyPreview?.();
      } finally {
        await main.mouse.up();
      }
    });
    await expect(placement).toBeHidden();
  };

  await expect(button("粗体")).toBeDisabled();
  await expect(button("字符间距")).toBeDisabled();
  assert.ok(await verifyTypographyGrid(), "未选中文字时两排保持对齐");
  const swatch = (id) => menu(id).evaluate((control) => getComputedStyle(control, "::before").backgroundColor);
  assert.equal(await swatch("homeHighlight"), "rgb(255, 255, 0)");
  assert.equal(await swatch("homeColor"), "rgb(255, 0, 0)");
  const slideWidth = (await canvas.locator(".sheet").boundingBox()).width;
  await canvas.getByRole("button", { name: "研发工作方式升级", exact: true }).click();
  await expect(menu("selectionTools")).toBeVisible();
  await expect(menu("inspector")).toBeHidden();
  assert.equal((await canvas.locator(".sheet").boundingBox()).width, slideWidth);
  await menu("homeFind").click();
  await menu("homeQuery").fill("研发工作方式升级");
  await expect(menu("homeFindCount")).toHaveText(/^1 \/ \d+$/);
  await menu("homeQuery").press("Escape");
  const selectionTools = menu("selectionTools");
  const annotation = menu("selectionNote");
  const inspector = menu("inspector");
  await expect(selectionTools).toBeVisible();
  await expect(inspector).toBeHidden();
  await expect(selectionTools).toHaveCSS("border-top-left-radius", "12px");
  await expect(selectionTools).not.toHaveCSS("box-shadow", "none");
  await selectionTools.getByRole("button", { name: "AI 编辑" }).click();
  const note = annotation.getByRole("textbox", { name: "批注" });
  await expect(note).toBeFocused();
  await expect(annotation).toHaveCSS("border-top-left-radius", "12px");
  await note.fill("仅修改选区的字号");
  await note.press("Escape");
  await expect(annotation).toBeHidden();
  await selectionTools.getByRole("button", { name: "AI 编辑" }).click();
  await expect(note).toHaveValue("仅修改选区的字号");
  await annotation.getByRole("button", { name: "取消" }).click();
  await selectionTools.getByRole("button", { name: "AI 编辑" }).click();
  await annotation.getByRole("button", { name: "加入输入框" }).click();
  await expect(annotation).toBeHidden();
  await expect(main.getByRole("textbox", { name: "消息输入框" })).toHaveValue(
    /\[AAW PPTX 批注\][\s\S]+第 1 页，[\s\S]+研发工作方式升级[\s\S]+仅修改选区的字号/,
  );
  await expect(inspector).toBeHidden();
  await selectionTools.getByRole("button", { name: "打开属性" }).click();
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("heading", { name: "设置形状格式" })).toBeVisible();
  await inspector.getByRole("button", { name: "文本", exact: true }).click();
  await expect(inspector.getByRole("group", { name: "文字边距与换行" })).toBeVisible();
  await inspector.getByRole("button", { name: "形状", exact: true }).click();
  await inspector.getByRole("button", { name: "大小与位置", exact: true }).click();
  await expect(inspector.getByLabel("宽度（cm）")).toBeVisible();
  await inspector.getByRole("button", { name: "关闭属性" }).click();
  await expect(inspector).toBeHidden();
  await tabs.getByRole("button", { name: "视图", exact: true }).click();
  await menu("toggleInspector").click();
  await expect(inspector).toBeVisible();
  await menu("toggleInspector").click();
  await expect(inspector).toBeHidden();
  await tabs.getByRole("button", { name: "插入", exact: true }).click();
  await menu("insertTools").getByRole("button", { name: "图表", exact: true }).click();
  await expect(menu("homeChartMenu")).toBeVisible();
  await expect(menu("homeChartMenu")).toHaveCSS("border-top-left-radius", "12px");
  const charts = menu("homeChartMenu").getByRole("button");
  await charts.first().press("ArrowDown");
  await expect(charts.nth(1)).toBeFocused();
  await charts.nth(1).press("ArrowRight");
  const variants = menu("insertChartVariantMenu");
  await expect(variants.getByRole("button", { name: "折线图", exact: true })).toBeFocused();
  await variants.getByRole("button", { name: "折线图", exact: true }).press("ArrowLeft");
  await expect(variants).toBeHidden();
  await expect(charts.nth(1)).toBeFocused();
  await charts.nth(1).press("Escape");
  await expect(menu("homeChartMenu")).toBeHidden();
  await tabs.getByRole("button", { name: "开始", exact: true }).click();
  await main.evaluate(() => document.documentElement.classList.add("theme-warm"));
  await expect(editor.locator("html")).toHaveAttribute("data-editor-scheme", "light");
  await ribbon.screenshot({ path: join(work, "开始工具栏.png") });
  console.log("选区工具条、属性栏、批注与共享图表菜单");
  await expect(button("粗体")).toBeEnabled();
  assert.ok(await verifyTypographyGrid(), "选中文字时两排保持对齐");
  for (const [label, field] of [
    ["粗体", "bold"], ["斜体", "italic"], ["下划线", "underline_style"],
    ["删除线", "strike"], ["上标", "baseline"], ["下标", "baseline"],
    ["增大字号", "size"], ["减小字号", "size"],
  ]) {
    const before = (await readSelected()).run[field];
    await changes(label, () => button(label).click());
    await expect.poll(async () => (await readSelected()).run[field]).not.toBe(before);
  }
  for (const [id, value] of [["homeFont", "Arial"], ["homeFontSize", "18.25"]]) {
    const input = menu(id);
    await changes(id, async () => {
      await input.fill(value);
      await input.press("Enter");
    });
  }
  await expect(menu("homeFontSize")).toHaveValue("18.25");
  await button("选择字号").click();
  await expect(menu("homeSizeChoices").getByRole("button", { name: "10.5", exact: true })).toBeVisible();
  await changes("字号预设", () => menu("homeSizeChoices").getByRole("button", { name: "28", exact: true }).click());
  await expect(menu("homeFontSize")).toHaveValue("28");
  await button("选择字体").click();
  const fonts = menu("homeFontChoices");
  await expect(fonts.getByText("所有字体", { exact: true })).toBeVisible();
  const unlistedFonts = await fonts.evaluate(async (element) => {
    const { fonts, installed } = await cmd({ op: "fontFamilies" });
    const names = new Set([...element.querySelectorAll("button")].map((node) => node.dataset.family.toLowerCase()));
    const aliases = new Map(installed.map((f) => [f.display.toLowerCase(), f.name]));
    return [...fonts, ...installed.map((f) => f.name)].filter((name) =>
      !names.has((aliases.get(name.toLowerCase()) ?? name).toLowerCase()));
  });
  assert.deepEqual(unlistedFonts, []);
  const calibri = fonts.locator('button[data-family="Calibri"]').last();
  const beforePreview = await canvas.evaluate(() => state.rev);
  await calibri.hover();
  await fonts.getByText("所有字体", { exact: true }).hover();
  assert.equal(await canvas.evaluate(() => state.rev), beforePreview);
  await changes("PPTX 字体清单", () => calibri.click());
  await expect(menu("homeFont")).toHaveValue("Calibri");
  await button("字体颜色").click();
  const color = menu("homeColorMenu");
  await expect(color.getByRole("group", { name: "主题颜色" }).getByRole("button")).toHaveCount(60);
  await expect(color.getByRole("button", { name: "无颜色" })).toHaveCount(0);
  await color.getByRole("button", { name: "更多颜色" }).click();
  await menu("homeCustomColorHex").fill("#2255cc");
  await changes("自选字体颜色", () => menu("homeCustomColorDialog").getByRole("button", { name: "应用" }).click());
  assert.equal((await readSelected()).run.color.toLowerCase(), "#2255cc");
  assert.equal(await swatch("homeColor"), "rgb(34, 85, 204)");
  await button("文字高亮").click();
  const highlight = menu("homeHighlightMenu");
  await expect(highlight.getByRole("group", { name: "最近使用" }).getByRole("button", { name: "#2255CC" })).toBeVisible();
  await changes("标准高亮颜色", () => highlight.getByRole("group", { name: "标准色" }).getByRole("button", { name: "#00B0F0" }).click());
  assert.equal((await readSelected()).run.highlight.color.toLowerCase(), "#00b0f0");
  assert.equal(await swatch("homeHighlight"), "rgb(0, 176, 240)");
  await ribbon.screenshot({ path: join(work, "开始工具栏.png") });
  await button("文字高亮").click();
  await changes("清除高亮", () => highlight.getByRole("button", { name: "无颜色" }).click());
  assert.equal((await readSelected()).run.highlight?.color ?? null, null);
  assert.equal(await swatch("homeHighlight"), "rgb(0, 176, 240)");
  await changes("清除文字格式", () => button("清除文字格式").click());
  await button("格式刷").click();
  await expect(button("格式刷")).toHaveAttribute("aria-pressed", "true");
  await changes("格式刷", () => canvas.getByRole("button", { name: "超级单兵：端到端能力覆盖", exact: true }).click());
  await expect(button("格式刷")).toHaveAttribute("aria-pressed", "false");
  expect((await readSelected()).run.font).toBe("Calibri");
  await button("字符间距").click();
  await expect(menu("homeSpacingMenu").getByRole("button", { name: "正常" })).toHaveAttribute("aria-pressed", "true");
  await changes("字符间距预设", () => menu("homeSpacingMenu").getByRole("button", { name: "稀疏" }).click());
  await button("字符间距").click();
  await expect(menu("homeSpacingMenu").getByRole("button", { name: "稀疏" })).toHaveAttribute("aria-pressed", "true");
  await menu("homeSpacingMenu").getByRole("button", { name: "自定义字符间距" }).click();
  const spacing = menu("homeSpacingDialog").getByLabel("字符间距（pt）", { exact: true });
  await changes("字符间距", async () => {
    await spacing.fill("1.2");
    await menu("homeSpacingDialog").getByRole("button", { name: "应用" }).click();
  });
  const paragraphControl = async (label) => {
    const tools = menu("homeParagraphControls");
    if (!(await tools.isVisible())) await button("段落").click();
    return tools.getByRole("button", { name: label, exact: true });
  };
  await expect(inspector.getByRole("heading", { name: "修改记录" })).toHaveCount(0);
  await changes("段落居中", async () => (await paragraphControl("居中")).click());
  await (await paragraphControl("项目符号")).click();
  await expect(menu("homeBulletMenu").locator(".paragraph-marker-grid button")).toHaveCount(8);
  await expect(menu("homeBulletMenu").getByRole("button", { name: "菱形", exact: true })).toHaveCSS("display", "grid");
  await menu("homeBulletMenu").screenshot({ path: join(work, "段落项目符号.png") });
  await changes("项目符号预设", () => menu("homeBulletMenu").getByRole("button", { name: "菱形", exact: true }).click());
  await (await paragraphControl("编号")).click();
  await expect(menu("homeNumberMenu").locator(".paragraph-marker-grid button")).toHaveCount(8);
  await menu("homeNumberMenu").screenshot({ path: join(work, "段落编号.png") });
  await changes("编号预设", () => menu("homeNumberMenu").getByRole("button", { name: "括号编号", exact: true }).click());
  await (await paragraphControl("行距")).click();
  await expect(menu("homeParagraphSpacingMenu").getByRole("button", { name: "1.3 倍行距" })).toBeVisible();
  await menu("homeParagraphSpacingMenu").screenshot({ path: join(work, "段落行距.png") });
  await menu("homeParagraphSpacingMenu").getByRole("button", { name: "自定义行距" }).click();
  await menu("homeParagraphSpacing").locator('[name="line"]').fill("1.5");
  await changes("自定义行距", () => menu("homeParagraphSpacing").getByRole("button", { name: "应用" }).click());
  const sampleId = await canvas.evaluate(async () => {
    const result = await cmd({ op: "textbox", path: "/slide[" + (page + 1) + "]",
      version: state.orderVersion, text: "批量甲\n批量乙\n批量丙" });
    receive(result);
    render();
    select(objects(state.deck.slides[page]).find(({ id }) => id === result.insertedObject));
    return selected;
  });
  const sampleShape = canvas.locator(`.shape[data-object-id="${sampleId}"]`);
  const selectionFrame = canvas.locator(`.shape[data-object-id="${sampleId}"] + .transform-controls`);
  await expect(selectionFrame).toBeVisible();
  const frameRect = await selectionFrame.boundingBox();
  await sampleShape.locator("[data-editable-run]").first().click();
  const inlineText = sampleShape.locator("[data-inline-text]");
  await expect(inlineText).toBeFocused();
  await expect(inlineText).toHaveCSS("outline-style", "none");
  assert.deepEqual(await selectionFrame.boundingBox(), frameRect);
  await inlineText.press("Escape");
  await canvas.evaluate(() => setCanvasTextMode(selected));
  const paragraphs = canvas.locator("[data-canvas-text-range] [data-text-paragraph]");
  await expect(paragraphs).toHaveCount(3);
  await paragraphs.first().evaluate((first) => {
    const range = document.createRange();
    range.setStart(first.querySelector("span").firstChild, 1);
    range.setEnd(first.nextElementSibling.querySelector("span").firstChild, 2);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const aligned = () => canvas.evaluate((_, id) => {
    const object = objects(state.deck.slides[page]).find((item) => item.id === id);
    return (object.paragraphs ?? [object.plainFlow]).map((paragraph) => paragraph.align);
  }, sampleId);
  const previousAlignment = await aligned();
  await changes("跨段分散对齐", async () => (await paragraphControl("分散对齐")).click());
  assert.deepEqual(await aligned(), ["dist", "dist", previousAlignment[2]]);
  await changes("跨段格式一次撤销", () => button("撤销").click());
  assert.deepEqual(await aligned(), previousAlignment);
  await changes("跨段格式一次重做", () => button("重做").click());
  assert.deepEqual(await aligned(), ["dist", "dist", previousAlignment[2]]);
  await paragraphs.nth(1).evaluate((paragraph) => {
    window.getSelection().collapse(paragraph.querySelector("span").firstChild, 1);
  });
  await changes("光标只改变所在段落", async () => (await paragraphControl("右对齐")).click());
  assert.deepEqual(await aligned(), ["dist", "r", previousAlignment[2]]);
  await canvas.press("Escape");
  await canvas.evaluate((_, id) => {
    setCanvasTextMode(null);
    window.getSelection().removeAllRanges();
    select(objects(state.deck.slides[page]).find((object) => object.id === id));
  }, sampleId);
  await changes("选中文本框时修改全部段落", async () => (await paragraphControl("两端对齐")).click());
  assert.deepEqual(await aligned(), ["just", "just", "just"]);
  await changes("增加段落缩进", async () => (await paragraphControl("增加缩进")).click());
  await changes("减少段落缩进", async () => (await paragraphControl("减少缩进")).click());
  await (await paragraphControl("行距")).click();
  await changes("套用行距预设", () => menu("homeParagraphSpacingMenu").getByRole("button", { name: "1.3 倍行距" }).click());
  await (await paragraphControl("文字分栏")).click();
  await changes("文字分栏", () => menu("homeTextColumnsMenu").getByRole("button", { name: "2 栏", exact: true }).click());
  await (await paragraphControl("文字垂直对齐")).click();
  await changes("文字垂直对齐", () => menu("homeTextAnchorMenu").getByRole("button", { name: "垂直居中" }).click());
  await main.setViewportSize({ width: 2020, height: 910 });
  await resize(1320);
  await expect(ribbon.locator("#homeParagraphControls")).toBeVisible();
  await ribbon.screenshot({ path: join(work, "段落工具栏.png") });
  await main.setViewportSize({ width: 1770, height: 910 });
  await resize(1100);
  for (const [label, id] of [["自由绘制", "drawFreeform"], ["贝塞尔曲线", "drawBezier"]]) {
    await button("绘图").click();
    await menu("homeDrawMenu").getByRole("button", { name: label }).click();
    await expect(menu(id)).toHaveAttribute("aria-pressed", "true");
    const overlay = canvas.locator(".freeform-overlay");
    if (id === "drawBezier") {
      const box = await overlay.boundingBox();
      assert.ok(box);
      await main.mouse.move(box.x + 40, box.y + 40);
      await main.mouse.down();
      await main.mouse.move(box.x + 65, box.y + 56, { steps: 3 });
      await main.mouse.up();
    } else {
      await overlay.click({ position: { x: 40, y: 40 } });
    }
    await overlay.click({ position: { x: 130, y: 80 } });
    await changes(label, () => canvas.press("Enter"));
    await expect(overlay).toBeHidden();
  }
  await button("绘图").click();
  await menu("homeDrawMenu").getByRole("button", { name: "框选批注" }).click();
  await expect(menu("region")).toHaveAttribute("aria-pressed", "true");
  await canvas.press("Escape");
  await expect(menu("region")).toHaveAttribute("aria-pressed", "false");
  await button("动画").click();
  const animationPane = menu("inspector").locator("#animationsDialog");
  await expect(animationPane).toBeVisible();
  await expect(menu("inspectorSections")).toBeHidden();
  assert.equal(await animationPane.evaluate((node) => node.matches(":modal")), false);
  await menu("animationAddOptions").locator("summary").click();
  await changes("动画", () => menu("addAnimation").click());
  await expect(animationPane).toBeVisible();
  await menu("closeInspector").click();
  await expect(animationPane).toBeHidden();
  await button("页面设置").click();
  const preset = menu("homePagePreset");
  await expect(menu("homePageDialog")).toHaveCSS("border-top-left-radius", "16px");
  await expect(preset).toHaveCSS("border-top-left-radius", "8px");
  await expect(preset).toHaveCSS("appearance", "base-select");
  await preset.selectOption(await preset.inputValue() === "standard" ? "wide" : "standard");
  await changes("页面设置", () => menu("homePageForm").getByRole("button", { name: "应用" }).click());
  await changes("撤销", () => button("撤销").click());
  await changes("重做", () => button("重做").click());
  await button("插入").click();
  await menu("homeInsertMenu").getByRole("button", { name: "表格", exact: true }).click();
  const tableGrid = menu("insertTableGrid");
  const tableCell = tableGrid.getByRole("button", { name: "2 行 4 列", exact: true });
  await tableCell.hover();
  await expect(tableGrid.locator("[data-highlight]")).toHaveCount(8);
  const beforeTable = await revision();
  await tableCell.click();
  await expect(placement).toBeVisible();
  assert.equal(await revision(), beforeTable);
  await dragToPlace("拖放网格表格");
  assert.deepEqual(await canvas.evaluate(() => {
    const table = state.deck.slides[page].tables.at(-1);
    return [table.rows.length, table.rows[0].length];
  }), [2, 4]);
  assert.ok(await canvas.evaluate(() => {
    const deck = state.deck;
    const size = [deck.width, deck.height, deck.width, deck.height];
    return deck.slides[page].tables.at(-1).bounds.every((value, index) =>
      Math.abs(value / size[index] - [0.2, 0.2, 0.28, 0.24][index]) < 0.005);
  }));
  const firstCell = await canvas.evaluate(() => state.deck.slides[page].tables.at(-1).rows[0][0].id);
  await canvas.locator(`[data-object-id="${firstCell}"]`).click({ button: "right" });
  const cellContext = main.getByRole("menu", { name: "表格菜单" });
  await expect(cellContext.getByRole("menuitem", { name: /^编辑单元格/ })).toBeVisible();
  await expect(cellContext.getByRole("menuitem", { name: "编辑动画" })).toHaveCount(0);
  await cellContext.getByRole("menuitem", { name: "行与列", exact: true }).press("ArrowRight");
  await changes("右键插入表格行", () => main.getByRole("menuitem", { name: "下方插入行", exact: true }).click());
  assert.equal(await canvas.evaluate(() => state.deck.slides[page].tables.at(-1).rows.length), 3);
  await button("插入").click();
  await menu("homeInsertMenu").getByRole("button", { name: "表格", exact: true }).press("ArrowRight");
  await menu("insertTableMenu").getByRole("button", { name: "自定义行列数" }).click();
  await expect(menu("tableDialog")).toBeVisible();
  await menu("confirmTable").click();
  await dragToPlace("拖放自定义表格");
  for (const [label, input, mime, name, buffer] of [
    ["图片", "pictureFile", "image/png", "pixel.png", Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64")],
    ["音频", "mediaFile", "audio/wav", "tone.wav", makeWav()],
  ]) {
    await button("插入").click();
    const chooser = main.waitForEvent("filechooser");
    await menu("homeInsertMenu").getByRole("button", { name: label, exact: true }).click();
    const file = await chooser;
    expect(await file.element().getAttribute("id")).toBe(input);
    await changes(label, () => file.setFiles({ name, mimeType: mime, buffer }));
  }
  await button("插入").click();
  await menu("homeInsertMenu").getByRole("button", { name: "图表", exact: true }).click();
  await menu("homeChartMenu").getByRole("button", { name: "柱状图", exact: true }).hover();
  await changes("图表", () => variants.getByRole("button", { name: "簇状柱形图", exact: true }).click());
  await button("形状").click();
  const gallery = menu("homeShapeChoices");
  await expect(gallery).toHaveAttribute("data-fitted", "");
  const groups = await gallery.evaluate((element) => [...element.querySelectorAll("section:not([data-recent])")].map((group) => ({
    name: group.querySelector("h4").textContent,
    icons: [...group.querySelectorAll("button")].map((button) => {
      const icon = button.querySelector("svg");
      const bounds = icon.getBBox();
      const viewport = icon.viewBox.baseVal;
      return {
        kind: button.dataset.optionValue,
        name: button.getAttribute("aria-label"),
        artwork: icon.innerHTML,
        viewBox: icon.getAttribute("viewBox"),
        width: icon.getBoundingClientRect().width,
        extent: Math.max(bounds.width, bounds.height) / viewport.width,
        centered: Math.abs(bounds.x + bounds.width / 2 - viewport.x - viewport.width / 2) < 0.01 &&
          Math.abs(bounds.y + bounds.height / 2 - viewport.y - viewport.height / 2) < 0.01,
        stroke: getComputedStyle(icon).stroke,
      };
    }),
  })));
  const previews = groups.flatMap((group) => group.icons);
  assert.equal(previews.length, await gallery.evaluate(() =>
    [...document.querySelectorAll("#insertShape option")].filter((option) =>
      option.value && !option.disabled && !option.hidden).length + 9));
  assert.ok(previews.length > 120);
  assert.deepEqual(previews.filter(({ width, extent, centered, artwork, stroke }) =>
    Math.abs(width - 24) > 0.1 || extent < 0.72 || extent > 0.74 || !centered ||
    stroke === "none" || /NaN|Infinity/.test(artwork))
    .map(({ kind }) => kind), []);
  assert.equal(new Set(previews.map(({ kind }) => kind)).size, previews.length);
  writeShapeGalleryAtlas(work, groups);
  await menu("homeShapeMenu").screenshot({ path: join(work, "形状菜单.png") });
  for (const group of groups) {
    const seen = new Map();
    for (const icon of group.icons) {
      const artwork = icon.artwork + icon.viewBox;
      assert.ok(!seen.has(artwork), `${group.name}: ${icon.kind} duplicates ${seen.get(artwork)}`);
      seen.set(artwork, icon.kind);
    }
  }
  console.log(`逐项核对 ${previews.length} 个矢量形状图标`);
  const rectangle = menu("homeShapeMenu").getByRole("button", { name: "矩形", exact: true });
  const beforeShape = await revision();
  await rectangle.click();
  await expect(placement).toBeVisible();
  assert.equal(await revision(), beforeShape);
  await canvas.press("Escape");
  await expect(placement).toBeHidden();
  await button("形状").click();
  await rectangle.click();
  await changes("单击插入矩形", () => placement.click({ position: { x: 30, y: 30 } }));
  await button("形状").click();
  await rectangle.click();
  await dragToPlace("拖放矩形", [0.55, 0.47, 0.31, 0.25]);
  assert.ok(await canvas.evaluate(() => {
    const shape = state.deck.slides[page].shapes.find((item) => item.id === selected);
    return Math.abs(shape.x / state.deck.width - 0.31) < 0.005 &&
      Math.abs(shape.h / state.deck.height - 0.22) < 0.005;
  }));
  await selectionTools.getByRole("button", { name: "打开属性" }).click();
  await inspector.getByRole("button", { name: "填充与边框", exact: true }).click();
  const paint = menu("inspectorPaint");
  const fill = paint.getByRole("group", { name: "填充", exact: true });
  const border = paint.getByRole("group", { name: "边框", exact: true });
  await expect(fill.getByRole("radio", { name: "纯色填充" })).toBeChecked();
  await expect(border.getByRole("radio", { name: "纯色边框" })).toBeChecked();
  await expect(inspector).toHaveCSS("border-top-left-radius", "8px");
  const options = fill.getByRole("radio");
  const radioPositions = await options.evaluateAll((nodes) =>
    nodes.map((node) => { const { x, y } = node.getBoundingClientRect(); return [x, y]; }));
  assert.ok(radioPositions.every(([x, y], index, first) =>
    Math.abs(x - first[0][0]) < 1 && (index === 0 || y > first[index - 1][1])));
  const transparency = fill.getByRole("spinbutton", { name: "填充透明度 (%)", exact: true });
  await changes("形状填充透明度", async () => {
    await transparency.fill("25");
    await transparency.press("Tab");
  });
  await expect(fill.getByRole("slider", { name: "填充透明度滑杆" })).toHaveValue("25");
  assert.equal(await canvas.evaluate(() =>
    objects(state.deck.slides[page]).find((object) => object.id === selected).geometry.fillOpacity), 0.75);
  await changes("形状透明度滑杆", () => fill.getByRole("slider", { name: "填充透明度滑杆" }).press("ArrowRight"));
  await expect(transparency).toHaveValue("25.1");
  await expect(fill.getByRole("slider", { name: "填充透明度滑杆" })).toBeFocused();
  await changes("形状填充颜色", () => fill.getByLabel("填充颜色", { exact: true }).fill("#b9d8ef"));
  await changes("形状边框线型", () => border.getByLabel("边框线条类型").selectOption("dash"));
  await expect(border.locator(".inspector-dash line")).toHaveAttribute("stroke-dasharray", "6 4.5");
  await paint.locator("summary").filter({ hasText: /^填充$/ }).click();
  await expect(transparency).toBeHidden();
  await changes("形状边框粗细", async () => {
    const width = border.getByRole("spinbutton", { name: "边框线条粗细 (pt)" });
    await width.fill("0.8");
    await width.press("Tab");
  });
  await expect(transparency).toBeHidden();
  await paint.locator("summary").filter({ hasText: /^填充$/ }).click();
  await expect(transparency).toBeVisible();
  const navigation = inspector.locator(".inspector-navigation");
  const navigationPosition = () => navigation.getByRole("button", { name: "形状" })
    .evaluate((node) => { const { x, y } = node.getBoundingClientRect(); return [x, y]; });
  const initialPosition = await navigationPosition();
  await navigation.getByRole("button", { name: "效果" }).click();
  assert.deepEqual(await navigationPosition(), initialPosition);
  await navigation.getByRole("button", { name: "填充与边框" }).click();
  assert.deepEqual(await navigationPosition(), initialPosition);
  await changes("形状渐变填充", () => fill.getByRole("radio", { name: "渐变填充" }).check());
  await expect(fill.getByRole("button", { name: "线性渐变" })).toHaveAttribute("aria-pressed", "true");
  const stops = fill.getByRole("group", { name: "填充渐变色标" });
  await expect(stops.getByRole("button")).toHaveCount(2);
  await changes("添加渐变色标", () => fill.getByRole("button", { name: "添加色标" }).click());
  await expect(stops.getByRole("button", { name: /50%/ })).toHaveAttribute("aria-pressed", "true");
  await changes("移除渐变色标", () => fill.getByRole("button", { name: "移除色标" }).click());
  await expect(stops.getByRole("button")).toHaveCount(2);
  const scrollBody = inspector.locator("#inspectorBody");
  assert.ok(await scrollBody.evaluate((body) => { body.scrollTop = 200; return body.scrollTop; }));
  assert.deepEqual(await navigationPosition(), initialPosition);
  await scrollBody.evaluate((body) => { body.scrollTop = 0; });
  await inspector.screenshot({ path: join(work, "PPT 渐变属性.png") });
  await changes("恢复纯色填充", () => fill.getByRole("radio", { name: "纯色填充" }).check());
  await scrollBody.evaluate((body) => { body.scrollTop = 0; });
  await inspector.screenshot({ path: join(work, "PPT 形状属性栏.png") });
  await resize(750);
  await expect.poll(() => inspector.evaluate((panel) => panel.clientWidth)).toBeLessThan(210);
  assert.ok(await inspector.evaluate((panel) => panel.scrollWidth <= panel.clientWidth + 1));
  await inspector.screenshot({ path: join(work, "PPT 窄栏属性.png") });
  await resize(1100);
  await inspector.getByRole("button", { name: "关闭属性" }).click();
  await button("形状").click();
  await menu("homeShapeMenu").getByRole("button", { name: "椭圆", exact: true }).click();
  await dragToPlace("拖动中显示椭圆", undefined, async () => {
    const graphic = placement.locator("canvas.shape-geometry");
    await expect(graphic).toBeVisible();
    assert.deepEqual(await graphic.evaluate((item) => {
      const ctx = item.getContext("2d");
      return [[0.12, 0.12], [0.5, 0.5]].map(([x, y]) =>
        ctx.getImageData(Math.floor(item.width * x), Math.floor(item.height * y), 1, 1).data[3]);
    }), [0, 255]);
    await main.screenshot({ path: join(work, "拖动椭圆.png") });
  });
  await button("形状").click();
  await menu("homeShapeMenu").getByRole("button", { name: "直线", exact: true }).click();
  await dragToPlace("反向拖放直线", [0.6, 0.53, 0.3, 0.31], async () => {
    await expect(placement.locator("path")).toHaveAttribute("d", /^M .+ L .+/);
  });
  assert.ok(await canvas.evaluate(() => {
    const [x1, y1, x2, y2] = state.deck.slides[page].shapes.find((item) => item.id === selected).endpoints;
    return x1 > x2 && y1 > y2;
  }));
  const inline = canvas.getByRole("textbox", { name: "在幻灯片上编辑文字" });
  await button("文本框").click();
  await changes("横排文本框", () => menu("insertTextBoxMenu").getByRole("button", { name: "横排文本框" }).click());
  await expect(inline).toBeFocused();
  await changes("原位编辑横排文本框", async () => { await inline.fill("原位验收文字"); await inline.press("Enter"); });
  await canvas.getByRole("button", { name: "原位验收文字", exact: true }).click();
  await expect(inline).toBeFocused();
  await inline.press("Escape");
  await button("文本框").click();
  await changes("竖排文本框", () => menu("insertTextBoxMenu").getByRole("button", { name: "竖排文本框" }).click());
  await expect(inline).toBeFocused();
  assert.equal(await canvas.evaluate(() => objects(state.deck.slides[page]).find((o) => o.id === selected).textboxBody.orientation), "eaVert");
  await canvas.focus();
  await button("更多").click();
  const paste = menu("pasteText");
  await paste.evaluate(() => {
    window.addEventListener("message", function supplyFixture(event) {
      if (event.source !== parent || event.data?.kind !== "aaw:presentation:clipboard-result") return;
      event.data.ok = true;
      event.data.text = "剪贴板验收";
      window.removeEventListener("message", supplyFixture, true);
    }, true);
  });
  await changes("粘贴", () => paste.click());
  await resize(530);
  await button("字体").click();
  assert.ok(await verifyTypographyGrid(), "窄栏字体菜单复用两排网格");
  assert.equal(await menu("homeFontMenu").getByRole("button", { name: "选择字体" }).evaluate(
    (field) => getComputedStyle(field, "::after").content), "none");
  assert.equal(await menu("homeHighlight").evaluate(
    (field) => getComputedStyle(field, "::after").borderBottomWidth), "0px");
  await menu("homeFontMenu").screenshot({ path: join(work, "窄栏字体工具.png") });
  await menu("homeFontMenu").evaluate((popover) => popover.hidePopover());
  await button("更多").click();
  await menu("homeOverflowItems").getByRole("button", { name: "打印", exact: true }).click();
  const print = menu("homePrintDialog");
  await print.locator("#homePrintScope").selectOption("current");
  await canvas.evaluate(() => {
    window.print = () => {
      document.body.dataset.printCount = String(document.querySelectorAll(".home-print-pages > .sheet").length);
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await print.getByRole("button", { name: "打印", exact: true }).click();
  await expect(editor.locator("body")).toHaveAttribute("data-print-count", "1");
  assert.equal(await ribbon.getByRole("button", { name: "更多", exact: true }).count(), 1);
}

function writeShapeGalleryAtlas(work, groups) {
  const escape = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const columns = 8;
  const cellWidth = 133;
  const cellHeight = 60;
  const width = columns * cellWidth + 24;
  let top = 22;
  const entries = [];
  for (const group of groups) {
    entries.push(`<text class="category" x="12" y="${top + 14}">${escape(group.name)}</text>`);
    top += 25;
    group.icons.forEach((icon, index) => {
      const x = 12 + (index % columns) * cellWidth;
      const y = top + Math.floor(index / columns) * cellHeight;
      entries.push(`<svg x="${x + 55}" y="${y + 3}" width="24" height="24" viewBox="${icon.viewBox}" class="shape-gallery-icon">${icon.artwork}</svg>
        <text x="${x + 67}" y="${y + 43}" text-anchor="middle" textLength="${Math.min(118, icon.name.length * 11)}" lengthAdjust="spacingAndGlyphs">${escape(icon.name)}</text>`);
    });
    top += Math.ceil(group.icons.length / columns) * cellHeight + 8;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${top + 8}" viewBox="0 0 ${width} ${top + 8}">
    <rect width="100%" height="100%" fill="white"/>
    <style>
      text { font: 12px "Microsoft YaHei",sans-serif; fill: #25303b }
      .category { font-size: 14px; font-weight: 600; }
      .shape-gallery-icon { color: #252c36; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
      .shape-gallery-icon path { vector-effect: non-scaling-stroke; }
      .shape-gallery-icon .gallery-detail { stroke-width: .85; }
    </style>
    ${entries.join("\n")}
  </svg>`;
  writeFileSync(join(work, "形状图册.svg"), svg);
}

function makeWav() {
  const buffer = Buffer.alloc(1644);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  return buffer;
}

module.exports = { verifyHomeCommands };
