import { expect, test, type Page } from "@playwright/test";

/** 设了 TASK_BOARD_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.TASK_BOARD_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  // 等弹窗与悬停的过渡结束再截。
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
};

for (const theme of ["warm", "dark"]) {
  test(`${theme}：三列看板排版、长标题换行、各字号无横向溢出`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(`/tests/visual/taskBoardFixture.html?theme=${theme}`);
    await expect(
      page
        .getByRole("region", { name: "待办" })
        .getByText("整理 0.1.76 发布说明"),
    ).toBeVisible();
    for (const size of [12, 14, 20]) {
      await page.evaluate(
        (value) =>
          document.documentElement.style.setProperty(
            "--ui-font-size",
            `${value}px`,
          ),
        size,
      );
      for (const name of ["待办", "进行中", "已完成"]) {
        const overflow = await page
          .getByRole("region", { name })
          .evaluate((element) =>
            [...element.querySelectorAll("[data-task-card]")].some(
              (card) => card.scrollWidth > card.clientWidth + 1,
            ),
          );
        expect(overflow, `${name} ${size}px`).toBe(false);
      }
      await shoot(page, `board-${theme}-${size}`);
    }
  });
}

test("拖动卡片换列并落在指定位置，键盘 Alt+方向键换列", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  const doing = page.getByRole("region", { name: "进行中" });
  const done = page.getByRole("region", { name: "已完成" });
  await page
    .locator("[data-task-card=a]")
    .dragTo(doing.locator("[data-task-card=e]"), {
      targetPosition: { x: 40, y: 4 },
    });
  await expect(doing.locator("[data-task-card=a]")).toBeVisible();
  const order = await doing
    .locator("[data-task-card]")
    .evaluateAll((cards) =>
      cards.map((card) => (card as HTMLElement).dataset.taskCard),
    );
  expect(order.indexOf("a")).toBe(order.indexOf("e") - 1);
  await page
    .getByRole("button", { name: "修复登录窗口在多显示器下的定位" })
    .focus();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(done.locator("[data-task-card=d]")).toBeVisible();
});

test("新建与编辑共用详情，交给 Agent 直接发出", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  const detail = page.getByRole("dialog", { name: "任务详情" });
  await expect(detail.getByRole("textbox", { name: "任务标题" })).toBeFocused();
  await shoot(page, "create");
  await page.keyboard.type("写周报");
  await page.keyboard.press("Enter");
  const todo = page.getByRole("region", { name: "待办" });
  await expect(todo.locator("[data-task-card]").first()).toContainText(
    "写周报",
  );
  await expect(detail.getByRole("button", { name: "删除任务" })).toBeVisible();
  await detail.getByRole("textbox", { name: "备注" }).fill("本周三件事");
  await detail.getByRole("button", { name: "交给 Agent" }).click();
  await expect(
    detail.getByRole("listitem").filter({ hasText: "新会话" }),
  ).toHaveCount(1);
  await expect(
    detail.getByRole("button", { name: "进行中", pressed: true }),
  ).toBeVisible();
  const sent = await page.evaluate(() => window.taskBoardFixture.sent);
  expect(sent).toEqual([
    {
      taskId: expect.any(String),
      workspacePath: "D:/dev/aaw-desktop",
      prompt: "写周报\n\n本周三件事",
    },
  ]);
  await shoot(page, "detail-after-send");
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  // 打开已有任务：同一个视图。
  await page.getByRole("button", { name: "整理 0.1.76 发布说明" }).click();
  await expect(detail.getByRole("textbox", { name: "备注" })).toHaveValue(
    "合并 #590 之后的修复，按功能分组",
  );
  await shoot(page, "detail");
  await detail.getByRole("button", { name: "关联会话" }).click();
  await expect(
    page.getByRole("option", { name: /排查启动变慢/ }),
  ).toBeVisible();
  await shoot(page, "link-menu");
});

test("不挂项目的任务交给 Agent 时就地选项目", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  const card = page.locator("[data-task-card=c]");
  await card.hover();
  await card.getByRole("button", { name: "交给 Agent" }).click();
  await shoot(page, "pick-project");
  await page.getByRole("menuitem", { name: /company-site/ }).click();
  await expect(
    page.getByRole("region", { name: "进行中" }).locator("[data-task-card=c]"),
  ).toBeVisible();
  const sent = await page.evaluate(() => window.taskBoardFixture.sent);
  expect(sent).toEqual([
    { taskId: "c", workspacePath: "D:/dev/company-site", prompt: "买咖啡豆" },
  ]);
});
