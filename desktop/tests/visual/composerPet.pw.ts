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
  expect(corner.width).toBeCloseTo(56, 0);
  expect(corner.x + corner.width).toBeCloseTo(card.x + card.width - 18, 0);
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

test("问答出现时小狐狸跳下再从输入框右侧探头，发送后回到原位", async ({
  page,
}) => {
  await page.setViewportSize({ width: 840, height: 720 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?composer-pet");
  const pet = page.locator("[data-composer-pet]");
  const fullBody = page.locator(".composer-pet-grip");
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
  await expect(pet).toHaveCSS("animation-name", "composer-pet-hop-behind");
  await expect(questionPanel).toHaveCSS(
    "animation-name",
    "composer-question-reveal",
  );

  const at = async (time: number) => {
    await page.evaluate((ms) => {
      for (const animation of document.getAnimations()) {
        if (
          animation instanceof CSSAnimation &&
          [
            "composer-pet-hop-behind",
            "composer-question-reveal",
            "composer-pet-step-out",
          ].includes(animation.animationName)
        ) {
          animation.pause();
          animation.currentTime = ms;
        }
      }
    }, time);
    expect(await composer.boundingBox()).toEqual(originalCard);
    await expect(pet).toHaveCSS("opacity", "1");
    return (await pet.boundingBox())!;
  };
  const takeoff = await at(100);
  expect(takeoff.y).toBeLessThan(originalCorner.y);
  await expect(questionPanel).toBeHidden();
  await expect(fullBody).toBeHidden();
  const landing = await at(220);
  expect(landing.y).toBeGreaterThan(originalCard.y);
  expect(landing.x + landing.width).toBeLessThan(
    originalCard.x + originalCard.width,
  );
  await at(310);
  await expect(question).toBeVisible();
  await expect(pet).toBeHidden();
  await expect(fullBody).toBeHidden();
  await at(640);
  await expect(fullBody).toBeVisible();
  await expect(fullBody).toHaveAttribute("src", /gripping-fox\.webp/);
  await expect(fullBody).toHaveCSS("clip-path", "none");
  const peek = (await fullBody.boundingBox())!;
  expect((peek.width * 157) / 188).toBeCloseTo((originalCorner.width * 125) / 133, 0);
  expect(peek.x).toBeLessThan(originalCard.x + originalCard.width);
  expect(peek.x + peek.width).toBeGreaterThan(originalCard.x + originalCard.width);
  expect(peek.x + peek.width).toBeLessThan(840);
  await question.getByText("源码", { exact: true }).click();
  await question.getByRole("button", { name: "下一题" }).click();
  await question.getByText("需要", { exact: true }).click();
  await question.getByRole("button", { name: "发送" }).click();
  await expect(question).toBeHidden();
  await expect(fullBody).toBeHidden();
  await expect(pet).toBeVisible();
  expect(await composer.boundingBox()).toEqual(originalCard);
  expect((await pet.boundingBox())?.x).toBeCloseTo(originalCorner.x, 0);
  await expect(input).toHaveValue("保留草稿");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await open.click();
  await expect(pet).toBeHidden();
  await expect(fullBody).toBeVisible();
  await expect(fullBody).toHaveCSS("animation-name", "none");
  await expect(questionPanel).toHaveCSS("animation-name", "none");
  expect(await fullBody.boundingBox()).toEqual(peek);
  expect(await composer.boundingBox()).toEqual(originalCard);
  await page.setViewportSize({ width: 350, height: 720 });
  await expect(pet).toBeHidden();
  await expect(fullBody).toBeHidden();
  await expect(question.getByRole("button", { name: "下一题" })).toBeVisible();
});

test("扶边保持同一头部尺寸，身体跨过分隔线，两只前爪搭在输入卡正面", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1380, height: 800 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet&right-panel&peek-panel",
  );
  const card = page.locator(".composer-card");
  const resting = (await page.locator("[data-composer-pet]").boundingBox())!;
  const originalCard = (await card.boundingBox())!;
  const panel = page.getByRole("complementary", { name: "项目右侧工具栏" });
  const divider = (await panel.boundingBox())!.x;
  await page.getByRole("button", { name: "打开问答卡片" }).click();
  const pet = page.locator(".composer-pet-grip");
  const paws = page.locator(".composer-pet-grip-paws");
  await expect(pet).toBeVisible();
  await expect(paws).toBeVisible();
  const peek = (await pet.boundingBox())!;
  expect((peek.width * 157) / 188).toBeCloseTo((resting.width * 125) / 133, 0);
  expect(peek.x + peek.width).toBeGreaterThan(divider + 12);
  expect(await card.boundingBox()).toEqual(originalCard);
  const layers = await pet.evaluate((sprite, panelLeft) => {
    const box = sprite.getBoundingClientRect();
    const card = document.querySelector(".composer-card")!;
    const paws = document.querySelector<HTMLElement>(".composer-pet-grip-paws")!;
    const edge = card.getBoundingClientRect().right;
    if (!(sprite instanceof HTMLElement)) throw new Error("缺少探头素材");
    sprite.style.pointerEvents = "auto";
    paws.style.pointerEvents = "auto";
    try {
      const y = box.top + box.height / 2;
      return {
        behindInput: card.contains(document.elementFromPoint(edge - 1, y)),
        crossesDivider: document.elementFromPoint(panelLeft + 12, y) === sprite,
        upperPaw: document.elementFromPoint(edge - 2, box.top + box.height * 0.56) === paws,
        lowerPaw: document.elementFromPoint(edge - 2, box.top + box.height * 0.71) === paws,
      };
    } finally {
      sprite.style.removeProperty("pointer-events");
      paws.style.removeProperty("pointer-events");
    }
  }, divider);
  expect(layers).toEqual({
    behindInput: true,
    crossesDivider: true,
    upperPaw: true,
    lowerPaw: true,
  });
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
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?composer-pet");
  const composer = page.locator(".composer-card");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await expect(input).toBeVisible();
  const originalWidth = (await input.boundingBox())!.width;
  for (const width of [1100, 440]) {
    await page.setViewportSize({ width, height: 720 });
    if (width === 440) {
      await expect.poll(async () => (await input.boundingBox())!.width)
        .toBeLessThan(originalWidth);
    }
    await expect(input).toHaveValue("");
    const cardHeight = (await composer.boundingBox())!.height;
    expect(cardHeight).toBeLessThan(130);
    for (const draft of ["第一行\n第二行", "长草稿内容\n".repeat(50), ""]) {
      await input.fill(draft);
      await expect(input).toHaveCSS("height", "40px");
      await expect.poll(async () => (await composer.boundingBox())!.height)
        .toBeCloseTo(cardHeight, 0);
      if (draft.length > 100) {
        expect(await input.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
          return node.scrollTop;
        })).toBeGreaterThan(0);
      }
    }
  }
});
