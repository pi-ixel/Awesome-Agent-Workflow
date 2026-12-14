import { expect, test, type Page } from "@playwright/test";

/** 设了 SUPERVISOR_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.SUPERVISOR_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const url = (query: string) => `/tests/visual/supervisorFixture.html?${query}`;

for (const theme of ["warm", "dark"])
  test(`${theme}：各状态排版，窄窗口和大字号不横向溢出`, async ({ page }) => {
    for (const [width, size] of [
      [1440, 14],
      [1080, 14],
      [1280, 20],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(url(`theme=${theme}`));
      await page.evaluate(
        (value) =>
          document.documentElement.style.setProperty(
            "--ui-font-size",
            `${value}px`,
          ),
        size,
      );
      const need = page.getByRole("region", { name: "需要我" });
      await expect(need.locator("[data-follow-up]")).toHaveCount(7);
      const hasOverflow = await page
        .locator("[data-follow-up]")
        .evaluateAll((cards) =>
          cards.some((card) => card.scrollWidth > card.clientWidth + 1),
        );
      expect(hasOverflow, `${width}px ${size}px`).toBe(false);
      await shoot(page, `list-${theme}-${width}-${size}`);
    }
  });

test("要人处理的排在前面，去处理直达会话", async ({ page }) => {
  await page.goto(url(""));
  const order = await page
    .getByRole("region", { name: "需要我" })
    .locator("[data-follow-up]")
    .evaluateAll((cards) =>
      cards.map((card) => (card as HTMLElement).dataset.status),
    );
  expect(order).toEqual([
    "attention",
    "attention",
    "attention",
    "review",
    "review",
    "proposed",
    "proposed",
  ]);
  await page.getByRole("button", { name: "去处理" }).click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toEqual([
    "s-wait",
  ]);
  await expect(
    page.locator("[data-follow-up=queue]").getByText("整理接口文档"),
  ).toBeVisible();
  // 没选项目时不能开始，选好后可以。
  const long = page.locator("[data-follow-up=long]");
  await expect(long.getByRole("button", { name: "开始" })).toBeDisabled();
  await long.getByRole("combobox", { name: "项目" }).click();
  await shoot(page, "pick-project");
  await page.getByRole("option", { name: "docs" }).click();
  await expect(long.getByRole("button", { name: "开始" })).toBeEnabled();
});

for (const theme of ["warm", "dark"])
  test(`${theme}：详情、新建、空状态和读取失败`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const id of ["review", "propose", "new"]) {
      await page.goto(url(`theme=${theme}&detail=${id}`));
      await expect(
        page.getByRole("dialog", { name: "跟进项详情" }),
      ).toBeVisible();
      await shoot(page, `detail-${id}-${theme}`);
    }
    await page.goto(url(`theme=${theme}&empty`));
    await expect(page.getByText("没有跟进项")).toBeVisible();
    await shoot(page, `empty-${theme}`);
    await page.goto(url(`theme=${theme}&broken`));
    await expect(page.getByText("跟进项记录无法读取")).toBeVisible();
    await shoot(page, `broken-${theme}`);
  });

for (const theme of ["warm", "dark"])
  test(`${theme}：安排写在卡片上，能搜索、换会话和改成新建`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url(`theme=${theme}`));
    const card = page.locator("[data-follow-up=propose]");
    await card.getByRole("button", { name: /^接着用会话：修登录页/ }).click();
    const picker = page.getByRole("group", { name: "选择会话" });
    await expect(picker.getByRole("listitem")).toHaveCount(5);
    await shoot(page, `picker-${theme}`);
    // 运行中的写明原因，点了不会选中。
    const busy = picker.getByRole("button", { name: /^给登录页补测试/ });
    await expect(busy).toContainText("运行中");
    await busy.click({ force: true });
    await expect(picker).toBeVisible();
    await picker.getByRole("searchbox", { name: "搜索会话" }).fill("接口");
    await expect(picker.getByRole("listitem")).toHaveCount(2);
    await shoot(page, `picker-search-${theme}`);
    await picker
      .getByRole("button", { name: "打开会话：登录接口改造 · 开发" })
      .click();
    expect(await page.evaluate(() => window.supervisorFixture.opened)).toEqual([
      "h-code",
    ]);
    await picker.getByRole("button", { name: /^登录接口改造 · 开发/ }).click();
    await expect(picker).toBeHidden();
    const changed = card.getByRole("button", {
      name: "接着用会话：登录接口改造 · 开发",
    });
    await expect(changed).toBeFocused();
    await changed.click();
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    // 正在运行的不能接着用，但能从它分出。
    await changed.click();
    await picker
      .getByRole("button", { name: "分出新会话：给登录页补测试" })
      .click();
    const forked = card.getByRole("button", {
      name: "从会话分出：给登录页补测试",
    });
    await expect(forked).toBeFocused();
    await forked.click();
    await expect(
      picker.getByRole("button", { name: "分出新会话：给登录页补测试" }),
    ).toHaveAttribute("aria-pressed", "true");
    await shoot(page, `picker-fork-${theme}`);
    await picker.getByRole("button", { name: "新建会话", exact: true }).click();
    await expect(card.getByRole("button", { name: "新建会话" })).toBeVisible();
    // 详情里同样能换，Esc 只收起选择框。
    await page.goto(url(`theme=${theme}&detail=propose`));
    const detail = page.getByRole("dialog", { name: "跟进项详情" });
    await detail.getByRole("button", { name: /^接着用会话/ }).click();
    await expect(picker.getByRole("listitem")).toHaveCount(5);
    await shoot(page, `picker-detail-${theme}`);
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await expect(detail).toBeVisible();
  });

for (const theme of ["warm", "dark"])
  test(`${theme}：在选择会话时问一句，把回答加为参考`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url(`theme=${theme}&detail=propose`));
    const detail = page.getByRole("dialog", { name: "跟进项详情" });
    await detail.getByRole("button", { name: /^接着用会话/ }).click();
    const picker = page.getByRole("group", { name: "选择会话" });
    await picker
      .getByRole("button", { name: "问一句：登录接口改造 · 设计" })
      .click();
    const input = picker.getByRole("textbox", { name: /^问「登录接口改造/ });
    await expect(input).toBeFocused();
    await input.fill("登录接口为什么要去重？");
    await input.press("Enter");
    await expect(picker.getByText(/按订单号去重/)).toBeVisible();
    await shoot(page, `ask-${theme}`);
    const add = picker.getByRole("button", { name: "加为参考" });
    await add.click();
    await expect(add).toHaveAttribute("aria-pressed", "true");
    // 问不成的改为查阅记录，写明来源。
    await picker
      .getByRole("button", { name: "问一句：给登录页补测试" })
      .click();
    await picker
      .getByRole("textbox", { name: /^问「给登录页/ })
      .fill("登录接口为什么要重试？");
    await picker.getByRole("button", { name: "提问" }).click();
    await expect(
      picker.getByText("来自会话记录 · 原会话正在运行"),
    ).toBeVisible();
    await shoot(page, `ask-record-${theme}`);
    await add.click();
    await page.keyboard.press("Escape");
    const references = detail.getByRole("list", { name: "参考" });
    await expect(references.getByRole("listitem")).toHaveCount(2);
    await references.scrollIntoViewIfNeeded();
    await shoot(page, `references-${theme}`);
    await references
      .getByRole("button", { name: "移除参考：登录接口为什么要重试？" })
      .click();
    await expect(references.getByRole("listitem")).toHaveCount(1);
    await references.getByRole("button", { name: /^打开会话/ }).click();
    expect(await page.evaluate(() => window.supervisorFixture.opened)).toEqual([
      "h-design",
    ]);
  });

test("保存失败时撤回并说明原因", async ({ page }) => {
  await page.goto(url("unsaved"));
  const card = page.locator("[data-follow-up=review]");
  await card.getByRole("button", { name: "完成" }).click();
  await expect(page.getByText(/没有保存，已撤回这次改动/)).toBeVisible();
  await expect(card).toHaveAttribute("data-status", "review");
});
