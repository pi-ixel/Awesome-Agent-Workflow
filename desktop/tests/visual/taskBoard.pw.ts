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

test("没打开 Supervisor 时看板不显示它的对话和交给它的入口", async ({
  page,
}) => {
  await page.goto(
    "/tests/visual/taskBoardFixture.html?no-supervisor&assistant=1",
  );
  await expect(page.getByRole("region", { name: "进行中" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Supervisor", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByPlaceholder(/说一件要做的事/)).toHaveCount(0);
  await page
    .getByRole("region", { name: "进行中" })
    .locator("[data-task-card]")
    .first()
    .click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "打开详情" })).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "交给 Supervisor" }),
  ).toHaveCount(0);
});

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

const taskDates = (page: Page, id: string) =>
  page.evaluate((taskId) => {
    const task = window.taskBoardFixture.board.store
      .getState()
      .tasks.find((item) => item.id === taskId)!;
    return [task.startDate, task.dueDate];
  }, id);
const localDay = (page: Page, offset: number) =>
  page.evaluate((days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }, offset);

for (const theme of ["warm", "dark"]) {
  test(`${theme}：卡片显示逾期、今天到期、明天到期`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(`/tests/visual/taskBoardFixture.html?theme=${theme}`);
    await expect(
      page.locator("[data-task-card=a] [data-due-mark=today]"),
    ).toHaveText("今天到期");
    await expect(
      page.locator("[data-task-card=b] [data-due-mark=tomorrow]"),
    ).toHaveText("明天到期");
    await expect(
      page.locator("[data-task-card=e] [data-due-mark=overdue]"),
    ).toHaveText("逾期 2 天");
    // 已完成的不再提示。
    await expect(
      page.locator("[data-task-card=h] [data-due-mark]"),
    ).toHaveCount(0);
    await shoot(page, `dates-board-${theme}`);
  });

  test(`${theme}：日历月视图与周视图`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(
      `/tests/visual/taskBoardFixture.html?theme=${theme}&view=calendar`,
    );
    await expect(page.locator("[data-calendar-task=a]").first()).toBeVisible();
    await expect(page.locator("[data-calendar-task=c]")).toHaveCount(0);
    // 今天挤进三条：一格放不下，余下的写「还有 N 项」。
    await page.evaluate(
      async (due) => {
        for (const title of ["日程一", "日程二", "日程三"])
          await window.taskBoardFixture.board.create({ title, dueDate: due });
      },
      await localDay(page, 0),
    );
    const more = page.getByRole("button", { name: "还有 2 项" });
    await expect(more).toBeVisible();
    await shoot(page, `calendar-month-${theme}`);
    await more.click();
    await expect(page.getByRole("button", { name: /日程三/ })).toBeVisible();
    await page.getByRole("button", { name: "月", exact: true }).click();
    await page.getByRole("button", { name: "周", exact: true }).click();
    await expect(
      page.locator("[data-calendar-task=a] [data-due-mark=today]"),
    ).toBeVisible();
    await shoot(page, `calendar-week-${theme}`);
    // 双击空白日子新建一条当天截止的任务。
    const today = await localDay(page, 0);
    await page.locator(`[data-day="${today}"]`).dblclick({
      position: { x: 20, y: 440 },
    });
    const detail = page.getByRole("dialog", { name: "任务详情" });
    await expect(detail.getByLabel("截止日")).toHaveValue(today);
    await page.keyboard.type("日历上新建");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: /日历上新建/ }),
    ).toBeVisible();
  });

  test(`${theme}：时间线只拖边缘改起止，拖动中有明显反馈`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(
      `/tests/visual/taskBoardFixture.html?theme=${theme}&view=timeline`,
    );
    const timeline = page.getByRole("region", { name: "时间线" });
    await expect(
      timeline.getByRole("region", { name: "未排期" }),
    ).toBeVisible();
    // 未排期的那一行上没有可拖的东西。
    await expect(page.locator("[data-timeline-row=c] [data-edge]")).toHaveCount(
      0,
    );
    const bar = page.locator("[data-timeline-bar=d]");
    await bar.hover();
    // 等把手淡入。
    await page.waitForTimeout(250);
    await shoot(page, `timeline-${theme}`);
    // 拖右缘把截止日延后两天：拖动中留虚线原位、参考线、表头标记和新日期。
    const dueHandle = page.locator("[data-timeline-row=d] [data-edge=due]");
    const handleBox = (await dueHandle.boundingBox())!;
    const y = handleBox.y + handleBox.height / 2;
    await page.mouse.move(handleBox.x + handleBox.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 72, y, {
      steps: 6,
    });
    await expect(page.locator("[data-timeline-guide]")).toBeVisible();
    await expect(
      page.locator(`[data-timeline-marked="${await localDay(page, 6)}"]`),
    ).toBeVisible();
    await expect(page.locator("[data-timeline-label=d]")).toContainText("截止");
    await shoot(page, `timeline-dragging-${theme}`);
    await page.mouse.up();
    expect(await taskDates(page, "d")).toEqual([
      await localDay(page, -3),
      await localDay(page, 6),
    ]);
    await expect(page.locator("[data-timeline-guide]")).toHaveCount(0);
    // 只有截止日的菱形：往左拖出开始日，连成一段。
    const startHandle = page.locator("[data-timeline-row=a] [data-edge=start]");
    await startHandle.hover();
    const startBox = (await startHandle.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(
      startBox.x + startBox.width / 2 - 72,
      startBox.y + startBox.height / 2,
      { steps: 6 },
    );
    await page.mouse.up();
    expect(await taskDates(page, "a")).toEqual([
      await localDay(page, -2),
      await localDay(page, 0),
    ]);
    // 按住条身拖动不改日期，只当点击打开详情。
    const body = (await bar.boundingBox())!;
    await page.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
    await page.mouse.down();
    await page.mouse.move(body.x + body.width / 2 + 90, body.y + 4, {
      steps: 4,
    });
    await page.mouse.up();
    expect(await taskDates(page, "d")).toEqual([
      await localDay(page, -3),
      await localDay(page, 6),
    ]);
    await expect(page.getByRole("dialog", { name: "任务详情" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "周", exact: true }).click();
    await shoot(page, `timeline-week-${theme}`);
  });
}

test("详情里开始、截止并排，先选开始日也行；右键推迟一天", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 760 });
  await page.goto("/tests/visual/taskBoardFixture.html");
  await page.getByRole("button", { name: "买咖啡豆" }).click();
  const detail = page.getByRole("dialog", { name: "任务详情" });
  const startInput = detail.getByLabel("开始日", { exact: true });
  const dueInput = detail.getByLabel("截止日", { exact: true });
  await expect(startInput).toBeVisible();
  await expect(dueInput).toBeVisible();
  // 先选开始日：先按这一天截止保存，开始框里仍是它。
  const start = await localDay(page, 1);
  await startInput.fill(start);
  expect(await taskDates(page, "c")).toEqual([null, start]);
  await expect(startInput).toHaveValue(start);
  await expect(dueInput).toHaveValue(start);
  // 再选截止日，连成一段。
  const due = await localDay(page, 3);
  await dueInput.fill(due);
  expect(await taskDates(page, "c")).toEqual([start, due]);
  await shoot(page, "detail-dates");
  await detail.getByRole("button", { name: "完成", exact: true }).click();
  await page.locator("[data-task-card=c]").click({ button: "right" });
  await page.getByRole("menuitem", { name: "日期" }).click();
  await page.getByRole("menuitem", { name: "推迟一天" }).click();
  expect(await taskDates(page, "c")).toEqual([
    await localDay(page, 2),
    await localDay(page, 4),
  ]);
});

for (const theme of ["warm", "dark"]) {
  test(`${theme}：Supervisor 抽屉空态、快捷指令发送、内嵌对话撑满高度与批次撤销`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(`/tests/visual/taskBoardFixture.html?theme=${theme}`);
    const toggle = page.getByRole("button", {
      name: "Supervisor",
      exact: true,
    });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    const drawer = page.getByRole("complementary", { name: "Supervisor" });
    await expect(drawer).toBeVisible();
    await shoot(page, `assistant-empty-${theme}`);

    // 点击快捷指令发出首条消息，切换到 EmbeddedView 且撑满抽屉高度
    await drawer.getByRole("button", { name: "梳理今日待办" }).click();
    await expect(drawer.getByText("查看看板任务")).toBeVisible();
    await expect(drawer.getByText("今天优先处理这 3 件事")).toBeVisible();
    await expect(drawer.getByText("Supervisor 已更新 1 项任务")).toBeVisible();

    // 验证内嵌对话占满抽屉（底部输入框贴底，没有高度塌陷）
    const box = await drawer.boundingBox();
    const composerBox = await drawer
      .getByPlaceholder("说一件要做的事…")
      .boundingBox();
    expect(box).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(composerBox!.y + composerBox!.height).toBeGreaterThan(
      box!.y + box!.height - 100,
    );
    await shoot(page, `assistant-active-${theme}`);

    // 撤销批次改动后，新建的任务被回滚
    await expect(
      page.getByRole("region", { name: "待办" }).getByText("补齐发布检查清单"),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "撤销" }).click();
    await expect(
      page.getByRole("region", { name: "待办" }).getByText("补齐发布检查清单"),
    ).toHaveCount(0);
    await expect(drawer.getByText("Supervisor 已更新")).toHaveCount(0);

    // 打开「选择关联任务」独立子视图，演示跨项目累积选择：先在 aaw-desktop 选进行中，再切 company-site 补选
    await drawer.getByRole("button", { name: "指定任务" }).click();
    const picker = drawer.getByRole("region", { name: "指定相关任务" });
    await expect(picker).toBeVisible();
    await picker.getByRole("button", { name: /^aaw-desktop/ }).click();
    await picker.getByRole("button", { name: "进行中", exact: true }).click();
    await expect(
      picker.getByRole("button", { name: "确定（已选 3 项）" }),
    ).toBeVisible();
    await picker.getByRole("button", { name: /^company-site/ }).click();
    await picker.getByText("首页改版").click();
    await expect(
      picker.getByRole("button", { name: "确定（已选 4 项）" }),
    ).toBeVisible();
    await picker.getByRole("button", { name: "已选 4", exact: true }).click();
    await expect(picker.getByRole("checkbox")).toHaveCount(4);
    await shoot(page, `assistant-picker-${theme}`);
    await picker.getByRole("button", { name: "确定（已选 4 项）" }).click();
    await expect(drawer.getByText("仅限 4 项指定任务")).toBeVisible();

    // 打开「自定义快捷指令」管理并新建一条自定义日报
    await drawer.getByRole("button", { name: "自定义快捷指令" }).click();
    await expect(
      drawer.getByRole("button", { name: "新建快捷指令" }),
    ).toBeVisible();
    await shoot(page, `assistant-manager-${theme}`);
    await drawer.getByRole("button", { name: "新建快捷指令" }).click();
    await drawer.getByLabel("名称").fill("研发日报");
    await drawer.getByLabel("提示词").fill("按项目输出 3 条核心研发进展。");
    await drawer.getByRole("button", { name: "保存" }).click();
    await expect(drawer.getByText("研发日报")).toBeVisible();
    await drawer.getByRole("button", { name: "返回对话" }).click();
  });
}
