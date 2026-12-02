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
  // 新建时取消就放弃，不留下任务。
  await page.keyboard.type("不要的任务");
  await detail.getByRole("button", { name: "取消" }).click();
  await expect(detail).toBeHidden();
  await expect(page.getByText("不要的任务")).toHaveCount(0);
  // 标题框回车等于「创建」。
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.keyboard.type("先记一笔");
  await page.keyboard.press("Enter");
  await expect(detail).toBeHidden();
  const todo = page.getByRole("region", { name: "待办" });
  await expect(todo.locator("[data-task-card]").first()).toContainText(
    "先记一笔",
  );
  // 新建中直接交给 Agent：先创建，之后就是编辑，底部换成「完成」。
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.keyboard.type("写周报");
  await detail.getByRole("textbox", { name: "备注" }).fill("本周三件事");
  await detail.getByRole("button", { name: "新建会话处理" }).click();
  await expect(
    detail.getByRole("button", { name: "完成", exact: true }),
  ).toBeVisible();
  await expect(detail.getByRole("button", { name: "删除任务" })).toBeVisible();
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
  // 会话行本身不可点，跳转只由行尾按钮负责。
  await expect(
    detail
      .getByRole("listitem")
      .filter({ hasText: "新会话" })
      .getByRole("button"),
  ).toHaveCount(2);
  await detail.getByRole("button", { name: "完成", exact: true }).click();
  await expect(detail).toBeHidden();
  await expect(todo.locator("[data-task-card]").first()).toContainText(
    "先记一笔",
  );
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
  await card.getByRole("button", { name: "新建会话处理" }).click();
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

test("列可收起成窄条，收起后仍能接住拖来的卡片，展开的列有宽度上限", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  const todo = page.getByRole("region", { name: "待办" });
  const done = page.getByRole("region", { name: "已完成" });
  await done.getByRole("button", { name: "收起已完成" }).click();
  await page
    .getByRole("region", { name: "进行中" })
    .getByRole("button", { name: "收起进行中" })
    .click();
  const width = await todo.evaluate(
    (element) => element.getBoundingClientRect().width,
  );
  expect(width).toBeLessThanOrEqual(361);
  expect(
    await done.evaluate((element) => element.getBoundingClientRect().width),
  ).toBeLessThan(60);
  await shoot(page, "collapsed");
  await page.locator("[data-task-card=a]").dragTo(done);
  await expect(todo.locator("[data-task-card=a]")).toHaveCount(0);
  await done.getByRole("button", { name: /展开已完成/ }).click();
  await expect(done.locator("[data-task-card=a]")).toBeVisible();
});

test("侧栏项目分组可收起，项目行缩进在分组下", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  const group = page.getByRole("region", { name: "项目" });
  const header = group.getByRole("button", { name: /项目/ }).first();
  const all = page.getByRole("button", { name: /全部/ });
  const projectRow = group.getByRole("listitem").first();
  const [allBox, rowBox] = await Promise.all([
    all.boundingBox(),
    projectRow.boundingBox(),
  ]);
  expect(rowBox!.x).toBeGreaterThan(allBox!.x + 8);
  await shoot(page, "sidebar");
  await header.click();
  await expect(projectRow).toBeHidden();
});

test("拖动列右缘调列宽：卡片不跟着变宽，一行多排几张；双击恢复默认", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  const todo = page.getByRole("region", { name: "待办" });
  const handle = page.getByRole("separator", { name: "调整待办列宽" });
  const width = () =>
    todo.evaluate((element) => element.getBoundingClientRect().width);
  expect(Math.round(await width())).toBe(300);
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 420, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(400);
  const view = await page.evaluate(
    () => window.taskBoardFixture.board.store.getState().widths,
  );
  expect(view.todo).toBeGreaterThan(400);
  const cards = await todo.locator("[data-task-card]").evaluateAll((items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect();
      return { top: Math.round(box.top), width: box.width };
    }),
  );
  for (const card of cards) expect(card.width).toBeLessThanOrEqual(440);
  expect(cards[0]!.top).toBe(cards[1]!.top);
  await shoot(page, "resized");
  await handle.dblclick();
  await expect.poll(async () => Math.round(await width())).toBe(300);
});
