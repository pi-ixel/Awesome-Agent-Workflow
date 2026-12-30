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
    /^(8[5-9]|9[0-9]|1[01][0-9]|120)$/,
  );
  await expect(motion).toHaveAttribute("data-keyboard", "visible");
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
  const motion = pet.locator(".composer-pet-motion");
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  // 普通动画模式下不挂载静态降级 <img>，避免双重下载与解码。
  await expect(body).toHaveCount(0);
  const corner = await pet.boundingBox();
  const cases = [
    ["用户输入", "typing", "typing"],
    ["Agent 思考", "thinking", "thinking"],
    ["等待授权", "waiting", "waiting"],
    ["任务完成", "completed", "completed"],
    ["执行异常", "failed", "failed"],
    ["长时间空闲", "sleeping", "sleeping"],
    ["执行工具", "working", "resting"],
    ["待机趴姿", "resting", "resting"],
  ] as const;
  for (const [label, pose] of cases) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(pet).toHaveAttribute("data-composer-pet", pose);
    await expect(body).toHaveCount(0);
    const targets = {
      typing: /^(8[5-9]|9[0-9]|1[01][0-9]|120)$/,
      working: /^(8[5-9]|9[0-9]|1[01][0-9]|120)$/,
      thinking: /^(6[0-9]|7[0-4])$/,
      waiting: /^(49|5[0-2])$/,
      completed: /^145$/,
      failed: /^14$/,
      sleeping: /^(18[6-9]|19[0-9]|2[0-3][0-9])$/,
      resting: /^41$/,
    } as const;
    await expect(motion).toHaveAttribute("data-frame", targets[pose], {
      timeout: 8500,
    });
    const expectsKeyboard = pose === "typing" || pose === "working";
    await expect(motion).toHaveAttribute(
      "data-keyboard",
      expectsKeyboard ? "visible" : "hidden",
    );
    await expect(motion).toBeVisible();
    // 检查实际不透明像素（按 2x 画布映射回 96×104 角色逻辑框），避免固定外框掩盖角色缩放和落点漂移。
    const { width, base, hasKeyboardLip } = await motion.evaluate(
      (canvas: HTMLCanvasElement) => {
        const ctx = canvas.getContext("2d")!;
        const scale = 2;
        const padX = 34;
        const padTop = 16;
        const foxPixels = ctx.getImageData(
          padX * scale,
          padTop * scale,
          96 * scale,
          104 * scale,
        ).data;
        let width = 0;
        let base = 0;
        for (let y = 0; y < 104; y++) {
          let count = 0;
          for (let x = 0; x < 96; x++) {
            const idx = (y * scale * (96 * scale) + x * scale) * 4 + 3;
            if ((foxPixels[idx] ?? 0) <= 128) continue;
            count++;
            if (x >= 25 && x < 70) base = y;
          }
          // 键盘位于 y>=88，测头身最大宽度时避开底部键盘扩展。
          if (y < 86) width = Math.max(width, count);
        }
        const lipPixels = ctx.getImageData(
          padX * scale,
          (padTop + 104) * scale,
          96 * scale,
          12 * scale,
        ).data;
        let lipOpaque = 0;
        for (let i = 3; i < lipPixels.length; i += 4) {
          if ((lipPixels[i] ?? 0) > 128) lipOpaque++;
        }
        return { width, base, hasKeyboardLip: lipOpaque > 60 };
      },
    );
    if (expectsKeyboard) {
      expect(hasKeyboardLip).toBe(true);
    } else {
      expect(Math.abs(base - 102)).toBeLessThanOrEqual(1);
    }
    // 睡着时耳朵向两侧展开。
    if (pose !== "sleeping")
      expect(Math.abs(width - 83)).toBeLessThanOrEqual(2);
    expect(await pet.boundingBox()).toEqual(corner);
  }

  // 减弱动态模式下互斥挂载静态素材、卸载动画画布，且 8 种姿态均有有效贴图。
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(motion).toHaveCount(0);
  for (const [label, pose, asset] of cases) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(pet).toHaveAttribute("data-composer-pet", pose);
    await expect(body).toHaveAttribute(
      "src",
      new RegExp(`${asset}-fox\\.webp`),
    );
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
  await expect(pet).toBeHidden();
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

test("敲键盘按真实按键驱动且不卡半空，输入立刻打断完成反应并快速收势", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 730 });
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet&measure-pet",
  );
  const pet = page.locator("[data-composer-pet]");
  const motion = pet.locator(".composer-pet-motion");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await expect(pet).toHaveAttribute("data-composer-pet", "resting");
  await expect(motion).toHaveAttribute("data-frame", "41");
  await expect(motion).toHaveAttribute("data-keyboard", "hidden");

  await input.click();
  await page.keyboard.press("KeyA");
  await expect(pet).toHaveAttribute("data-composer-pet", "typing");
  await expect(motion).toHaveAttribute("data-keyboard", "visible");
  await expect(motion).toHaveAttribute(
    "data-frame",
    /^(8[6-8]|9[6-8]|10[125]|11[125])$/,
  );

  await page.keyboard.press("KeyJ");
  await expect(motion).toHaveAttribute(
    "data-frame",
    /^(89|9[034589]|10[089]|11[089]|120)$/,
  );

  // 停手后约 0.5s 回到正脸待机 #41，且收起迷你键盘，不再拖尾超过 1 秒。
  await expect(pet).toHaveAttribute("data-composer-pet", "resting", {
    timeout: 1200,
  });
  await expect(motion).toHaveAttribute("data-frame", "41", { timeout: 1000 });
  await expect(motion).toHaveAttribute("data-keyboard", "hidden", {
    timeout: 800,
  });

  // 回合刚完成时用户立刻接着打字，应立即切入敲键盘而不被反应态阻塞。
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("fixture-pet-turn", { detail: "running" }),
    );
  });
  await expect(pet).toHaveAttribute("data-composer-pet", "thinking");
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent("fixture-pet-turn", { detail: "completed" }),
    );
  });
  await expect(pet).toHaveAttribute("data-composer-pet", "completed");
  await page.keyboard.press("KeyD");
  await expect(pet).toHaveAttribute("data-composer-pet", "typing");

  // 工具执行态持续敲击，不出现旧版停在半空 #121 的定格。
  await page.getByRole("button", { name: "执行工具" }).click();
  await expect(pet).toHaveAttribute("data-composer-pet", "working");
  const seenFrames = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const frame = await motion.getAttribute("data-frame");
    if (frame) seenFrames.add(frame);
    await page.waitForTimeout(120);
  }
  expect(seenFrames.has("121")).toBe(false);
  expect(seenFrames.size).toBeGreaterThanOrEqual(4);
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

test("主会话输入卡向上增高，到顶后正文滚动，清空后回缩", async ({ page }) => {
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
    const initial = (await composer.boundingBox())!;
    expect(initial.height).toBeLessThan(130);
    await input.click();
    await page.keyboard.insertText("第一行\n第二行");
    await expect(input).toHaveCSS("height", "40px");
    await page.keyboard.insertText("\n第三行\n第四行");
    await expect(input).toHaveCSS("height", "80px");
    await page.keyboard.insertText("\n长草稿内容".repeat(50));
    await expect(composer).toHaveCSS("height", "340px");
    const full = (await composer.boundingBox())!;
    expect(full.y + full.height).toBeCloseTo(initial.y + initial.height, 0);
    await input.press("Control+End");
    await expect
      .poll(() => input.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    const field = (await input.boundingBox())!;
    const rightInset = full.x + full.width - (field.x + field.width);
    expect(rightInset).toBeGreaterThanOrEqual(1);
    expect(rightInset).toBeLessThanOrEqual(3);
    await input.press("Control+a");
    await input.press("Backspace");
    await expect
      .poll(async () => (await composer.boundingBox())!.height)
      .toBeCloseTo(initial.height, 0);
  }
});

test("正文滚离顶部才出现渐隐，滚回首行恢复清晰", async ({ page }) => {
  await page.goto(
    "/tests/visual/sessionStatusOverlayFixture.html?composer-pet",
  );
  const input = page.getByRole("textbox", { name: "消息输入框" });
  await input.click();
  await page.keyboard.insertText("一段可滚动的正文\n".repeat(50));
  await input.press("Control+End");
  await expect(input).toHaveCSS("mask-image", /linear-gradient/);
  await input.press("Control+Home");
  await expect(input).toHaveCSS("mask-image", "none");
});

test("节日装饰按日期联动：平时清爽无装饰，圣诞与元旦各自切换头饰、挂饰、键盘配色和提示语", async ({
  page,
}) => {
  const shots = process.env.FESTIVAL_SHOTS;
  await page.setViewportSize({ width: 1100, height: 730 });
  const cases = [
    {
      name: "none",
      date: new Date(2026, 5, 15, 10, 0, 0),
      festival: null,
      placeholder: /^输入消息/,
      hat: null,
    },
    {
      name: "christmas",
      date: new Date(2026, 11, 25, 10, 0, 0),
      festival: "christmas",
      placeholder: /^圣诞快乐/,
      hat: /santa-hat\.webp/,
    },
    {
      name: "new-year",
      date: new Date(2027, 0, 1, 10, 0, 0),
      festival: "new-year",
      placeholder: /^元旦快乐/,
      hat: /new-year-hat\.webp/,
    },
  ] as const;

  for (const item of cases) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.clock.setFixedTime(item.date);
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?composer-pet&festival",
    );
    const chatInput = page.locator("[data-chat-input]");
    const input = page.getByRole("textbox", { name: "消息输入框" });
    await expect(input).toHaveAttribute("placeholder", item.placeholder);
    const dock = page.locator("[data-composer-dock]");
    const garland = page.locator(".festival-garland");
    const pet = page.locator("[data-composer-pet]");
    const motion = page.locator(".composer-pet-motion");
    const hat = page.locator(".composer-pet-hat");
    // 普通动画模式下静态头饰 <img> 不挂载。
    await expect(hat).toHaveCount(0);
    if (item.festival === null) {
      await expect(dock).not.toHaveAttribute("data-composer-costume");
      await expect(garland).toHaveCount(0);
    } else {
      await expect(dock).toHaveAttribute(
        "data-composer-costume",
        item.festival,
      );
      await expect(garland).toBeVisible();
    }
    await page.getByRole("button", { name: "执行工具" }).click();
    await expect(pet).toHaveAttribute("data-composer-pet", "working");
    if (shots) {
      await input.focus();
      await page.waitForTimeout(350);
      const box = (await chatInput.boundingBox())!;
      const clip = {
        x: Math.max(0, box.x - 8),
        y: Math.max(0, box.y - 88),
        width: box.width + 16,
        height: box.height + 92,
      };
      await page.screenshot({
        clip,
        path: `${shots}/festival-${item.name}-working.png`,
      });
      await page.getByRole("button", { name: "待机趴姿" }).click();
      await page.waitForTimeout(450);
      await page.screenshot({
        clip,
        path: `${shots}/festival-${item.name}-resting.png`,
      });
    }
    // 减弱动态模式下静态头饰贴图按节日挂载。
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(motion).toHaveCount(0);
    if (item.festival === null) {
      await expect(hat).toHaveCount(0);
    } else {
      await expect(hat).toHaveAttribute("src", item.hat);
    }
  }
});
