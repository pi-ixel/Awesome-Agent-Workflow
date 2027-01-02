import { expect, test, type Locator, type Page } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

for (const theme of ["dark", "warm"]) {
  test(`${theme} 下技能和 MCP 卡片的天空蓝底色跟随开关`, async ({ page }) => {
    await page.goto(
      `/tests/visual/sidebarTypographyFixture.html?collections&skill-cards&theme=${theme}`,
    );
    const skill = page.getByRole("article", {
      name: "发布准备和回滚预案的完整审查",
    });
    await expect(skill).toBeVisible();
    const surface = await color(skill, "--color-surface");
    for (const card of [
      skill,
      page.getByRole("article", { name: "AAW 内置浏览器" }),
    ]) {
      if (card !== skill)
        await page
          .getByRole("navigation", { name: "插件管理" })
          .getByRole("button", { name: "MCP", exact: true })
          .click();
      const toggle = card.getByRole("switch");
      await expect(toggle).toBeChecked();
      await expect(card).toHaveCSS("backdrop-filter", "none");
      await expect
        .poll(async () => (await color(card, "background-color"))[3])
        .toBe(1);
      const fill = await color(card, "background-color");
      const blueShift = fill[2] - fill[0] - (surface[2] - surface[0]);
      expect(blueShift).toBeGreaterThan(8);
      expect(blueShift).toBeLessThan(19);
      expect(
        ratio(await color(card, "--color-ink-mute"), blend(fill, surface)),
      ).toBeGreaterThanOrEqual(4.5);
      await toggle.press("Space");
      await expect(toggle).not.toBeChecked();
      await expect(card).toHaveCSS("backdrop-filter", "none");
      await expect.poll(() => color(card, "background-color")).toEqual(surface);
    }
  });
}

test("系统降低透明度时，启用卡片保留淡蓝实底和边框", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
  });
  await page.goto(
    "/tests/visual/sidebarTypographyFixture.html?collections&skill-cards",
  );
  const card = page.getByRole("article", {
    name: "发布准备和回滚预案的完整审查",
  });
  await expect(card.locator(".capability-card-edge")).toBeVisible();
  await expect(card).toHaveCSS("backdrop-filter", "none");
  await expect(card).toHaveCSS("background-image", "none");
  expect((await color(card, "background-color"))[3]).toBe(1);
});

async function expectConstantSpeed(card: Locator) {
  const edge = card.locator(".capability-card-edge");
  await edge.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      edge.locator("span").evaluate((light) => light.getAnimations().length),
    )
    .toBe(1);
  await expect
    .poll(() =>
      edge.evaluate((edge) => {
        const light = edge.firstElementChild;
        if (!light) return false;
        const animation = light.getAnimations()[0];
        if (!(animation?.effect instanceof KeyframeEffect)) return false;
        const { width, height } = edge.getBoundingClientRect();
        const radius =
          Math.min(
            parseFloat(getComputedStyle(edge).borderTopLeftRadius),
            width / 2,
            height / 2,
          ) - 1;
        const straight = width - 2 - 2 * radius;
        const perimeter =
          2 * (width + height - 4 - 4 * radius) + 2 * Math.PI * radius;
        const { duration, easing } = animation.effect.getTiming();
        const steps = Number(/steps\((\d+)/.exec(easing ?? "")?.[1]);
        if (
          typeof duration !== "number" ||
          steps !== Math.floor((duration * 30) / 1000) ||
          Math.abs((perimeter * 1000) / duration - 80) > 0.1
        )
          return false;
        // 按浏览器实际取样的帧检查直边和右上圆角，误差包含弧线分段近似。
        animation.pause();
        try {
          return [straight / 2, straight + (Math.PI * radius) / 4].every(
            (distance) => {
              const frame = Math.floor((distance / perimeter) * steps);
              animation.currentTime = ((frame + 0.5) * duration) / steps;
              const d = (frame * perimeter) / steps;
              const a = (d - straight) / radius - Math.PI / 2;
              const x =
                d <= straight
                  ? 1 + radius + d
                  : width - 1 - radius + radius * Math.cos(a);
              const y = d <= straight ? 1 : 1 + radius + radius * Math.sin(a);
              const transform = new DOMMatrixReadOnly(
                getComputedStyle(light).transform,
              );
              return Math.hypot(transform.m41 - x, transform.m42 - y) < 0.5;
            },
          );
        } finally {
          animation.play();
        }
      }),
    )
    .toBe(true);
}

// 画面静止时，浏览器两次绘制的渐变也会差几级颜色（实测最多 5/255）；
// 卡片移动四分之一像素，文字边缘就会差 40 级以上。
const RENDER_NOISE = 16;

/** 两张截图中差别最大的颜色分量，0–255；尺寸不同按 255 算。 */
function maxPixelDifference(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(
    async (sources) => {
      const read = async (source: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${source}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const left = await read(sources.a);
      const right = await read(sources.b);
      if (left.width !== right.width || left.height !== right.height)
        return 255;
      let max = 0;
      for (let index = 0; index < left.data.length; index += 1)
        max = Math.max(max, Math.abs(left.data[index]! - right.data[index]!));
      return max;
    },
    { a: a.toString("base64"), b: b.toString("base64") },
  );
}

test.describe("分数缩放下的卡片开关", () => {
  test.use({ deviceScaleFactor: 1.25 });
  for (const section of ["技能", "MCP"]) {
    test(`${section} 悬停轻摆时命中区域和相邻卡片逐帧稳定`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1121, height: 850 });
      await page.goto(
        "/tests/visual/sidebarTypographyFixture.html?collections&skill-cards",
      );
      await page
        .getByRole("navigation", { name: "插件管理" })
        .getByRole("button", { name: section, exact: true })
        .click();
      const cards = page.locator("article.capability-card-motion");
      const target = cards.first();
      const neighbor = cards.nth(1);
      await target.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await expect(neighbor.getByRole("switch")).toBeChecked();
      // 等待 MCP 读取启用状态后，开关自身的入场动画先结束。
      await expect(target.getByRole("switch")).toBeChecked();
      await page.evaluate(async () => {
        const finite = document
          .getAnimations()
          .filter((animation) =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime),
          );
        await Promise.allSettled(finite.map((animation) => animation.finished));
      });
      // 固定流光相位，截图只比较悬停造成的变化。
      await page.addStyleTag({
        content:
          ".capability-card-content { animation-play-state: paused !important; }",
      });
      await page
        .locator(".capability-card-edge > span")
        .evaluateAll((lights) => {
          for (const light of lights)
            for (const animation of light.getAnimations()) {
              animation.playbackRate = 0;
              animation.currentTime = 0;
            }
        });
      if (section === "技能") {
        await expect(target.getByText(/^审查发布准备/)).not.toHaveAttribute(
          "style",
          /--description-offset/,
        );
      }
      const positions = () =>
        page
          .locator(
            "article.capability-card-motion, article.capability-card-motion .ink-switch-track",
          )
          .evaluateAll((nodes) =>
            nodes.map((node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return [x, y, width, height];
            }),
          );
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      const initial = await positions();
      const before = await neighbor.screenshot();
      const neighborTrack = neighbor.getByRole("switch").locator("+ span");
      const switchBefore = await neighborTrack.screenshot();
      await target.hover();
      for (const phase of [0.31, 0.66]) {
        const shift = await target
          .locator(".capability-card-content")
          .evaluate((node, fraction) => {
            const motion = node
              .getAnimations()
              .find(
                (a) =>
                  a instanceof CSSAnimation &&
                  a.animationName === "capability-card-sway",
              )!;
            motion.pause();
            motion.currentTime =
              Number(motion.effect!.getTiming().duration) * fraction;
            return new DOMMatrixReadOnly(getComputedStyle(node).transform).m41;
          }, phase);
        if (phase === 0.31) expect(shift).toBeGreaterThanOrEqual(2);
        else expect(shift).toBeLessThanOrEqual(-1);

        expect(await positions()).toEqual(initial);
        expect(
          await maxPixelDifference(page, before, await neighbor.screenshot()),
        ).toBeLessThanOrEqual(RENDER_NOISE);
      }
      if (section === "技能") {
        const description = target.getByText(/^审查发布准备/);
        await expect
          .poll(() =>
            description.evaluate((node) =>
              parseFloat(getComputedStyle(node).translate),
            ),
          )
          .toBeLessThan(-1);
      }
      const toggle = target.getByRole("switch");
      await toggle.press("Space");
      await expect(toggle).not.toBeChecked();
      await expect(neighbor.getByRole("switch")).toBeChecked();
      await toggle.evaluate(async (input) => {
        const motions = input.parentElement!.getAnimations({ subtree: true });
        await Promise.allSettled(motions.map((motion) => motion.finished));
      });

      expect(await positions()).toEqual(initial);
      expect(
        await maxPixelDifference(
          page,
          switchBefore,
          await neighborTrack.screenshot(),
        ),
      ).toBeLessThanOrEqual(RENDER_NOISE);
    });
  }
});

test("技能与 MCP 卡片沿圆角等速流动，跟随开关、卡片宽度和减少动态效果设置", async ({
  page,
}) => {
  await page.goto(
    "/tests/visual/sidebarTypographyFixture.html?collections&skill-cards",
  );
  const skill = page.getByRole("article", {
    name: "发布准备和回滚预案的完整审查",
  });
  const browser = page.getByRole("article", { name: "AAW 内置浏览器" });
  const nav = page.getByRole("navigation", { name: "插件管理" });
  for (const card of [skill, browser]) {
    if (card === browser)
      await nav.getByRole("button", { name: "MCP", exact: true }).click();
    const toggle = card.getByRole("switch");
    await expectConstantSpeed(card);
    await toggle.press("Space");
    await expect(toggle).not.toBeChecked();
    await expect(card.locator(".capability-card-edge")).toHaveCount(0);
    await card.hover();
    const content = card.locator(".capability-card-content");
    await expect(content).toHaveCSS("animation-iteration-count", "1");
    await expect(content).toHaveCSS("animation-name", "capability-card-sway");
    await expect
      .poll(() =>
        content.evaluate((node) => {
          const transform = getComputedStyle(node).transform;
          return (
            transform === "none" || new DOMMatrixReadOnly(transform).isIdentity
          );
        }),
      )
      .toBe(true);
    await expect(card).toHaveCSS("transform", "none");
    await toggle.press("Space");
    await expectConstantSpeed(card);
  }
  await page.setViewportSize({ width: 420, height: 850 });
  await expectConstantSpeed(browser);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await browser.hover();
  await expect(browser.locator(".capability-card-content")).toHaveCSS(
    "animation-name",
    "none",
  );
  await expect(browser.locator(".capability-card-edge > span")).toHaveCount(0);
});

test("离屏、隐藏页面和减少动态效果时停绘，恢复后继续流动", async ({ page }) => {
  await page.goto(
    "/tests/visual/sidebarTypographyFixture.html?collections&skill-cards",
  );
  const edge = page.locator(".capability-card-edge").first();
  await expect(edge).toBeVisible();
  const light = edge.locator("span");
  const expectMoving = async () => {
    await expect
      .poll(() => light.evaluate((el) => el.getAnimations()[0]?.playState))
      .toBe("running");
    const transform = await light.evaluate(
      (el) => getComputedStyle(el).transform,
    );
    await expect
      .poll(() => light.evaluate((el) => getComputedStyle(el).transform))
      .not.toBe(transform);
  };
  const expectStopped = async () => {
    await expect(light).toHaveCount(0);
    await expect(edge).toHaveCSS("clip-path", "none");
  };
  await expectMoving();
  const writes = await edge.evaluate(async (node) => {
    let count = 0;
    const observer = new MutationObserver((records) => {
      count += records.length;
    });
    observer.observe(node, {
      subtree: true,
      attributes: true,
      childList: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 240));
    observer.disconnect();
    return count;
  });
  expect(writes).toBe(0);
  await edge.evaluate(async (node) => {
    const gone = new Promise<void>((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        if (!entry?.isIntersecting) {
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(node);
    });
    node.style.transform = "translateX(300vw)";
    await gone;
  });
  await expectStopped();
  await edge.evaluate((node) => node.style.removeProperty("transform"));
  await expectMoving();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expectStopped();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expectMoving();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(edge.locator("span")).toBeHidden();
  await expectStopped();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expectMoving();
});
