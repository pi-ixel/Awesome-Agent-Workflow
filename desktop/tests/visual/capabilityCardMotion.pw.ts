import { expect, test, type Locator } from "@playwright/test";
import { blend, color, ratio } from "./contrast.ts";

for (const theme of ["dark", "warm"]) {
  test(`${theme} 下技能和 MCP 卡片的天空蓝底色跟随开关`, async ({ page }) => {
    await page.goto(
      "/tests/visual/sidebarTypographyFixture.html?collections&skill-cards",
    );
    const skill = page.getByRole("article", {
      name: "发布准备和回滚预案的完整审查",
    });
    await expect(skill).toBeVisible();
    await page.evaluate(
      (warm) => document.documentElement.classList.toggle("theme-warm", warm),
      theme === "warm",
    );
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
      await expect(card).toHaveCSS(
        "backdrop-filter",
        "blur(8px) saturate(1.1)",
      );
      await expect
        .poll(async () => (await color(card, "background-color"))[3])
        .toBeCloseTo(0.78, 2);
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
  await expect(edge).toBeVisible();
  await expect
    .poll(() =>
      edge.evaluate((svg) => {
        const track = svg.querySelector("rect")!;
        const motion = svg.querySelector("g")!.getAnimations()[0];
        if (!motion) return 0;
        const seconds = Number(motion.effect!.getTiming().duration) / 1000;
        return track.getTotalLength() / seconds;
      }),
    )
    .toBeCloseTo(80, 1);
  await expect(edge.locator("g")).toHaveCSS(
    "animation-timing-function",
    "linear",
  );
  const distances = await edge.evaluate((svg) => {
    const track = svg.querySelector("rect")!;
    const light = svg.querySelector("g rect")!;
    const motion = svg.querySelector("g")!.getAnimations()[0]!;
    const radius = parseFloat(getComputedStyle(track).rx);
    const straight = track.getBBox().width - 2 * radius;
    const perimeter = track.getTotalLength();
    motion.pause();
    const deltas = [straight / 2, straight + (Math.PI * radius) / 4].map(
      (position) => {
        const time =
          (((position - perimeter * 0.13 + perimeter) % perimeter) / 80) * 1000;
        motion.currentTime = time;
        const before = parseFloat(getComputedStyle(light).strokeDashoffset);
        motion.currentTime = time + 50;
        return before - parseFloat(getComputedStyle(light).strokeDashoffset);
      },
    );
    motion.play();
    return deltas;
  });
  for (const distance of distances) expect(distance).toBeCloseTo(4, 1);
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
      await page.addStyleTag({
        content:
          ".capability-card-content { animation-play-state: paused !important; }",
      });
      // 固定流光相位，截图只比较悬停造成的变化。
      await page.evaluate(() =>
        document.getAnimations().forEach((animation) => {
          if (
            animation instanceof CSSAnimation &&
            animation.animationName === "capability-edge-circuit"
          ) {
            animation.pause();
            animation.currentTime = 0;
          }
        }),
      );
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
        expect((await neighbor.screenshot()).equals(before)).toBe(true);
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
      expect((await neighborTrack.screenshot()).equals(switchBefore)).toBe(
        true,
      );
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
    await expect(content).toHaveCSS("transform", "none");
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
  await expect(browser.locator(".capability-card-edge g")).toHaveCSS(
    "animation-name",
    "none",
  );
});
