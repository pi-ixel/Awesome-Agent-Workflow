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
      const need = page.getByRole("region", { name: "需要你" });
      await expect(need.locator("[data-follow-up]")).toHaveCount(8);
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
    .getByRole("region", { name: "需要你" })
    .locator("[data-follow-up]")
    .evaluateAll((cards) =>
      cards.map((card) => (card as HTMLElement).dataset.status),
    );
  expect(order).toEqual([
    "attention",
    "attention",
    "attention",
    "attention",
    "review",
    "review",
    "proposed",
    "proposed",
  ]);
  await page
    .locator("[data-follow-up=wait]")
    .getByRole("button", { name: "去处理" })
    .click();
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
    const picker = page.getByRole("group", { name: "选择安排" });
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
    const picker = page.getByRole("group", { name: "选择安排" });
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

for (const theme of ["warm", "dark"])
  test(`${theme}：可以改成用工作流，运行中的直达工作流`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url(`theme=${theme}`));
    const card = page.locator("[data-follow-up=propose]");
    const picker = page.getByRole("group", { name: "选择安排" });
    await card.getByRole("button", { name: /^接着用会话/ }).click();
    await picker.getByRole("button", { name: "用工作流" }).click();
    const choices = picker.getByRole("list", { name: "工作流" });
    await expect(choices.getByRole("listitem")).toHaveCount(2);
    await shoot(page, `workflow-picker-${theme}`);
    await choices.getByRole("button", { name: /^AAW 轻量开发/ }).click();
    const chosen = card.getByRole("button", {
      name: "用工作流：AAW 轻量开发",
    });
    await expect(chosen).toBeFocused();
    await shoot(page, `workflow-card-${theme}`);
    // 再打开时已经展开，能看到选中的；也能改回新建会话。
    await chosen.click();
    await expect(
      choices.getByRole("button", { name: /^AAW 轻量开发/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await picker.getByRole("button", { name: "新建会话", exact: true }).click();
    await expect(card.getByRole("button", { name: "新建会话" })).toBeVisible();

    const flow = page.locator("[data-follow-up=flow]");
    await expect(flow).toContainText("「写设计」等你确认");
    await flow.getByRole("button", { name: "去处理" }).click();
    await flow.getByRole("button", { name: "打开工作流" }).click();
    expect(await page.evaluate(() => window.supervisorFixture.opened)).toEqual([
      "run-export",
      "run-export",
    ]);
    await page.goto(url(`theme=${theme}&detail=flow`));
    const detail = page.getByRole("dialog", { name: "跟进项详情" });
    await expect(
      detail.getByRole("button", { name: /^AAW 轻量开发/ }),
    ).toBeVisible();
    await shoot(page, `workflow-detail-${theme}`);
  });

test("A14 没有可用的工作流时没有这个选项，其余安排照常", async ({ page }) => {
  await page.goto(url("noworkflows"));
  const card = page.locator("[data-follow-up=propose]");
  await card.getByRole("button", { name: /^接着用会话/ }).click();
  const picker = page.getByRole("group", { name: "选择安排" });
  await expect(picker.getByRole("listitem")).toHaveCount(5);
  await expect(picker.getByRole("button", { name: "用工作流" })).toHaveCount(0);
});

test("保存失败时撤回并说明原因", async ({ page }) => {
  await page.goto(url("unsaved"));
  const card = page.locator("[data-follow-up=review]");
  await card.getByRole("button", { name: "完成" }).click();
  await expect(page.getByText(/没有保存，已撤回这次改动/)).toBeVisible();
  await expect(card).toHaveAttribute("data-status", "review");
});

test("账本：申请在两页都看得到，能决定、添加和撤回许可", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  for (const theme of ["warm", "dark"]) {
    await page.goto(url(`ledger&theme=${theme}`));
    await expect(page.getByRole("region", { name: "账本" })).toBeVisible();
    await expect(
      page
        .getByRole("group", { name: "OpenCode · GPT-5 替你定多少" })
        .getByRole("button", { name: "常规的自己定" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      page
        .getByRole("group", { name: "Chrys · GLM-4.6 替你定多少" })
        .getByRole("button", { name: "都问我" }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.getByText("修改任务「修登录页报错」").click();
    await page.getByText("删除文件：docs/old.png").click();
    await expect(page.getByText("没有登记")).toHaveCount(1);
    await shoot(page, `ledger-${theme}`);
  }
  const nav = page.getByRole("navigation", { name: "筛选跟进项" });
  await nav.getByRole("button", { name: "简报" }).click();
  const pending = page.getByRole("list", { name: "等你决定的申请" });
  await expect(pending.getByRole("listitem")).toHaveCount(2);
  const request = pending
    .getByRole("listitem")
    .filter({ hasText: "这类事你自己定：测试全过即可验收的改动" });
  await expect(request.getByRole("button", { name: "允许一次" })).toHaveCount(
    0,
  );
  await request.getByRole("button", { name: "批准" }).click();
  await pending.getByRole("button", { name: "允许一次" }).click();
  await expect(pending).toHaveCount(0);
  await nav.getByRole("button", { name: "账本" }).click();
  const rules = page.getByRole("region", { name: "按类别" });
  await expect(rules.getByRole("listitem")).toHaveCount(3);
  await rules.getByRole("button", { name: "添加类别" }).click();
  await rules.getByRole("button", { name: "问我" }).click();
  await rules.getByRole("textbox", { name: "哪类事" }).fill("对外发版");
  await shoot(page, "ledger-rule-add");
  await rules.getByRole("button", { name: "添加", exact: true }).click();
  await expect(
    rules.getByRole("listitem").filter({ hasText: "对外发版" }),
  ).toContainText("问我");
  await page
    .getByRole("group", { name: "Chrys · GLM-4.6 替你定多少" })
    .getByRole("button", { name: "尽量别找我" })
    .click();
  await expect(
    page
      .getByRole("group", { name: "Chrys · GLM-4.6 替你定多少" })
      .getByRole("button", { name: "尽量别找我" }),
  ).toHaveAttribute("aria-pressed", "true");
  const allowed = page.getByRole("region", { name: "允许做的事" });
  await expect(allowed.getByRole("listitem")).toHaveCount(3);
  await allowed.getByRole("button", { name: "添加许可" }).click();
  await allowed.getByRole("textbox", { name: "允许做什么" }).fill("更新依赖");
  await shoot(page, "ledger-add");
  await allowed.getByRole("button", { name: "允许", exact: true }).click();
  await expect(allowed.getByRole("listitem")).toHaveCount(4);
  const added = allowed.getByRole("listitem").filter({ hasText: "更新依赖" });
  await added.getByRole("button", { name: "撤回" }).click();
  await added.getByRole("button", { name: "确认撤回" }).click();
  await expect(added).toHaveCount(0);
  await page.getByRole("button", { name: "全部", exact: true }).last().click();
  await expect(page.getByText("查找会话")).toBeVisible();
});

test("账本没有内容、窄窗口", async ({ page }) => {
  await page.goto(url("ledger&empty"));
  await expect(page.getByText("没有记录")).toBeVisible();
  await shoot(page, "ledger-empty");
  await page.setViewportSize({ width: 1080, height: 900 });
  await page.goto(url("ledger"));
  await shoot(page, "ledger-1080");
});

test("定时任务：规则和结果，能展开、打开对话、新建和停用", async ({ page }) => {
  for (const theme of ["warm", "dark"]) {
    await page.goto(url(`schedules&theme=${theme}`));
    const results = page.getByRole("region", { name: "结果" });
    await expect(results.getByRole("listitem")).toHaveCount(4);
    await results.getByRole("button", { name: /写日报/ }).click();
    await expect(page.getByText("今日进展与已完成")).toBeVisible();
    await shoot(page, `schedules-${theme}`);
  }
  // 看过的不再算新结果。
  await expect(page.getByLabel("1 个新结果")).toHaveCount(0);

  await page
    .locator("[data-run=run-late]")
    .getByRole("button", { name: "打开对话" })
    .click();
  const chat = page.getByRole("complementary", { name: "Supervisor" });
  await expect(chat.getByRole("heading", { name: "写日报" })).toBeVisible();
  await shoot(page, "schedules-chat");
  await chat.getByRole("button", { name: "返回对话" }).click();
  await expect(chat.getByRole("heading", { name: "对话" })).toBeVisible();

  const rules = page.getByRole("list", { name: "已安排" });
  const daily = rules.getByRole("listitem").filter({ hasText: "写日报" });
  await daily.getByRole("switch").press("Space");
  await expect(daily.getByText("下次")).toHaveCount(0);
  await daily.getByRole("button", { name: "删除" }).click();
  await daily.getByRole("button", { name: "确认删除" }).click();
  await expect(rules.getByRole("listitem")).toHaveCount(2);

  await page.getByRole("button", { name: "新建", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建定时任务" });
  await dialog.getByLabel("任务名称").fill("看依赖更新");
  await dialog.getByLabel("任务描述").fill("列出有安全问题的依赖");
  await expect(dialog.getByText("由谁来做")).toHaveCount(0);
  await shoot(page, "schedules-new");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rules.getByText("看依赖更新")).toBeVisible();
});

test("定时任务：没有内容、窄窗口不横向溢出", async ({ page }) => {
  await page.goto(url("schedules&empty"));
  await expect(page.getByText("没有定时任务")).toBeVisible();
  await shoot(page, "schedules-empty");
  await page.setViewportSize({ width: 1080, height: 900 });
  await page.goto(url("schedules"));
  const hasOverflow = await page
    .getByRole("region", { name: "定时任务" })
    .getByRole("listitem")
    .evaluateAll((rows) =>
      rows.some((row) => row.scrollWidth > row.clientWidth + 1),
    );
  expect(hasOverflow).toBe(false);
  await shoot(page, "schedules-1080");
});

test("主动跟进：开关和次数，看过的说明写在卡片上，接手的能交还", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto("/tests/visual/supervisorFixture.html");
  const toggle = page.getByRole("switch", { name: "主动跟进" });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole("button", { name: "主动跟进设置" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "交还" })).toHaveCount(0);

  for (const theme of ["warm", "dark"]) {
    await page.goto(
      `/tests/visual/supervisorFixture.html?overseen&theme=${theme}`,
    );
    await expect(toggle).toBeChecked();
    const active = page.getByRole("region", { name: "进行中" });
    await expect(
      active
        .locator('[data-follow-up="stopped"]')
        .getByRole("status", { name: "Supervisor 在看" }),
    ).toBeVisible();
    await expect(
      page.locator('[data-follow-up="review"]').getByText(/三条完成标准/),
    ).toBeVisible();
    await expect(
      page.locator('[data-follow-up="fail"]').getByText("没有动静"),
    ).toBeVisible();
    await shoot(page, `oversight-${theme}`);
    await page.getByRole("button", { name: "主动跟进设置" }).click();
    const settings = page.getByRole("group", { name: "主动跟进设置" });
    await expect(settings.getByText("今天 4 次")).toBeVisible();
    await shoot(page, `oversight-settings-${theme}`);
    await settings.getByRole("button", { name: "10", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  }
  const taken = page.locator('[data-follow-up="run"]');
  await taken.getByRole("button", { name: "交还" }).click();
  await expect(taken.getByRole("button", { name: "交还" })).toHaveCount(0);

  await page.locator('[data-follow-up="review"]').click();
  const detail = page.getByRole("dialog", { name: "跟进项详情" });
  await expect(
    detail.getByText("Supervisor 的建议", { exact: true }),
  ).toBeVisible();
  await shoot(page, "oversight-detail");
  await detail.getByRole("button", { name: "最近一次查看" }).click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "l-review",
  );
});

test("在卡片上回会话：带出拟好的回答，详情里接着写，验收不满意能要求继续改", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("overseen&theme=dark"));
  const ask = page.locator('[data-follow-up="ask"]');
  await ask.getByRole("button", { name: "回答" }).click();
  const answer = page.getByRole("textbox", { name: "回答", exact: true });
  await expect(answer).toBeFocused();
  await expect(answer).toHaveValue("打 85 折");
  await shoot(page, "reply-card");
  await answer.fill("打 88 折");
  await ask.getByRole("button", { name: "加铂金会员折扣" }).click();
  const detail = page.getByRole("dialog", { name: "跟进项详情" });
  const inDetail = detail.getByRole("textbox", { name: "回答", exact: true });
  await expect(inDetail).toHaveValue("打 88 折");
  await shoot(page, "reply-detail");
  // Esc 只收起输入框。
  await inDetail.press("Escape");
  await expect(inDetail).toHaveCount(0);
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "回答" }).click();
  await inDetail.press("Enter");
  await expect(ask).toHaveAttribute("data-status", "running");
  await expect(detail.getByText("回答：打 88 折")).toBeVisible();
  await detail.getByRole("button", { name: "关闭" }).click();

  const review = page.locator('[data-follow-up="review"]');
  await review.getByRole("button", { name: "继续改" }).click();
  const more = review.getByRole("textbox", { name: "回复" });
  await expect(review.getByRole("button", { name: "发送" })).toBeDisabled();
  await more.fill("卸载后的残留目录也要测");
  await shoot(page, "reply-review");
  await review.getByRole("button", { name: "发送" }).click();
  await expect(review).toHaveAttribute("data-status", "running");
});

test("简报：需要你的写全，替你定的能撤回和纠正，在进行的一条一行", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  for (const theme of ["warm", "dark"]) {
    await page.goto(url(`brief&overseen&theme=${theme}`));
    const need = page.getByRole("region", { name: "需要你" });
    await expect(need.locator('[data-follow-up="ask"]')).toBeVisible();
    await expect(need.locator('[data-follow-up="stopped"]')).toHaveCount(0);
    const decided = page.getByRole("region", { name: "替你定了" });
    await expect(decided.locator("[data-decision]")).toHaveCount(2);
    await expect(
      decided.getByText("依据：完成标准：测试全部通过"),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "做完了" })
        .locator('[data-follow-up="done"]'),
    ).toBeVisible();
    const active = page.getByRole("region", { name: "在进行" });
    await expect(active.locator('[data-follow-up="run"]')).toBeVisible();
    await expect(active.locator('[data-follow-up="queue"]')).toBeVisible();
    await shoot(page, `brief-${theme}`);
  }

  const answer = page.locator('[data-decision="d-answer"]');
  await answer.getByRole("button", { name: "纠正" }).click();
  const correction = answer.getByRole("textbox", { name: "纠正" });
  await expect(correction).toBeFocused();
  await correction.fill("叫 rate 就行");
  await shoot(page, "brief-correct");
  await correction.press("Enter");
  await expect(answer.getByText("已纠正")).toBeVisible();

  const settled = page.locator('[data-decision="d-settled"]');
  await settled.getByRole("button", { name: "撤回" }).click();
  await expect(settled.getByText("已撤回")).toBeVisible();
  const reopened = page
    .getByRole("region", { name: "需要你" })
    .locator('[data-follow-up="settled"]');
  await expect(reopened).toHaveAttribute("data-status", "review");
  await expect(reopened.getByRole("textbox", { name: "回复" })).toBeFocused();
  await shoot(page, "brief-withdrawn");

  // 在结果上授权：带出它写的类别，改一句后确认。
  await answer.getByRole("button", { name: "这类以后问我" }).click();
  await expect(
    answer.getByRole("textbox", { name: "这类以后问我" }),
  ).toHaveValue("变量命名");
  await answer.getByRole("button", { name: "确认" }).click();
  await expect(
    answer.getByRole("button", { name: "这类以后问我" }),
  ).toHaveCount(0);
  const ask = page
    .getByRole("region", { name: "需要你" })
    .locator('[data-follow-up="ask"]');
  await ask.getByRole("button", { name: "这类以后你定" }).click();
  const rule = ask.getByRole("textbox", { name: "这类以后你定" });
  await rule.fill("会员折扣比例");
  await shoot(page, "brief-rule");
  await rule.press("Enter");
  await expect(ask.getByRole("button", { name: "这类以后你定" })).toHaveCount(
    0,
  );
  await page
    .getByRole("navigation", { name: "筛选跟进项" })
    .getByRole("button", { name: "账本" })
    .click();
  const rules = page.getByRole("region", { name: "按类别" });
  await expect(rules.getByRole("listitem")).toHaveCount(2);
  await expect(rules.getByText("会员折扣比例")).toBeVisible();
  await expect(rules.getByText("变量命名")).toBeVisible();
  await page
    .getByRole("navigation", { name: "筛选跟进项" })
    .getByRole("button", { name: "简报" })
    .click();

  await page
    .getByRole("region", { name: "在进行" })
    .getByRole("button", { name: "整理接口文档" })
    .click();
  await expect(page.getByRole("dialog", { name: "跟进项详情" })).toBeVisible();
});

test("简报：没有要处理的事、窄窗口不横向溢出", async ({ page }) => {
  await page.goto(url("brief&empty"));
  await expect(page.getByText("没有要你处理的事")).toBeVisible();
  await shoot(page, "brief-empty");
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(url("brief&overseen"));
  await expect(page.getByRole("region", { name: "替你定了" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await shoot(page, "brief-narrow");
});

test("主动跟进：窄窗口不横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto("/tests/visual/supervisorFixture.html?overseen");
  await expect(page.getByRole("switch", { name: "主动跟进" })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await shoot(page, "oversight-narrow");
});
