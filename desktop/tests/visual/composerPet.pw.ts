import { expect, test } from "@playwright/test";

test("输入区的小狐狸跟随工具状态，保持双爪落点和输入布局", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const goggles = pet.locator(".composer-pet-goggles");
  const composer = page.locator(".composer-card");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await expect(pet).toBeVisible();
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  await expect(goggles).toHaveCSS("transform", "none");
  const restingGogglesY = (await goggles.boundingBox())!.y;
  const corner = (await pet.boundingBox())!;
  const card = (await composer.boundingBox())!;
  expect(corner.y + corner.height).toBeCloseTo(card.y + 2, 0);
  expect(corner.x + corner.width).toBeCloseTo(card.x + card.width - 12, 0);
  await input.fill("保留草稿");
  await page.getByRole("button", { name: "执行工具" }).click();
  await expect(pet).toHaveAttribute("data-composer-pet", "working");
  await expect
    .poll(async () => (await goggles.boundingBox())!.y)
    .toBeGreaterThan(restingGogglesY + 8);
  expect(await pet.boundingBox()).toEqual(corner);
  expect((await composer.boundingBox())?.y).toBeCloseTo(card.y, 0);
  await expect(input).toHaveValue("保留草稿");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(goggles).toHaveCSS("transition-duration", "0s");
  await page.getByRole("button", { name: "待机趴姿" }).click();
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  await expect(goggles).toHaveCSS("transform", "none");
  await page.getByRole("button", { name: "执行工具" }).click();
  await expect(pet).toHaveAttribute("data-composer-pet", "working");
  expect(await goggles.getAttribute("style")).toBeFalsy();
  await page.setViewportSize({ width: 350, height: 720 });
  await expect(pet).toBeHidden();
});

test("八种演示姿态都加载有效素材，切换时输入区位置不变", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 730 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const body = pet.locator(".composer-pet-body");
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  const corner = await pet.boundingBox();
  for (const [label, pose, asset] of [
    ["用户输入", "typing", "typing"],
    ["Agent 思考", "thinking", "thinking"],
    ["等待授权", "waiting", "waiting"],
    ["任务完成", "completed", "completed"],
    ["执行异常", "failed", "failed"],
    ["长时间空闲", "sleeping", "sleeping"],
    ["执行工具", "working", "resting"],
    ["待机趴姿", "resting", "resting"],
  ] as const) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(pet).toHaveAttribute("data-composer-pet", pose);
    await expect(body).toHaveAttribute(
      "src",
      new RegExp(`${asset}-fox\\.webp`),
    );
    expect(
      await body.evaluate(async (image: HTMLImageElement) => {
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBe(133);
    expect(await pet.boundingBox()).toEqual(corner);
  }
});

test("自动跟随区分输入、授权和轮次结果，空闲后睡下", async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1100, height: 730 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet&measure-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const turn = (state: string) =>
    page.evaluate(
      (detail) =>
        window.dispatchEvent(new CustomEvent("fixture-pet-turn", { detail })),
      state,
    );
  await input.fill("我正在输入");
  await expect(pet).toHaveAttribute("data-composer-pet", "typing");
  await turn("running");
  await expect(pet).toHaveAttribute("data-composer-pet", "thinking");
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("fixture-pet-tool", { detail: true })),
  );
  await expect(pet).toHaveAttribute("data-composer-pet", "working");
  await turn("waiting");
  await expect(pet).toHaveAttribute("data-composer-pet", "waiting");
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent("fixture-pet-tool", { detail: false }),
    ),
  );
  await turn("completed");
  await expect(pet).toHaveAttribute("data-composer-pet", "completed");
  await page.clock.fastForward(2000);
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  await turn("running");
  await turn("failed");
  await expect(pet).toHaveAttribute("data-composer-pet", "failed");
  await page.clock.fastForward(121_000);
  await expect(pet).toHaveAttribute("data-composer-pet", "sleeping");
  await input.fill("唤醒小狐狸");
  await expect(pet).toHaveAttribute("data-composer-pet", "typing");
});

test("紧凑浮窗收起和展开时都不挂载宠物，回到普通会话后恢复显示", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 820 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?right-panel&floating-chat&composer-pet",
  );
  const host = page.getByTestId("full-view-host");
  const pet = host.locator("[data-composer-pet]");
  await expect(host).toHaveAttribute("data-floating", "collapsed");
  await expect(pet).toHaveCount(0);
  await host.getByRole("textbox", { name: "消息输入框" }).click();
  await expect(host).toHaveAttribute("data-floating", "expanded");
  await expect(pet).toHaveCount(0);
  await page.getByRole("button", { name: "退出全屏视图" }).click();
  await expect(host).toHaveAttribute("data-side-pane-full-view-host", "normal");
  await expect(pet).toBeVisible();
});
