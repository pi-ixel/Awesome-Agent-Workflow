import { expect, test, type Locator, type Page } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

async function expectInsetEdges(
  layer: Locator,
  source: "backdrop" | "wallpaper" = "backdrop",
) {
  if (source === "wallpaper") {
    // 固定分区的磨砂只能读取原始色带，不能在局部重绘时读回上一帧。
    await expect(layer).toHaveCSS("backdrop-filter", "none");
    await expect(layer).toHaveCSS(
      "background-image",
      /glass-(dark|warm)-frosted/,
    );
    await expect(layer).toHaveCSS("background-attachment", /fixed/);
    // 每一层都要覆盖透明边框。只要一层从内边缘开始平铺，拖动就可能按每个宽度缓存整张纹理。
    await expect(layer).toHaveCSS(
      "background-origin",
      /^border-box(, border-box)*$/,
    );
    await expect(layer).toHaveCSS(
      "background-repeat",
      /^no-repeat(, no-repeat)*$/,
    );
    // 切换时底色直接参与插值，静止态也要保留同一透明度。
    const opacity = (await color(layer, "background-color"))[3];
    expect(opacity).toBeGreaterThan(0.25);
    expect(opacity).toBeLessThan(0.7);
  } else {
    await expect(layer).toHaveCSS("backdrop-filter", /blur/);
  }
  // 只按颜色函数外的逗号分离投影，任意外扩距离都有可能留下矩形边界。
  const shadows = await layer.evaluate((node) =>
    getComputedStyle(node).boxShadow.split(/,(?![^()]*\))/),
  );
  for (const shadow of shadows) expect(shadow).toContain("inset");
}

// 在无文字的窄带上逐行或逐列取样。孤立的亚像素噪声可忽略，贯穿整条的直线不行。
async function largestStep(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
  vertical = true,
) {
  const png = await page.screenshot({ clip, scale: "css" });
  return page.evaluate(
    async ({ data, vertical }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      const canvas = document.createElement("canvas");
      const w = (canvas.width = image.width);
      const h = (canvas.height = image.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, w, h).data;
      let largest = 0;
      const length = vertical ? w : h;
      const depth = vertical ? h : w;
      for (let i = 1; i < length; i++) {
        let delta = 0;
        for (let j = 0; j < depth; j++) {
          const k = 4 * (vertical ? j * w + i : i * w + j);
          const prev = k - 4 * (vertical ? 1 : w);
          for (let c = 0; c < 3; c++) {
            delta += Math.abs(pixels[k + c]! - pixels[prev + c]!);
          }
        }
        largest = Math.max(largest, delta / depth);
      }
      return largest;
    },
    { data: png.toString("base64"), vertical },
  );
}

for (const theme of ["暗夜", "暖白"]) {
  test(`${theme} 玻璃跨栏拖拽不留下矩形色块，输入框与文件夹只保留外轮廓`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1920, height: 1152 });
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&file-references&fusion&activity-rail&composer-pet&glass-motion&git=changed",
    );
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const box = page.locator(".composer-card");
    const input = page.locator("[data-composer-dock] > [data-chat-input]");
    await expect(input).toHaveCSS("padding-bottom", "16px");
    await button("设置").click();
    await button(theme).click();
    await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-glass-moving",
      "",
    );
    await button("关闭设置").click();
    await page.getByTestId("side-pane-toggle").click();
    const source = page.getByRole("treeitem", { name: "src" });
    await expect(source).toBeVisible();
    await expect(page.locator("[data-panel-slide]")).toHaveCount(0);
    const rect = (await box.boundingBox())!;
    const right = Math.round(rect.x + rect.width);
    const top = Math.round(rect.y);
    const strip = {
      x: Math.ceil(rect.x) + 16,
      y: top + 42,
      width: Math.floor(rect.width) - 32,
      height: 16,
    };
    const drawer = page.locator('[data-edge-drawer="right"]');
    const dock = (await drawer.boundingBox())!;
    const sidebar = (await page.locator(".workspace-sidebar").boundingBox())!;
    if (theme === "暖白") {
      // 取两栏朝向正文的直边，避免象牙纸上的高光与背景融为一体。
      for (const x of [sidebar.x + sidebar.width, dock.x]) {
        const edge = { x: Math.round(x) - 4, y: 320, width: 8, height: 96 };
        const contrast = (await largestStep(page, edge)) / 3;
        expect(contrast).toBeGreaterThan(18);
        expect(contrast).toBeLessThan(46);
      }
    }
    // 光晕透明区域不应再覆盖整个视口，固定定位仍然独立于面板滚动。
    const halo = await page.evaluate(() => {
      const style = getComputedStyle(document.body, "::before");
      return [style.position, style.width, style.height, style.backgroundImage];
    });
    expect(halo).toEqual([
      "fixed",
      "1008px",
      "144px",
      expect.stringContaining("radial-gradient"),
    ]);
    expect(rect.y + rect.height).toBeCloseTo(sidebar.y + sidebar.height, 0);
    expect(rect.y + rect.height).toBeCloseTo(dock.y + dock.height, 0);
    for (const pane of [page.locator(".workspace-sidebar"), box, drawer]) {
      await expectInsetEdges(pane, "wallpaper");
    }
    const preview = page.locator("[data-file-drag-preview]");
    const previewFilter = () =>
      preview.evaluate((el) => getComputedStyle(el, "::before").backdropFilter);
    const checkSurfaces = async () => {
      for (const area of [
        strip,
        { ...strip, x: Math.round(dock.x) + 44, width: 190 },
        { ...strip, x: 92, y: top - 100, width: 190 },
      ]) {
        expect(await largestStep(page, area)).toBeLessThan(5);
      }
    };
    await checkSurfaces();
    // 状态卡的左边界就是可能的重绘起点，展开后距输入框右端超过 300 像素。
    await page.getByRole("button", { name: /^展开会话状态/ }).click();
    const status = page.getByRole("region", { name: "会话状态", exact: true });
    await expectInsetEdges(status);
    const edge = (await status.boundingBox())!.x;
    expect(edge).toBeGreaterThan(strip.x);
    expect(right - edge).toBeGreaterThan(280);
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(right + 196, top - 99, { steps: 6 });
    await expect(preview).toBeVisible();
    expect(await previewFilter()).toBe("none");
    await checkSurfaces();
    // 预览还在文件栏时，让左沿进入两栏之间的间隙，随后移回文件栏。
    const tag = (await preview.boundingBox())!;
    await page.mouse.move(right + 10 + tag.width / 2, top - 96, { steps: 7 });
    expect(await largestStep(page, strip)).toBeLessThan(5);
    await page.mouse.move(right + 146, top - 95, { steps: 6 });
    expect(await largestStep(page, strip)).toBeLessThan(5);
    await page.mouse.move(right + 44, top + 29, { steps: 8 });
    await expect(box).toHaveAttribute("data-file-fusion", "");
    expect(await previewFilter()).toContain("blur(");
    // 磨砂只向接缝延伸，不能把标签外的正文和文件行一起模糊。
    expect(
      await preview.evaluate((el) =>
        parseFloat(getComputedStyle(el, "::before").right),
      ),
    ).toBeGreaterThanOrEqual(0);
    expect(
      await preview.evaluate(
        (el) => getComputedStyle(el, "::before").maskImage,
      ),
    ).toContain("gradient");
    // 标签宽度有分数像素。相邻的指针位置都要平滑，不能依赖特定的像素取整。
    for (const dx of [44, 45]) {
      if (dx !== 44) await page.mouse.move(right + dx, top + 29);
      await expect(box).toHaveAttribute("data-file-fusion", "");
      expect(
        await largestStep(page, {
          x: right - 26,
          y: top + 22,
          width: 42,
          height: 15,
        }),
      ).toBeLessThan(10);
    }
    await page.mouse.move(right - 170, top - 26, { steps: 8 });
    await expect(preview).toHaveAttribute("data-joined", "top");
    expect(
      await preview.evaluate((el) =>
        parseFloat(getComputedStyle(el, "::before").top),
      ),
    ).toBeGreaterThanOrEqual(0);
    expect(
      await largestStep(
        page,
        { x: right - 180, y: top - 7, width: 20, height: 20 },
        false,
      ),
    ).toBeLessThan(10);
    await page.mouse.move(right + 196, top - 99, { steps: 8 });
    await expect(box).not.toHaveAttribute("data-file-fusion");
    expect(await previewFilter()).toBe("none");
    await checkSurfaces();
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    await button("收起会话状态").click();
    await checkSurfaces();
    await source.hover();
    await page.mouse.down();
    await page.mouse.move(right + 44, top + 29, { steps: 8 });
    await expect(box).toHaveAttribute("data-file-fusion", "");
    await page.mouse.up();
    await expect(button("移除 src")).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(box).not.toHaveAttribute("data-file-fusion");
  });
}

for (const theme of ["暗夜", "暖白"]) {
  test(`${theme} 玻璃输入框在节日装饰下聚焦也不产生外扩暗框`, async ({
    page,
    context,
  }) => {
    const settings = await context.newPage();
    await settings.goto("/tests/visual/uiScaleFixture.html");
    await settings.getByRole("button", { name: theme, exact: true }).click();
    await settings.getByRole("switch", { name: "玻璃效果" }).press("Space");
    await page.clock.setFixedTime(new Date(2027, 0, 1, 10));
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?appearance&composer-pet&festival",
    );
    await page.getByRole("textbox", { name: "消息输入框" }).click();
    await expectInsetEdges(
      page.locator(
        '[data-composer-costume="new-year"] .composer-card:focus-within',
      ),
    );
  });

  test(`${theme} 玻璃浮层没有外扩暗框，模型提示只在截断时出现，用量条保留对比度`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    const settings = await context.newPage();
    await settings.goto("/tests/visual/uiScaleFixture.html");
    await settings.getByRole("button", { name: theme, exact: true }).click();
    await settings.getByRole("switch", { name: "玻璃效果" }).press("Space");
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?appearance&model-refresh&model-brand-icons&context-percent=5.6",
    );
    const stop = page.getByRole("button", { name: "停止", exact: true });
    await expect(stop).toBeVisible();
    await expect
      .poll(async () => (await color(stop, "background-color"))[3])
      .toBeLessThan(0.65);
    const meter = page.getByRole("progressbar", { name: "上下文占用" });
    await page.getByRole("button", { name: "上下文用量" }).hover();
    await expect(meter).toHaveAttribute("aria-valuenow", "5.6");
    const track = await color(meter, "background-color");
    expect(track[3]).toBeLessThan(0.6);
    const base = blend(track, await color(meter, "--color-glass-canvas"));
    const ink = await color(meter, "color");
    expect(ratio(ink, base)).toBeGreaterThanOrEqual(4.5);
    for (const tone of ["fill", "warn", "danger"]) {
      const fill = await color(meter, `--color-usage-meter-${tone}`);
      expect(ratio(ink, blend(fill, base))).toBeGreaterThanOrEqual(4.5);
    }
    await expect(meter.locator(":scope > span").first()).not.toHaveCSS(
      "background-image",
      "none",
    );
    const hint = page.getByRole("dialog", { name: "上下文容量" });
    await expectInsetEdges(hint);
    await page.getByRole("button", { name: "模型选择" }).click();
    const menu = page.getByRole("dialog", { name: "模型选择" });
    await expectInsetEdges(menu);
    const search = menu.getByRole("combobox");
    expect((await color(search, "background-color"))[3]).toBeLessThan(0.8);
    await menu.getByText("Claude-opus-5", { exact: true }).hover();
    await page.waitForTimeout(350);
    await expect(
      page.getByRole("tooltip", { name: "Claude-opus-5" }),
    ).toHaveCount(0);
    await menu.getByText(/^hw-DeEpSeEk/).hover();
    const tip = page.getByRole("tooltip", { name: /^hw-DeEpSeEk/ });
    await expect(tip).toBeVisible();
    const a = (await tip.boundingBox())!;
    const b = (await menu.boundingBox())!;
    expect(a.y + a.height <= b.y || a.y >= b.y + b.height).toBe(true);
  });

  test(`${theme} 玻璃文件拖拽融合、引用标签和发送胶囊保留半透明材质`, async ({
    page,
    context,
  }) => {
    test.setTimeout(60_000);
    const settings = await context.newPage();
    await settings.goto("/tests/visual/uiScaleFixture.html");
    await settings.getByRole("button", { name: theme, exact: true }).click();
    await settings.getByRole("switch", { name: "玻璃效果" }).press("Space");
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?appearance&send-morph&file-references&fusion",
    );
    const input = page.getByRole("textbox", { name: "消息输入框" });
    await input.fill("检查引用");
    const rect = (await page
      .locator("[data-workspace-file-drop]")
      .boundingBox())!;
    await page.getByRole("treeitem", { name: /sample.ts/ }).hover();
    await page.mouse.down();
    await page.mouse.move(rect.x + rect.width / 2, rect.y - 24, { steps: 6 });
    const joined = page.locator("[data-file-drag-preview][data-joined]");
    await expect(joined).toBeVisible();
    const alpha = await joined
      .locator("canvas")
      .evaluate(
        (node: HTMLCanvasElement) =>
          node
            .getContext("2d")!
            .getImageData(node.width / 2, node.height / 2, 1, 1).data[3]!,
      );
    expect(alpha).toBeGreaterThan(30);
    expect(alpha).toBeLessThan(245);
    await page.mouse.up();
    const chip = page
      .getByRole("button", { name: "移除 sample.ts" })
      .locator("..");
    await expect(chip).toBeVisible();
    expect((await color(chip, "background-color"))[3]).toBeLessThan(0.65);
    await page.getByRole("button", { name: "移除 sample.ts" }).click();
    const layer = page.locator("[data-send-morph-layer]");
    const start = Date.now();
    await page.clock.install({ time: new Date(start) });
    await page.clock.pauseAt(new Date(start + 1000));
    await input.press("Enter");
    await page.clock.runFor(200);
    const shape = layer.locator(":scope > div");
    await expect(shape).toBeVisible();
    expect(
      await shape.evaluate((el) => getComputedStyle(el, "::before").boxShadow),
    ).toContain("inset");
    await expect(shape).toHaveCSS("background-image", /\/ 0\./);
    await page.clock.runFor(550);
    await expect(layer).toBeHidden();
    await expect(page.locator("[data-user-message-bubble]")).toHaveText(
      "检查引用",
    );
  });
}

test("玻璃回复批注跨主题保留选区、半透明输入框及草稿", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const settings = await context.newPage();
  await settings.goto("/tests/visual/uiScaleFixture.html");
  await settings.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await page.goto("/tests/visual/replyQuotesFixture.html?appearance");
  await expect(page.locator("html")).toHaveClass(/theme-glass/);
  const reply = page.locator('[data-item-id="last"] p').last();
  await reply.scrollIntoViewIfNeeded();
  const box = (await reply.boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 110, box.y + 10, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "引用到输入框" }).click();
  const popup = page.getByRole("dialog", { name: "回复引用" });
  const draft = popup.getByRole("textbox");
  await draft.fill("检查引用");
  const quote = await popup.locator("blockquote").innerText();
  expect(quote.length).toBeGreaterThan(0);
  for (const theme of ["暖白", "暗夜"]) {
    await settings.getByRole("button", { name: theme, exact: true }).click();
    await expect(page.locator("html")).toHaveClass(
      theme === "暖白" ? /theme-warm/ : /^(?!.*theme-warm)/,
    );
    await expectInsetEdges(popup);
    const alpha = (await color(draft, "background-color"))[3];
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(0.8);
    await expect(draft).toHaveValue("检查引用");
    await expect(popup.locator("blockquote")).toHaveText(quote);
  }
});

test("长会话滚动时短标题和列表保持排版，提问刻度跟随当前阅读位置", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&long-navigation&long-reply&glass-motion",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await page.getByRole("button", { name: "关闭设置" }).click();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-glass-moving",
    "",
  );
  const log = page.getByRole("log", { name: "消息流" });
  const last = log.locator('[data-item-id="assistant-89"]');
  await expect(last.locator("h3").first()).toHaveCSS(
    "content-visibility",
    "visible",
  );
  await expect(last.locator("ul").first()).toHaveCSS(
    "content-visibility",
    "visible",
  );
  const active = page
    .getByRole("navigation", { name: "提问导航" })
    .locator('[aria-current="location"]');
  await log.hover();
  await page.mouse.wheel(0, -800);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  for (const row of [76, 59, 83]) {
    await log.locator(`[data-query-id="user-${row}"]`).evaluate((node) => {
      node.closest<HTMLElement>('[role="log"]')!.scrollTop =
        (node as HTMLElement).offsetTop - 20;
    });
    await expect(active).toHaveAttribute("data-query-row", String(row));
  }
  await page.getByRole("button", { name: "回到底部" }).click();
  await expect(active).toHaveAttribute("data-query-row", "89");
});

test("拖动长会话时跳过离屏回复，松手和取消都恢复排版并保留阅读点", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1660, height: 920 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&long-navigation&glass-motion",
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await page.getByRole("button", { name: "关闭设置" }).click();
  await page.getByTestId("side-pane-toggle").click();
  const log = page.getByRole("log", { name: "消息流" });
  const first = log.locator('[data-item-id="assistant-18"]');
  const reading = log.locator('[data-query-id="user-59"]');
  const current = log.locator('[data-item-id="assistant-59"]');
  await first.waitFor();
  await log.hover();
  await page.mouse.wheel(0, -800);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  await reading.evaluate((node) => {
    node.closest<HTMLElement>('[role="log"]')!.scrollTop =
      (node as HTMLElement).offsetTop - 20;
  });
  await expect(current).toBeInViewport();
  const y = () => reading.evaluate((node) => node.getBoundingClientRect().top);
  const initial = await y();
  for (const side of ["左", "右"]) {
    const divider = page.getByRole("separator", { name: `调整${side}栏宽度` });
    const { x, y: top, width, height } = (await divider.boundingBox())!;
    await page.mouse.move(x + width / 2, top + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + (side === "左" ? 60 : -80), top + height / 2, {
      steps: 6,
    });
    await expect(first).toHaveCSS("content-visibility", "auto");
    await expect(current).toHaveCSS("content-visibility", "visible");
    await expect
      .poll(() => y().then((value) => Math.abs(value - initial)))
      .toBeLessThan(2);
    if (side === "右") await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(first).toHaveCSS("content-visibility", "visible");
    await expect
      .poll(() => y().then((value) => Math.abs(value - initial)))
      .toBeLessThan(2);
  }
});

test("玻璃工作台保留信息流和输入区的标准、宽与全宽档位", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const settings = await context.newPage();
  await settings.goto("/tests/visual/uiScaleFixture.html?fields");
  await page.setViewportSize({ width: 2000, height: 920 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&appearance",
  );
  const turns = page.locator(".conversation-turns");
  const composer = page.locator(".composer-card");
  const right = page.getByTestId("side-pane-toggle");
  // 动画一开始右栏就变成 inert，按角色查询会过早判定为不可见。
  const panel = page.locator('[data-edge-drawer="right"]');
  const widthButton = (label: string) =>
    page.getByRole("button", { name: `内容宽度：${label}`, exact: true });
  const checkWidth = async (limit: number) => {
    await expect(turns).toHaveCSS("max-width", `${limit}px`);
    await expect(composer).toHaveCSS("max-width", `${limit}px`);
    await expect
      .poll(async () => {
        const [messages, input] = await Promise.all([
          turns.boundingBox(),
          composer.boundingBox(),
        ]);
        if (!messages || !input) return [];
        return [messages.width, input.width, Math.round(messages.x - input.x)];
      })
      .toEqual([limit, limit, 0]);
  };
  // 该长会话夹具从全宽开始，通过正式的宽度按钮切回默认值。
  await widthButton("全宽").click();
  await checkWidth(896);
  await settings.getByRole("switch", { name: "玻璃效果" }).press("Space");
  await expect(page.locator("html")).toHaveClass(/theme-glass/);
  for (const theme of ["暖白", "暗夜"]) {
    await settings.getByRole("button", { name: theme, exact: true }).click();
    await page.bringToFront();
    await expect(page.locator("html")).toHaveClass(
      theme === "暖白" ? /theme-warm/ : /^(?!.*theme-warm)/,
    );
    await checkWidth(896);
    await expect(widthButton("标准")).toHaveCSS("backdrop-filter", /blur/);
    await expect
      .poll(
        async () => (await color(widthButton("标准"), "background-color"))[3],
      )
      .toBeLessThan(0.7);
    await right.click();
    await expect(panel).toBeVisible();
    await expect(
      page.getByRole("separator", { name: "调整右栏宽度" }),
    ).toBeVisible();
    await expect(turns).toHaveCSS("max-width", "896px");
    await expect(composer).toHaveCSS("max-width", "896px");
    await right.click();
    // 右栏收起动画期间暂留原列宽，等面板释放这部分空间再量最终尺寸。
    await expect(right).toHaveAttribute("aria-pressed", "false");
    await expect(panel).toBeHidden();
    await page.getByRole("button", { name: "展开/收起侧边栏" }).click();
    await expect(page.locator("[data-workbench-shell]")).not.toHaveAttribute(
      "data-layout-moving",
      "true",
    );
    await checkWidth(896);
    await widthButton("标准").click();
    await checkWidth(1152);
    await widthButton("宽").click();
    await expect(turns).toHaveCSS("max-width", "none");
    await expect(composer).toHaveCSS("max-width", "none");
    await widthButton("全宽").click();
  }
  await checkWidth(896);
});

test("真实外观开关在两主题三档字号下同步先后打开的副窗，保留输入与焦点", async ({
  page,
  context,
}) => {
  const early = await context.newPage();
  await early.goto("/tests/visual/uiScaleFixture.html?secondary&fields");
  await page.goto("/tests/visual/uiScaleFixture.html?fields&syntax");
  const glass = page.getByRole("switch", { name: "玻璃效果", exact: true });
  await expect(glass).not.toBeChecked();
  const field = early.getByRole("textbox", { name: "普通文本", exact: true });
  await field.fill("副窗草稿");
  await field.focus();
  await glass.press("Space");
  await expect(early.locator("html")).toHaveClass(/theme-glass/);
  const late = await context.newPage();
  await late.goto("/tests/visual/uiScaleFixture.html?secondary");
  await expect(late.locator("html")).toHaveClass(/theme-glass/);
  for (const theme of ["暖白", "暗夜"])
    for (const size of [12, 14, 20]) {
      await page.getByRole("button", { name: theme, exact: true }).click();
      const font = page.getByRole("spinbutton", { name: "界面字号" });
      await font.fill(String(size));
      await font.press("Enter");
      for (const window of [early, late]) {
        await expect(window.locator("html")).toHaveCSS(
          "--ui-font-size",
          `${size}px`,
        );
        await expect(window.locator("html")).toHaveClass(/theme-glass/);
      }
      await expect(field).toHaveValue("副窗草稿");
      await expect(field).toBeFocused();
      await expect(page.getByLabel("代码高亮")).toBeVisible();
    }
  await glass.press("Space");
  for (const window of [early, late])
    await expect(window.locator("html")).not.toHaveClass(/theme-glass/);
});

test("切换玻璃保留终端输出与浮层中的批注草稿、选区和焦点", async ({
  page,
  context,
}) => {
  await page.goto("/tests/visual/uiScaleFixture.html?terminal");
  const rows = page.getByRole("tabpanel").locator(".xterm-rows");
  await expect(rows).toContainText("Desktop appearance test");
  const secondary = await context.newPage();
  await secondary.goto(
    "/tests/visual/uiScaleFixture.html?annotation-summary&secondary",
  );
  await secondary.getByRole("button", { name: "1 条评论" }).press("Enter");
  const surface = secondary.getByRole("dialog", { name: "文档评论" });
  await surface
    .getByRole("button", { name: "编辑批注 发布检查.md" })
    .press("Space");
  const draft = surface.getByRole("textbox", { name: "修改批注意见" });
  await draft.fill("玻璃切换保留草稿");
  await draft.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(0, 2),
  );
  const toggle = page.getByRole("switch", { name: "玻璃效果", exact: true });
  for (const theme of ["暖白", "暗夜"])
    for (const glass of [true, false]) {
      await page.getByRole("button", { name: theme, exact: true }).click();
      if ((await toggle.isChecked()) !== glass) await toggle.press("Space");
      await expect
        .poll(() =>
          secondary
            .locator("html")
            .evaluate((root) => root.classList.contains("theme-glass")),
        )
        .toBe(glass);
      await expect(draft).toBeFocused();
      await expect(draft).toHaveValue("玻璃切换保留草稿");
      expect(
        await draft.evaluate((node: HTMLTextAreaElement) => [
          node.selectionStart,
          node.selectionEnd,
        ]),
      ).toEqual([0, 2]);
      await expect(rows).toContainText("Desktop appearance test");
      if (glass) await expect(surface).not.toHaveCSS("backdrop-filter", "none");
      else await expect(surface).toHaveCSS("backdrop-filter", "none");
    }
  await page.getByRole("tabpanel").locator("textarea").press("x");
  await expect(rows).toContainText("$ x");
});

for (const theme of ["dark", "warm"])
  test(`${theme} 玻璃材质分层并保持实际合成背景下的文字对比度`, async ({
    page,
  }) => {
    await page.goto("/tests/visual/darkContrastFixture.html?" + theme);
    await page
      .locator("html")
      .evaluate((root) => root.classList.add("theme-glass"));
    const measured = await page.getByTestId("surface").evaluate((surface) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgb = (v: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = v;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].map((n, i) =>
          i === 3 ? n / 255 : n,
        );
      };
      const style = getComputedStyle(surface);
      const token = (n: string) => style.getPropertyValue(n).trim();
      const mix = (fg: number[], bg: number[]) =>
        [0, 1, 2].map((i) => fg[i]! * fg[3]! + bg[i]! * (1 - fg[3]!)).concat(1);
      const lum = (v: number[]) =>
        v
          .slice(0, 3)
          .map((n) => n / 255)
          .map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4))
          .reduce((s, n, i) => s + n * [0.2126, 0.7152, 0.0722][i]!, 0);
      const contrast = (a: number[], b: number[]) => {
        const values = [lum(a), lum(b)].sort((a, b) => a - b);
        return (values[1]! + 0.05) / (values[0]! + 0.05);
      };
      const backdrop = [
        token("--color-base"),
        `color-mix(in srgb,${token("--color-info-ink")} 22%,${token("--color-base")})`,
        `color-mix(in srgb,${token("--color-code-title")} 18%,${token("--color-base")})`,
        `color-mix(in srgb,${token("--color-code-builtin")} 12%,${token("--color-base")})`,
      ].map(rgb);
      const values: Record<string, number> = {};
      for (const fill of [
        "--glass-content-fill",
        "--glass-surface-fill",
        "--glass-sidebar-fill",
        "--glass-reading-fill",
      ])
        for (const ink of [
          "--color-ink",
          "--color-ink-soft",
          "--color-ink-mute",
          ...(fill === "--glass-reading-fill"
            ? [
                "--color-code-comment",
                "--color-code-keyword",
                "--color-code-string",
                "--color-code-builtin",
                "--color-diff-added-ink",
                "--color-diff-removed-ink",
              ]
            : []),
        ]) {
          values[fill + "/" + ink] = Math.min(
            ...backdrop.map((bg) => {
              const background = mix(rgb(token(fill)), bg);
              return contrast(mix(rgb(token(ink)), background), background);
            }),
          );
        }
      return {
        values,
        content: rgb(token("--glass-reading-fill"))[3],
        sidebar: rgb(token("--glass-sidebar-fill"))[3],
      };
    });
    expect(measured.content).toBeGreaterThan(measured.sidebar!);
    for (const [label, ratio] of Object.entries(measured.values))
      expect(ratio, label).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({
      path: `node_modules/.cache/glass-${theme}.png`,
      fullPage: true,
    });
  });
