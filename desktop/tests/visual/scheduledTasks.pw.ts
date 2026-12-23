import { expect, test, type Page } from "@playwright/test";

/** 设了 TASK_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.TASK_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const open = async (page: Page, query = "") => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/tests/visual/scheduledTasksFixture.html?${query}`);
};
const dialogOf = (page: Page) => page.getByRole("dialog", { name: "新建任务" });
const startNew = async (page: Page, mode: RegExp) => {
  await page
    .getByRole("region", { name: "自动任务列表" })
    .getByRole("button", { name: "新建任务" })
    .click();
  await dialogOf(page).getByRole("button", { name: mode }).click();
};

test("自动任务：选触发方式、填空、试一次、创建，请求头不进任务记录", async ({
  page,
}) => {
  await open(page, "empty");
  await shoot(page, "empty");
  await startNew(page, /定时请求接口/);
  const dialog = dialogOf(page);
  const create = dialog.getByRole("button", { name: "创建" });
  await expect(create).toBeDisabled();
  await shoot(page, "new-http-blank");
  await dialog.getByRole("button", { name: "填入示例" }).click();
  await dialog.getByLabel("请求头").fill("Authorization: Bearer secret");
  await dialog.getByRole("button", { name: "试一次" }).click();
  await expect(dialog.getByRole("status")).toContainText("读到 2 条");
  await shoot(page, "new-http-tried");
  await dialog.getByRole("button", { name: "高级" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Agent 需要授权时" }),
  ).toHaveText(/每次问我/);
  await create.click();
  await expect(
    page.getByRole("heading", { name: "新工单先排查" }),
  ).toBeVisible();
  const { tasks, calls } = await page.evaluate(() => ({
    tasks: window.tasksFixture.tasks(),
    calls: window.tasksFixture.calls,
  }));
  expect(JSON.stringify(tasks)).not.toContain("secret");
  expect(tasks[0]).toMatchObject({
    schedule: { kind: "http", hasHeader: true },
    approval: "ask",
  });
  // 先存请求头再开始监听，否则第一次请求会没有登录信息。
  expect(calls.map(({ name }) => name)).toEqual(["sync", "setHeader", "sync"]);
  expect(calls[1]?.value).toEqual([
    tasks[0]?.id,
    "Authorization: Bearer secret",
  ]);
});

test("自动任务：试一次失败时原样给出原因", async ({ page }) => {
  await open(page, "empty");
  await startNew(page, /定时运行命令/);
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "填入示例" }).click();
  await dialog.getByRole("button", { name: "试一次" }).click();
  await expect(dialog.getByRole("status")).toContainText("命令退出码 1");
  await dialog.getByRole("button", { name: "重新选择" }).click();
  await dialog.getByRole("button", { name: /由其他程序触发/ }).click();
  await dialog.getByLabel("名称", { exact: false }).first().fill("nightly");
  await expect(dialog.getByText("aaw trigger nightly --title")).toBeVisible();
  // 选项目和其他地方一样只显示项目名。
  await dialog.getByRole("combobox", { name: "项目" }).click();
  await expect(page.getByRole("option", { name: "payment", exact: true })).toBeVisible();
  await shoot(page, "new-call-projects");
  await page.keyboard.press("Escape");
  await shoot(page, "new-call");
});

test("自动任务：任务页直接改触发和要求，保存后才生效", async ({ page }) => {
  await open(page, "task=tickets");
  await expect(page.getByText(/上次检查 .* · 下次/)).toBeVisible();
  await shoot(page, "page-http");
  await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0);
  await page.getByLabel("要求").fill("只写原因");
  const toggle = page.getByRole("switch", { name: "启用任务" });
  await expect(toggle).toBeDisabled();
  await page.getByRole("button", { name: "放弃修改" }).click();
  await expect(page.getByLabel("要求")).toHaveValue(/看懂工单描述/);
  await page.getByLabel("用哪个字段区分新旧").fill("ticketId");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("button", { name: "保存" })).toHaveCount(0);
  expect(
    await page.evaluate(() => window.tasksFixture.tasks()[0]?.schedule),
  ).toMatchObject({ key: "ticketId", hasHeader: true });
  await page.getByRole("button", { name: "监听日志" }).click();
  await expect(
    page.getByRole("complementary", { name: "监听日志" }),
  ).toContainText("请求失败：503");
  await shoot(page, "page-log");
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole("button", { name: "立即检查" })).toBeDisabled();
});

test("自动任务：来一条做一条；一下子来太多先停住，由人决定", async ({
  page,
}) => {
  await open(page, "task=build");
  await expect(page.getByText("正在监听")).toBeVisible();
  await page.evaluate(() =>
    window.tasksFixture.push("build", ["主干构建失败", "发布构建失败"]),
  );
  const history = page.getByRole("button", { name: /构建失败，成功/ });
  await expect(history).toHaveCount(2);
  await shoot(page, "page-call");
  await page.evaluate(() =>
    window.tasksFixture.push(
      "build",
      Array.from({ length: 21 }, (_, index) => `批量失败 ${index}`),
    ),
  );
  await expect(page.getByText("一下子来了 21 条，已停下")).toBeVisible();
  await expect(page.getByRole("button", { name: /批量失败/ })).toHaveCount(0);
  await shoot(page, "page-held");
  await page.getByRole("button", { name: "都不处理" }).click();
  await expect(page.getByText(/一下子来了/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /批量失败/ })).toHaveCount(0);
});

test("自动任务：监听失败时说明原因，侧栏能看出来", async ({ page }) => {
  await open(page, "task=issues");
  await expect(page.getByRole("alert")).toContainText(
    "需要先运行 gh auth login",
  );
  await expect(
    page
      .getByRole("region", { name: "自动任务列表" })
      .getByLabel(/gh auth login/),
  ).toBeVisible();
  await shoot(page, "page-problem");
});

test("自动任务：让 AI 写脚本，写完由人启用", async ({ page }) => {
  await open(page, "empty");
  await startNew(page, /让 AI 写脚本/);
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "填入示例" }).click();
  await shoot(page, "new-script");
  await dialog.getByRole("button", { name: "让 AI 写" }).click();
  await expect(page.getByText("AI 正在写脚本")).toBeVisible();
  await shoot(page, "page-script-writing");
  expect(await page.evaluate(() => window.tasksFixture.sent[0])).toContain(
    "盯着：Outlook 收件箱",
  );
  const id = await page.evaluate(() => window.tasksFixture.tasks()[0]!.id);
  await page.evaluate(
    (id) => window.tasksFixture.finishScript(id, "# minutes: 30\n'{}'"),
    id,
  );
  await expect(page.getByRole("textbox", { name: "脚本" })).toHaveValue(
    /minutes: 30/,
  );
  await expect(page.getByRole("combobox", { name: "多久一次" })).toHaveText(
    /每 30 分钟/,
  );
  const toggle = page.getByRole("switch", { name: "启用任务" });
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  await shoot(page, "page-script");
});

for (const theme of ["warm", "dark"])
  test(`${theme}：窄窗口和大字号不横向溢出`, async ({ page }) => {
    for (const id of ["tickets", "bills", "mail", "daily"]) {
      await open(page, `task=${id}&theme=${theme}`);
      await page.setViewportSize({ width: 1000, height: 860 });
      await page.evaluate(() =>
        document.documentElement.style.setProperty("--ui-font-size", "18px"),
      );
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
        id,
      ).toBe(true);
      await shoot(page, `narrow-${theme}-${id}`);
    }
  });

test("自动任务：运行限制能改，每项有说明；暂停后点继续", async ({ page }) => {
  await open(page, "empty");
  await startNew(page, /由其他程序触发/);
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "填入示例" }).click();
  await expect(dialog.getByText(/每小时 10 次 · 连续失败 3 次暂停/)).toBeVisible();
  await dialog.getByRole("button", { name: /运行限制/ }).click();
  for (const name of ["每小时最多运行", "连续失败后暂停", "单次最长运行", "最长等待授权"])
    await expect(dialog.getByRole("button", { name: `${name}说明` })).toBeVisible();
  await dialog.getByRole("spinbutton", { name: "每小时最多运行" }).fill("5");
  await dialog.getByRole("button", { name: "每小时最多运行说明" }).hover();
  await expect(page.getByRole("tooltip")).toContainText("次数上限");
  await shoot(page, "new-limits");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(() => window.tasksFixture.tasks()[0]?.limits),
  ).toEqual({ hourlyRuns: 5, failures: 3, runMinutes: 60, waitMinutes: 120 });

  await open(page, "task=build&paused");
  await expect(page.getByText("一小时内运行了 10 次，已暂停")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "自动任务列表" }).getByText("已暂停", { exact: true }),
  ).toBeVisible();
  await shoot(page, "page-paused");
  await page.getByRole("button", { name: "继续" }).click();
  await expect(page.getByText("一小时内运行了 10 次，已暂停")).toHaveCount(0);
});
