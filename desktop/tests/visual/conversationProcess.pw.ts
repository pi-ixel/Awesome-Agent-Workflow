import { expect, test } from "@playwright/test";

for (const warm of [false, true]) {
  test(`过程行与正文对齐，扫光后恢复行色（${warm ? "暖白" : "暗夜"}）`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 730 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?process-rows",
    );
    const rows = page.locator("[data-work-group] > button");
    await expect(rows).toHaveCount(2);
    await page.evaluate(
      (warm) => document.documentElement.classList.toggle("theme-warm", warm),
      warm,
    );
    const reply = page.getByText("检查完成，继续核对文件。", { exact: true });
    const bodyColor = warm ? "rgb(51, 65, 85)" : "rgb(194, 194, 194)";
    const processColor = warm ? "rgb(146, 146, 146)" : "rgb(118, 118, 118)";
    await expect(reply).toHaveCSS("color", bodyColor);
    const left = await reply.evaluate(
      (node) => node.getBoundingClientRect().left,
    );
    for (const row of [rows.first(), rows.last()]) {
      await expect(row).toHaveCSS("color", processColor);
      await expect(row.locator("svg")).toHaveCount(2);
      const rects = await row.evaluate((node) =>
        Array.from(node.children, (element) => {
          const { left, right } = element.getBoundingClientRect();
          return { left, right };
        }),
      );
      const [icon, label, arrow] = rects;
      if (!icon || !label || !arrow)
        throw new Error("过程行缺少图标、标题或箭头");
      expect(icon.left).toBeCloseTo(left, 0);
      expect(label.left - icon.right).toBeCloseTo(8, 0);
      expect(arrow.left - label.right).toBeCloseTo(8, 0);
      expect(arrow.right).toBeLessThanOrEqual(
        await row.evaluate((n) => n.getBoundingClientRect().right + 1),
      );
    }
    const beam = rows.last().locator(".turn-status-shimmer");
    await expect(beam).toHaveCSS("animation-duration", "4s");
    expect(await beam.evaluate((n) => n.scrollWidth > n.clientWidth)).toBe(
      true,
    );
    await beam.evaluate((el) => {
      const animation = el.getAnimations()[0]!;
      animation.pause();
      animation.currentTime = 3000;
    });
    await expect(beam).toHaveCSS("background-position", /^0(?:%|px) 0px$/);
    await expect(beam).toHaveCSS("color", processColor);
    await rows.first().hover();
    await expect(rows.first().locator("svg").first()).toHaveCSS(
      "color",
      bodyColor,
    );
    await expect(beam).toHaveCSS("color", processColor);
    await rows.first().click();
    await page.mouse.move(1, 1);
    const group = page.locator("[data-work-group]").first();
    const lines = group.locator(".turn-process-row");
    await expect(lines).toHaveCount(5);
    for (const size of [13, 15, 16]) {
      await page.evaluate((size) => {
        document.documentElement.style.setProperty(
          "--ui-font-size",
          size + "px",
        );
      }, size);
      await expect(rows.first()).toHaveCSS("font-size", size + "px");
      const centers = await lines.evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.querySelector("svg")!.getBoundingClientRect();
          return rect.y + rect.height / 2;
        }),
      );
      expect(centers.slice(1).map((y, i) => y - centers[i]!)).toEqual([
        36, 36, 36, 36,
      ]);
    }
    const tool = group.locator('[data-item-kind="tool"] > button').first();
    await expect(tool.getByText(/执行失败/)).toHaveCSS("color", processColor);
    await tool.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(tool).toHaveCSS("color", bodyColor);
    await tool.press("Enter");
    await expect(page.getByLabel("工具输入", { exact: true })).not.toHaveCSS(
      "color",
      processColor,
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(beam).toHaveCSS("animation-name", "none");
    await expect(beam).toHaveCSS("background-image", "none");
    await expect(beam).toHaveCSS("-webkit-text-fill-color", processColor);
  });
}

test("窄窗口只压缩文件名，保留动作、增删数、末尾箭头及右键独立交互", async ({
  page,
}) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?process-rows&file-row",
  );
  const row = page.locator("[data-work-group] > .turn-process-row").last();
  await expect(row).toContainText("编辑了");
  await row.evaluate((node) => (node.style.width = "297px"));
  const file = row.locator("button[data-hint$='.ts']");
  await expect(file).toBeVisible();
  expect(
    await row.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(
    await row
      .getByText("编辑了")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(
    await file
      .locator("span")
      .evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  const plus = row.getByText("+1");
  await page.mouse.move(1, 1);
  const gray = await plus.evaluate((node) => getComputedStyle(node).color);
  await file.hover();
  await expect(plus).not.toHaveCSS("color", gray);
  await file.click({ button: "right" });
  await expect(page.getByText("复制文件路径", { exact: true })).toBeVisible();
  await expect(row.locator("button").first()).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.keyboard.press("Escape");
  await row.locator("button").last().press("Enter");
  await expect(row.locator("button").first()).toHaveAttribute(
    "aria-expanded",
    "true",
  );
});
test("带描述的 pending 命令在摘要与明细间只播放一次", async ({ page }) => {
  let requests = 0;
  page.on("request", (req) => {
    if (req.url().includes("/motion/terminal-32.webp")) requests++;
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?process-rows&stream-playback&pending-command",
  );
  const group = page.locator("[data-work-group]").last();
  const row = group.locator(":scope > button");
  const playing = page.locator("[data-work-playing]");
  await expect(playing).toHaveCount(1);
  await expect(row.locator("[data-work-playing]")).toHaveCount(1);
  await expect
    .poll(() =>
      playing.evaluate((el) => getComputedStyle(el, "::after").animationName),
    )
    .toBe("work-execute");
  await playing.evaluate((el) => {
    el.style.transform = "translateY(-200vh)";
  });
  await expect(playing).toHaveCount(0);
  await row.locator("[data-motion-icon]").evaluate((el) => {
    el.style.transform = "";
  });
  await expect(playing).toHaveCount(1);
  await row.press("Enter");
  await expect(row.locator("[data-work-playing]")).toHaveCount(0);
  await expect(playing).toHaveCount(1);
  expect(requests).toBe(1);
  for (const displayed of [false, true]) {
    await page.evaluate((detail) => {
      window.dispatchEvent(
        new CustomEvent("fixture-window-displayed", { detail }),
      );
    }, displayed);
    await expect(playing).toHaveCount(displayed ? 1 : 0);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(playing).toHaveCount(0);
});
test("减少动态效果不请求长图，资源失败时保留原图标", async ({ page }) => {
  let loads = 0;
  await page.route("**/motion/*.webp*", (route) => {
    loads++;
    return route.abort();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?process-rows",
  );
  const icon = page.locator('[data-motion-icon="execute"] svg');
  await expect(icon).toBeVisible();
  expect(loads).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(() => loads).toBe(1);
  await expect(icon).toHaveCSS("opacity", "1");
  await expect(page.locator("[data-work-playing]")).toHaveCount(0);
});
test("图标按实际像素换图，换图保持原有动画时间轴", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?process-rows",
  );
  const icon = page.locator("[data-work-playing]");
  const mask = () =>
    icon.evaluate((el) => getComputedStyle(el, "::after").maskImage);
  await expect.poll(mask).toContain("terminal-32.webp");
  const animation = await icon.evaluateHandle(
    (el) => el.getAnimations({ subtree: true })[0]!,
  );
  await icon.evaluate((el) => {
    (el as HTMLElement).style.setProperty("--ui-icon-unit", "1.25px");
  });
  await expect.poll(mask).toContain("terminal-32.webp");
  await icon.evaluate((el) => {
    (el as HTMLElement).style.setProperty("--ui-icon-unit", "1.5px");
  });
  await expect.poll(mask).toContain("terminal-64.webp");
  expect(
    await icon.evaluate(
      (el, anim) => el.getAnimations({ subtree: true })[0] === anim,
      animation,
    ),
  ).toBe(true);
  await icon.evaluate((el) => {
    (el as HTMLElement).style.removeProperty("--ui-icon-unit");
  });
  await expect.poll(mask).toContain("terminal-32.webp");
});
test("九类图标在两档分辨率逐帧匹配原始蒙版和时序", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?process-rows&file-row",
  );
  const result = await page.evaluate(async () => {
    const base = "/src/plugins/project/conversation/ui/motion/";
    async function load(name: string) {
      const img = new Image();
      img.src = base + name + ".webp";
      await img.decode();
      return img;
    }
    const host = document.createElement("span");
    host.style.cssText =
      "width:16px;height:16px;position:relative;display:block;overflow:hidden";
    host.dataset.workPlaying = "";
    document.body.appendChild(host);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const alpha = (
      img: HTMLImageElement,
      x: number,
      y: number,
      source: number,
      size: number,
    ) => {
      ctx.clearRect(0, 0, 64, 64);
      ctx.drawImage(
        img,
        x * source,
        y * source,
        source,
        source,
        0,
        0,
        size,
        size,
      );
      return ctx.getImageData(0, 0, size, size).data;
    };
    let checked = 0;
    for (const name of [
      "thought",
      "terminal",
      "search",
      "read",
      "edit",
      "task",
      "network",
      "subagent",
      "tool",
    ]) {
      const original = await load(name);
      host.dataset.motionIcon =
        (
          { terminal: "execute", network: "fetch", tool: "other" } as Record<
            string,
            string
          >
        )[name] ?? name;
      for (const size of [32, 64]) {
        const image = await load(name + "-" + size);
        host.style.setProperty("--work-sheet", "url(" + image.src + ")");
        const anim = host.getAnimations({ subtree: true })[0]!;
        anim.pause();
        const duration = Number(anim.effect!.getTiming().duration);
        if (Math.abs(duration - 1666.667) > 0.01) throw Error("动画时长错误");
        for (let f = 0; f < 100; f++) {
          anim.currentTime = (duration * (f + 0.5)) / 100;
          const style = getComputedStyle(host, "::after");
          const m = new DOMMatrix(style.transform);
          const x = -m.m41 / 16,
            y = -m.m42 / 16;
          if (
            !Number.isInteger(x) ||
            !Number.isInteger(y) ||
            style.width !== "160px" ||
            style.height !== "160px"
          )
            throw Error("图集未对齐");
          const a = alpha(original, f, 0, 64, size),
            b = alpha(image, x, y, size, size);
          for (let i = 3; i < a.length; i += 4)
            if (Math.abs(a[i]! - b[i]!) > (size === 64 ? 0 : 1))
              throw Error([name, size, f, x, y, i, a[i], b[i]].join("/"));
          checked++;
        }
      }
    }
    host.remove();
    return checked;
  });
  expect(result).toBe(1800);
});
