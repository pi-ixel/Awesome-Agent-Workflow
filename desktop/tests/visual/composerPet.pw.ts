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
  const source = () =>
    pet
      .locator(".composer-pet-body")
      .evaluate((img: HTMLImageElement) => img.currentSrc);
  const motion = pet.locator(".composer-pet-motion");
  await expect(motion).toBeVisible();
  await expect(motion).toHaveAttribute("data-frame", /.+/);
  await expect(goggles).toBeHidden();
  const corner = (await pet.boundingBox())!;
  const card = (await composer.boundingBox())!;
  expect(corner.y + corner.height).toBeCloseTo(card.y + 2, 0);
  expect(corner.width).toBeCloseTo(56, 0);
  expect(corner.x + corner.width).toBeCloseTo(card.x + card.width - 18, 0);
  await input.fill("保留草稿");
  await page.getByRole("button", { name: "执行工具" }).click();
  await expect(pet).toHaveAttribute("data-composer-pet", "working");
  await expect(motion).toHaveAttribute(
    "data-frame",
    /^(8[5-9]|9[0-9]|1[01][0-9]|12[01])$/,
  );
  expect(await pet.boundingBox()).toEqual(corner);
  expect((await composer.boundingBox())?.y).toBeCloseTo(card.y, 0);
  await expect(input).toHaveValue("保留草稿");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(source).toContain("resting-fox.webp");
  await expect(goggles).toBeVisible();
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
  test.setTimeout(60_000);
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
    const targets = {
      typing: 121,
      working: 121,
      thinking: 60,
      waiting: 52,
      completed: 145,
      failed: 14,
      sleeping: 239,
      resting: 41,
    };
    const motion = pet.locator(".composer-pet-motion");
    await expect(motion).toHaveAttribute("data-frame", String(targets[pose]), {
      timeout: 8500,
    });
    await expect(motion).toBeVisible();
    // 检查实际不透明像素，避免固定外框掩盖角色缩放和落点漂移。
    const { width, base } = await motion.evaluate(
      (canvas: HTMLCanvasElement) => {
        const pixels = canvas
          .getContext("2d")!
          .getImageData(0, 0, 96, 104).data;
        let width = 0,
          base = 0;
        for (let y = 0; y < 104; y++) {
          let count = 0;
          for (let x = 0; x < 96; x++) {
            if ((pixels[(96 * y + x) * 4 + 3] ?? 0) <= 128) continue;
            count++;
            if (x >= 25 && x < 70) base = y;
          }
          width = Math.max(width, count);
        }
        return { width, base };
      },
    );
    expect(Math.abs(base - 102)).toBeLessThanOrEqual(1);
    // 睡着时耳朵向两侧展开。
    if (pose !== "sleeping")
      expect(Math.abs(width - 83)).toBeLessThanOrEqual(2);
    expect(await pet.boundingBox()).toEqual(corner);
  }
});

test("演示问答切回动作或自动跟随时立即恢复狐狸", async ({ page }) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const open = page.getByRole("button", { name: "打开问答卡片" });
  for (const label of ["Agent 思考", "Agent 思考", "自动跟随"]) {
    await open.click();
    await expect(pet).toBeHidden();
    await page.getByRole("button", { name: label }).click();
    await expect(page.locator("[data-question-dock]")).toBeHidden();
    await expect(pet).toBeVisible();
    await expect(pet).toHaveAttribute(
      "data-composer-pet",
      label === "自动跟随" ? "resting" : "thinking",
    );
  }
});

test("问答打开时立即隐藏狐狸，发送后原位恢复", async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 720 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const composer = page.locator(".composer-card");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const question = page.getByRole("region", { name: "结构化问答" });
  const questionPanel = page.locator("[data-question-dock]");
  const open = page.getByRole("button", { name: "打开问答卡片" });
  await expect(pet).toBeVisible();
  await input.fill("保留草稿");
  const originalCorner = (await pet.boundingBox())!;
  const originalCard = (await composer.boundingBox())!;
  await open.click();
  await expect(pet).toHaveCSS("display", "none");
  await expect(questionPanel).toHaveCSS("animation-name", "none");
  await expect(question).toBeVisible();
  expect(await composer.boundingBox()).toEqual(originalCard);
  await question.getByText("源码", { exact: true }).click();
  await question.getByRole("button", { name: "下一题" }).click();
  await question.getByText("需要", { exact: true }).click();
  await question.getByRole("button", { name: "发送" }).click();
  await expect(question).toBeHidden();
  await expect(pet).toBeVisible();
  expect(await composer.boundingBox()).toEqual(originalCard);
  expect((await pet.boundingBox())?.x).toBeCloseTo(originalCorner.x, 0);
  await expect(input).toHaveValue("保留草稿");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await open.click();
  await expect(pet).toBeHidden();
  await expect(questionPanel).toHaveCSS("animation-name", "none");
  expect(await composer.boundingBox()).toEqual(originalCard);
  await page.setViewportSize({ width: 350, height: 720 });
  await expect(pet).toBeHidden();
  await expect(question.getByRole("button", { name: "下一题" })).toBeVisible();
});

test("并排工具栏下问答期间不显示狐狸", async ({ page }) => {
  await page.setViewportSize({ width: 1380, height: 800 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet&right-panel&peek-panel",
  );
  const pet = page.locator("[data-composer-pet]");
  await expect(pet).toBeVisible();
  await page.getByRole("button", { name: "打开问答卡片" }).click();
  await expect(page.locator("[data-question-dock]")).toBeVisible();
  await expect(pet).toBeHidden();
  await expect(
    page.locator(".composer-pet-grip, .composer-pet-grip-paws"),
  ).toHaveCount(0);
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

test("主会话输入框高度固定，长草稿在框内滚动", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const composer = page.locator(".composer-card");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await expect(input).toBeVisible();
  const originalWidth = (await input.boundingBox())!.width;
  for (const width of [1100, 440]) {
    await page.setViewportSize({ width, height: 720 });
    if (width === 440) {
      await expect
        .poll(async () => (await input.boundingBox())!.width)
        .toBeLessThan(originalWidth);
    }
    await expect(input).toHaveValue("");
    const cardHeight = (await composer.boundingBox())!.height;
    expect(cardHeight).toBeLessThan(130);
    for (const draft of ["第一行\n第二行", "长草稿内容\n".repeat(50), ""]) {
      await input.fill(draft);
      await expect(input).toHaveCSS("height", "40px");
      await expect
        .poll(async () => (await composer.boundingBox())!.height)
        .toBeCloseTo(cardHeight, 0);
      if (draft.length > 100) {
        expect(
          await input.evaluate((node) => {
            node.scrollTop = node.scrollHeight;
            return node.scrollTop;
          }),
        ).toBeGreaterThan(0);
      }
    }
  }
});
