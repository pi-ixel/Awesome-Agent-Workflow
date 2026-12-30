import { expect, test } from "@playwright/test";

for (const theme of ["warm", "dark"]) {
  test(`${theme}：文件引用在窄窗口折叠、展开并可移除`, async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 640 });
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?send-morph&file-references",
    );
    await page.evaluate((mode) => {
      document.documentElement.classList.toggle("theme-warm", mode === "warm");
      document.documentElement.style.setProperty("--ui-font-size", "20px");
    }, theme);
    const input = page.getByRole("textbox", { name: "消息输入框" });
    await input.fill("请看这几个文件");
    const names = [
      "a-very-long-file-name-without-spaces.pdf",
      "src",
      "project.zip",
    ];
    for (const name of names) {
      await input.evaluate((element, name) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData(
          "application/x-aaw-workspace-file",
          JSON.stringify({
            name,
            type: name === "src" ? "directory" : "file",
            path: `D:/status-overlay/${name}`,
          }),
        );
        element.dispatchEvent(
          new DragEvent("drop", {
            dataTransfer,
            bubbles: true,
            cancelable: true,
          }),
        );
      }, name);
      if (name !== "project.zip")
        await expect(
          page.getByRole("button", { name: `移除 ${name}` }),
        ).toBeVisible();
    }
    const row = page.getByLabel("文件与目录引用");
    await expect(row.getByRole("button", { name: "目录 src" })).toHaveCSS(
      "justify-content",
      /^(?:flex-|flow-)?start$/,
    );
    const overflow = row.getByRole("button", { name: "查看另外 1 项引用" });
    await expect(overflow).toBeVisible();
    await expect(row.getByText("project.zip")).toHaveCount(0);
    await expect
      .poll(() =>
        row.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    await overflow.click();
    await row.getByRole("button", { name: "移除 project.zip" }).click();
    await expect(row.getByText("project.zip")).toHaveCount(0);
    await expect(input).toHaveValue("请看这几个文件");
  });
}

for (const theme of ["warm", "dark"]) {
  test(`${theme}：项目总览引导在内容区居中，缩放后保留顶部项目信息`, async ({
    page,
  }) => {
    await page.goto(
      "/tests/visual/sessionStatusOverlayFixture.html?right-panel&workbench&project-overview",
    );
    await page.evaluate((theme) => {
      document.documentElement.classList.toggle("theme-warm", theme === "warm");
    }, theme);
    const region = page.getByRole("region", { name: "项目状态" });
    const guide = region.getByRole("status");
    const art = guide.locator(".project-welcome-art");
    const action = region.getByRole("button", {
      name: "新建会话",
      exact: true,
    });
    await expect(action).toBeEnabled();
    await expect(art).toHaveAttribute("src", /welcome-fox-3d.*\.webp/);
    await expect(art).toHaveJSProperty("naturalWidth", 1152);
    await expect(region).toHaveCSS("border-top-width", "0px");
    await expect(
      region.getByText("在当前项目中开始与 agent 对话。"),
    ).toBeVisible();
    await expect(
      region.getByText("从左侧选择已有会话，或新建一个会话。"),
    ).toBeVisible();
    for (const [width, height, fontSize] of [
      [1280, 800, 14],
      [960, 640, 20],
      [1024, 700, 20],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((size) => {
        document.documentElement.style.setProperty(
          "--ui-font-size",
          `${size}px`,
        );
      }, fontSize);
      await expect(art).toBeInViewport();
      await expect(action).toBeInViewport();
      await expect(
        page.getByRole("heading", { name: "status-overlay", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("D:/status-overlay", { exact: true }),
      ).toBeVisible();
      await expect
        .poll(async () => {
          const content = (await region
            .locator("..")
            .locator("..")
            .boundingBox())!;
          const group = (await guide.boundingBox())!;
          return Math.max(
            Math.abs(group.x + group.width / 2 - content.x - content.width / 2),
            Math.abs(
              group.y + group.height / 2 - content.y - content.height / 2,
            ),
          );
        })
        .toBeLessThanOrEqual(1);
    }
  });
}

test("空会话插画在欢迎文字上方，窄窗口仍可输入", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?send-morph");
  const hero = page.getByTestId("draft-greeting-hero");
  const art = hero.locator(".project-welcome-art");
  const brand = hero.getByText("Awesome Agent Workspace");
  const greeting = hero.getByRole("heading", { name: /今天想推进什么/ });
  await expect(art).toBeInViewport();
  await expect(art).toHaveJSProperty("naturalWidth", 1152);
  await expect(brand).toBeVisible();
  await expect(greeting).toBeVisible();
  const bounds = (await art.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThan((await brand.boundingBox())!.y);
  await expect(
    page.getByRole("textbox", { name: "消息输入框" }),
  ).toBeInViewport();
});

test("窄窗口能显示完整的长姓名欢迎语，输入框仍可见", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  const name = "AlexandriaExampleLongDisplayNameWithoutSpaces";
  await page.goto(
    `/tests/visual/sessionStatusOverlayFixture.html?send-morph&greeting-name=${name}`,
  );
  const greeting = page.getByTestId("draft-greeting-hero").getByRole("heading");
  await expect(greeting).toContainText(`，${name}，今天想推进什么？`);
  const fits = await greeting.evaluate(
    (element) => element.scrollWidth <= element.clientWidth,
  );
  expect(fits).toBe(true);
  await expect(
    page.getByRole("textbox", { name: "消息输入框" }),
  ).toBeInViewport();
});

test("添加项目和新建会话空态的插画与输入框上方同尺寸", async ({ page }) => {
  const fixture = "/tests/visual/sessionStatusOverlayFixture.html";
  const art = page.locator(".project-welcome-art");
  for (const [width, height] of [
    [1280, 800],
    [960, 640],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(`${fixture}?send-morph`);
    await expect(art).toHaveJSProperty("naturalWidth", 1152);
    const composerArt = (await art.boundingBox())!;

    for (const [view, action] of [
      ["project-setup", "添加项目"],
      ["project-overview", "新建会话"],
    ]) {
      await page.goto(`${fixture}?right-panel&workbench&${view}`);
      await expect(art).toBeInViewport();
      await expect(art).toHaveJSProperty("naturalWidth", 1152);
      await expect(
        page.getByRole("button", { name: action, exact: true }),
      ).toBeInViewport();
      const emptyStateArt = (await art.boundingBox())!;
      expect(emptyStateArt.width).toBeCloseTo(composerArt.width, 1);
      expect(emptyStateArt.height).toBeCloseTo(composerArt.height, 1);
    }
  }
});

test("无历史项目时创建按钮下方仅保留弹窗内边距", async ({ page }) => {
  await page.goto("/tests/visual/treeMotionFixture.html?sessions&empty&create-form");
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "新建会话面板" });
  await panel.getByRole("tab", { name: "新建项目" }).click();
  const create = panel.getByRole("button", { name: "创建项目" });
  await expect(create).toBeVisible();
  await expect.poll(() => create.evaluate((button) => {
    const dialog = button.closest('[role="dialog"]')!;
    return dialog.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
  })).toBeLessThanOrEqual(28);
});

test("空白会话加载模型后输入框和问候位置稳定", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.goto("/tests/visual/sessionStatusOverlayFixture.html?send-morph&draft-handoff");
  const input = page.getByRole("textbox", { name: "消息输入框" });
  const hero = page.getByTestId("draft-greeting-hero");
  await expect(hero.locator("img").first()).toHaveJSProperty("complete", true);
  await input.focus();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const before = await Promise.all([input.boundingBox(), hero.boundingBox()]);
  await page.evaluate(() => window.dispatchEvent(new Event("fixture-models-ready")));
  await expect(page.getByRole("button", { name: "模型选择" })).toContainText("快速模型");
  await expect(input).toBeFocused();
  for (const [i, node] of [input, hero].entries()) {
    const after = await node.boundingBox();
    expect(Math.abs(after!.y - before[i]!.y)).toBeLessThanOrEqual(1);
  }
});
