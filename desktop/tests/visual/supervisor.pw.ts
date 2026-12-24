import { expect, test, type Page } from "@playwright/test";

/** 设了 SUPERVISOR_SHOTS 时把各状态截图存到这个目录，供人工评审。 */
const shots = process.env.SUPERVISOR_SHOTS;
const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const url = (query: string) => `/tests/visual/supervisorFixture.html?${query}`;
const sidebar = (page: Page) =>
  page.getByRole("region", { name: "Supervisor", exact: true });
const fits = async (page: Page) =>
  page.evaluate(() => {
    const wide = [
      ...document.querySelectorAll("aside, main, aside li, main li"),
    ]
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .filter((element) => getComputedStyle(element).overflowX !== "auto");
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      wide: wide.map((element) => element.textContent?.slice(0, 40)),
    };
  });

for (const theme of ["warm", "dark"])
  test(`${theme}：每一页在窄窗口和大字号下都不横向溢出`, async ({ page }) => {
    // 要打开 15 次页面。
    test.slow();
    for (const [width, size] of [
      [1440, 14],
      [1080, 14],
      [1280, 20],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      for (const [name, query] of [
        ["brief", "pending"],
        ["matter", "thread=m-promo"],
        ["schedules", "page=schedules"],
        ["records", "page=records"],
        ["settings", "page=settings"],
      ] as const) {
        await page.goto(url(`${query}&theme=${theme}`));
        await page.evaluate(
          (value) =>
            document.documentElement.style.setProperty(
              "--ui-font-size",
              `${value}px`,
            ),
          size,
        );
        await expect(
          sidebar(page).getByRole("button", { name: /大促满减/ }),
        ).toBeVisible();
        expect(await fits(page), `${name} ${width}px ${size}px`).toEqual({
          page: 0,
          wide: [],
        });
        await shoot(page, `${name}-${theme}-${width}-${size}`);
      }
    }
  });

test("侧栏：主对话在最上面，事项按要不要用户处理分组", async ({ page }) => {
  await page.goto(url(""));
  const groups = sidebar(page).getByRole("navigation", { name: "事项" });
  await expect(groups.getByRole("region")).toHaveCount(4);
  await expect(
    groups.getByRole("region", { name: "等你" }).getByRole("listitem"),
  ).toHaveCount(6);
  // 只有没看过的亮着；点开就灭，事情仍在「等你」里。
  const fresh = groups.getByText("加铂金会员折扣");
  const weight = () =>
    fresh.evaluate((element) => getComputedStyle(element).fontWeight);
  expect(await weight()).toBe("600");
  await fresh.click();
  await expect.poll(weight).toBe("400");
  await expect(
    groups.getByRole("region", { name: "等你" }).getByRole("listitem"),
  ).toHaveCount(6);
  const ended = groups.getByRole("region", { name: "已结束" });
  await expect(ended.getByRole("listitem")).toHaveCount(0);
  await ended.getByRole("button", { name: /已结束/ }).click();
  await expect(ended.getByText("清理过期缓存")).toBeVisible();
  await groups.getByRole("button", { name: /大促满减/ }).click();
  await expect(
    page.getByRole("complementary").getByRole("region", { name: "事项" }),
  ).toBeVisible();
  await sidebar(page).getByRole("button", { name: "主对话" }).click();
  await expect(page.getByRole("region", { name: "简报" })).toBeVisible();
});

test("简报：先写等你的，能点一下就办的直接办", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.goto(url("pending"));
  const brief = page.getByRole("region", { name: "简报" });
  await expect(
    brief.getByRole("list", { name: "等你决定的申请" }).getByRole("listitem"),
  ).toHaveCount(2);
  const card = (title: string) =>
    brief.getByRole("region").filter({ hasText: title }).last();
  await expect(card("加铂金会员折扣").getByText("打 85 折")).toBeVisible();
  // 写明要授权什么，不离开这里就能批；关掉只是先不处理。
  const install = brief.getByRole("group", {
    name: "「升级依赖」要你允许",
  });
  await expect(
    install.getByText("运行 npm install --save-dev vitest"),
  ).toBeVisible();
  const decided = () =>
    page.evaluate(() => window.supervisorFixture.decided.length);
  await install.getByRole("button", { name: "审批" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "权限审批" })).toHaveCount(0);
  expect(await decided()).toBe(0);
  await install.getByRole("button", { name: "审批" }).click();
  await page
    .getByRole("dialog", { name: "权限审批" })
    .getByRole("button", { name: "允许" })
    .click();
  await expect.poll(decided).toBe(1);
  // 回过话的排在后面，不再给同一句建议。
  await expect(card("把 SDK 推到内部仓库").getByText(/你回过/)).toBeVisible();
  await expect(
    card("把 SDK 推到内部仓库").getByRole("group", { name: "建议的回答" }),
  ).toHaveCount(0);
  // 发送就在建议的那句旁边，等于自己在这件事的对话里说。
  await card("加铂金会员折扣")
    .getByRole("group", { name: "建议的回答" })
    .getByRole("button", { name: "就这样回" })
    .click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.supervisorFixture.sent.map(({ text }) => text),
      ),
    )
    .toEqual(["打 85 折"]);
  await card("补充技能管理的回归用例")
    .getByRole("button", { name: "通过" })
    .click();
  await expect(
    brief
      .getByRole("region", { name: "上次之后做完的" })
      .getByText("补充技能管理的回归用例"),
  ).toBeVisible();
});

test("事项：做到没有要看证据，改要求留着前后，能撤回", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.goto(url("thread=m-promo"));
  const matter = page
    .getByRole("complementary")
    .getByRole("region", { name: "事项" });
  const goal = matter.getByRole("region", { name: "目标", exact: true });
  const terms = matter.getByRole("region", { name: "完成标准" });
  // 会话自己说做到了的不算。
  await expect(terms.getByText("1/4")).toBeVisible();
  await expect(
    terms.getByRole("img", { name: "只有会话自己说做到了" }),
  ).toHaveCount(1);
  await terms.getByRole("button", { name: /^满 300 减 50/ }).click();
  await expect(terms.getByText("24 passed")).toBeVisible();
  await shoot(page, "matter-evidence");

  await goal.getByRole("button", { name: "修改目标和标准" }).click();
  const form = matter.getByRole("region", { name: "修改目标和标准" });
  const lines = form.getByRole("textbox", { name: "完成标准" });
  await lines.fill(`${await lines.inputValue()}\n预售商品不参加`);
  await shoot(page, "matter-edit");
  await form.getByRole("button", { name: "保存" }).click();
  await expect(
    terms.getByText("预售商品不参加", { exact: true }),
  ).toBeVisible();
  const changes = matter.getByRole("region", { name: "改过的要求" });
  await changes.getByText("改过的要求").click();
  await expect(changes.getByRole("listitem")).toHaveCount(2);
  await changes.getByRole("button", { name: "撤回这次改动" }).click();
  await expect(changes.getByRole("listitem")).toHaveCount(1);
  await expect(terms.getByText("预售商品不参加")).toHaveCount(0);

  const works = matter.getByRole("region", { name: "执行会话" });
  await works.getByRole("button", { name: "打开会话" }).first().click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "s-order",
  );
  await works.getByRole("button", { name: "不发了" }).click();
  await expect(works.getByText(/赠品不算/)).toHaveCount(0);
});

test("事项：没做到的在前面写全，做到的收成一行；来龙去脉收着，点开才看", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.goto(url("thread=m-long"));
  const matter = page
    .getByRole("complementary")
    .getByRole("region", { name: "事项" });
  const terms = matter.getByRole("region", { name: "完成标准" });
  await expect(terms.getByText("7/9")).toBeVisible();
  await expect(terms.getByText(/不平时报错/)).toBeVisible();
  await expect(terms.getByText("差 1 分时没有报错")).toBeVisible();
  await expect(terms.getByText("免运费")).not.toBeVisible();
  await terms.getByText("做到的").click();
  // 只留短句，点开看细节和凭什么。
  await expect(terms.getByText("免运费", { exact: true })).toBeVisible();
  await expect(terms.getByText(/满 99 元免/)).toHaveCount(0);
  await terms.getByRole("button", { name: "免运费" }).click();
  await expect(terms.getByText(/满 99 元免/)).toBeVisible();
  await expect(terms.getByText("20 passed")).toBeVisible();

  const works = matter.getByRole("region", { name: "执行会话" });
  await expect(works.getByText(/8 项测试通过/)).toHaveCount(0);
  await works.getByRole("button", { name: "下单用券与运费" }).click();
  await expect(works.getByText(/8 项测试通过/)).toBeVisible();
  await expect(works.getByText(/用券规则是它定的/)).toBeVisible();

  const said = matter.getByText(/这样客服好解释/);
  await expect(said).not.toBeVisible();
  await matter.getByText("定过的").click();
  await expect(said).toBeVisible();
  await shoot(page, "matter-long");
});

test("事项：每种等你的状态都说清要做什么；结束后能重新打开", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [id, label, action] of [
    ["m-start", "等你确认开始", "开始"],
    ["m-ask", "等你回答", "就这样回"],
    ["m-review", "等你验收", "通过"],
    ["m-session", "会话在等你", "审批"],
    ["m-failed", "出错了", "再试一次"],
  ] as const) {
    await page.goto(url(`thread=${id}`));
    const card = page
      .getByRole("complementary")
      .getByRole("region", { name: label });
    await expect(card.getByRole("button", { name: action })).toBeVisible();
    await shoot(page, `waiting-${id}`);
  }
  await page.goto(url("thread=m-done"));
  const matter = page.getByRole("complementary");
  await expect(matter.getByRole("region", { name: "结果" })).toContainText(
    "删了 3.2 GB",
  );
  await shoot(page, "ended");
  await matter.getByRole("button", { name: "重新打开" }).click();
  await expect(matter.getByRole("button", { name: "不做了" })).toBeVisible();
});

test("对话：换过一段的能看更早的；打不开时留在记录上，写明原因", async ({
  page,
}) => {
  await page.goto(url(""));
  const talk = page.getByRole("region", { name: "主对话" });
  // 刚换过一段、还没说话：上一段接在上面，写明为什么换，不像一个空的新对话。
  const before = talk.getByRole("region", { name: "上一段对话" });
  await expect(before.getByText("去年双十一的满减是怎么做的")).toBeVisible();
  await expect(before.getByText(/换了 Agent/)).toBeVisible();
  await expect(talk.getByText(/想推进什么/)).toHaveCount(0);
  await shoot(page, "switched");
  await talk.getByRole("button", { name: "更早的对话" }).click();
  await expect(talk.getByText("去年双十一的满减是怎么做的")).toBeVisible();
  await shoot(page, "earlier");
  await talk.getByRole("button", { name: "返回现在的对话" }).click();
  // 事项的对话还没说过话：开头是这件事当时怎么谈的。
  await page.goto(url("thread=m-talk"));
  const origin = page.getByRole("region", { name: "这件事的来由" });
  await expect(origin.getByText("可以，先记下来")).toBeVisible();
  await expect(origin.getByText(/记成了事项/)).toBeVisible();
  await expect(page.getByText(/想推进什么/)).toHaveCount(0);
  await shoot(page, "matter-origin");
  await page.goto(url("offline"));
  await expect(talk.getByText("满减做到哪了")).toBeVisible();
  await expect(talk.getByText(/没有找到 chrys/)).toBeVisible();
  await expect(talk.getByRole("button", { name: "重试" })).toBeVisible();
  await shoot(page, "offline");
});

test("没有内容、读不出来和存不下时都说明情况", async ({ page }) => {
  for (const theme of ["warm", "dark"]) {
    await page.goto(url(`empty&theme=${theme}`));
    await expect(page.getByText("手上没有事")).toBeVisible();
    await shoot(page, `empty-${theme}`);
  }
  await page.goto(url("empty&page=records"));
  await expect(page.getByText("这段时间没有运行")).toBeVisible();
  await page.goto(url("empty&page=schedules"));
  await expect(page.getByText("没有定时任务")).toBeVisible();
  await page.goto(url("unsaved&thread=m-review"));
  const accept = page.getByRole("button", { name: "通过", exact: true });
  await accept.click();
  await expect(page.getByText(/磁盘已满/)).toBeVisible();
  await expect(accept).toBeVisible();
});

test("定时任务：规则和结果，能展开、打开对话、新建和停用", async ({ page }) => {
  await page.goto(url("page=schedules"));
  const results = page.getByRole("region", { name: "结果" });
  await expect(results.getByRole("listitem")).toHaveCount(4);
  await results.getByRole("button", { name: /写日报/ }).click();
  await expect(page.getByText("今日进展与已完成")).toBeVisible();
  // 看过的不再算新结果。
  await expect(page.getByLabel("1 个新结果")).toHaveCount(0);
  await page
    .locator("[data-run=run-late]")
    .getByRole("button", { name: "打开对话" })
    .click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "run-late",
  );

  const rules = page.getByRole("list", { name: "已安排" });
  const daily = rules.getByRole("listitem").filter({ hasText: "写日报" });
  await daily.getByRole("switch").press("Space");
  await expect(daily.getByText("下次")).toHaveCount(0);
  await daily.getByRole("button", { name: "删除" }).click();
  await daily.getByRole("button", { name: "确认删除" }).click();
  await expect(rules.getByRole("listitem")).toHaveCount(2);

  await page.getByRole("button", { name: "新建", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建任务" });
  await dialog.getByLabel("任务名称").fill("看依赖更新");
  await dialog.getByLabel("让 Agent 做什么").fill("列出有安全问题的依赖");
  await shoot(page, "schedules-new");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rules.getByText("看依赖更新")).toBeVisible();
});

test("记录：每次为什么开始、做了什么；导出默认不带会话原文", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("page=records"));
  const records = page.getByRole("region", { name: "记录", exact: true });
  await records.getByText("满减做到哪了").click();
  const steps = records.getByRole("list", { name: "看了什么、做了什么" });
  await expect(steps.getByRole("listitem")).toHaveCount(2);
  await expect(steps.getByText("没成功")).toBeVisible();
  await shoot(page, "records-open");
  await records.getByRole("button", { name: "导出" }).click();
  const dialog = page.getByRole("dialog", { name: "导出运行记录" });
  await expect(
    dialog.getByRole("checkbox", { name: "也包含它读到的会话内容" }),
  ).not.toBeChecked();
  await shoot(page, "records-export");
  await dialog.getByRole("button", { name: "导出" }).click();
  await expect(dialog).toHaveCount(0);
  const [saved] = await page.evaluate(() => window.supervisorFixture.saved);
  expect(saved).toContain("满减做到哪了");

  await records.getByRole("tab", { name: "账本" }).click();
  await records.getByText("修改任务「修登录页报错」").click();
  await expect(records.getByText("2026-12-14")).toBeVisible();
  await expect(records.getByText("查找会话")).toHaveCount(0);
  // 交给他定的：不点开就看得到问了什么、他怎么说的。
  const asked = records.locator("details", { hasText: "一单最多用两张" });
  await expect(asked.locator("summary")).toHaveText(
    "交给你决定优惠券能不能和满减叠加？建议不叠加，去年也没有开。你说：可以叠加，但是一单最多用两张",
  );
  await expect(records.getByText("还没回")).toHaveCount(1);
  await shoot(page, "records-ledger-closed");
  await asked.locator("summary").click();
  await expect(asked.getByText("它的建议")).toBeVisible();
  await expect(asked.getByText("不叠加", { exact: true })).toBeVisible();
  await shoot(page, "records-ledger");
  await records.getByRole("button", { name: "全部", exact: true }).click();
  await expect(records.getByText("查找会话")).toBeVisible();
});

test("设置：放手程度、准则和范围都在一处改", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2200 });
  await page.goto(url("page=settings"));
  const settings = page.getByRole("region", { name: "Supervisor 设置" });
  await shoot(page, "settings-all");
  await settings
    .getByRole("combobox", { name: "Supervisor 用的 Agent" })
    .click();
  await expect(page.getByRole("option")).toHaveText([
    "Chrys",
    "Codex",
    "我的 Agent",
  ]);
  await page.keyboard.press("Escape");
  const stance = settings.getByRole("group", {
    name: "Chrys · GLM-4.6 替你定多少",
  });
  await expect(stance.getByRole("button", { name: "都问我" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await stance.getByRole("button", { name: "尽量别找我" }).click();
  await expect(
    stance.getByRole("button", { name: "尽量别找我" }),
  ).toHaveAttribute("aria-pressed", "true");

  const rules = settings.getByRole("region", { name: "按类别" });
  await rules.getByRole("button", { name: "添加类别" }).click();
  await rules.getByRole("button", { name: "问我" }).click();
  await rules.getByRole("textbox", { name: "哪类事" }).fill("对外发版");
  await rules.getByRole("button", { name: "添加", exact: true }).click();
  await expect(
    rules.getByRole("listitem").filter({ hasText: "对外发版" }),
  ).toContainText("问我");

  const allowed = settings.getByRole("region", { name: "允许做的事" });
  await allowed.getByRole("button", { name: "添加许可" }).click();
  await allowed.getByRole("textbox", { name: "允许做什么" }).fill("更新依赖");
  await allowed.getByRole("button", { name: "允许", exact: true }).click();
  const added = allowed.getByRole("listitem").filter({ hasText: "更新依赖" });
  await added.getByRole("button", { name: "撤回" }).click();
  await added.getByRole("button", { name: "确认撤回" }).click();
  await expect(added).toHaveCount(0);

  // 停用一段默认做法，底线没有开关。
  await expect(settings.getByText("底线", { exact: true })).toHaveCount(2);
  const discuss = settings.getByRole("switch", { name: "使用「商量」" });
  await discuss.press("Space");
  await expect(discuss).not.toBeChecked();
  const scope = settings.getByRole("switch", { name: "让它看 docs" });
  await expect(scope).not.toBeChecked();
  await scope.press("Space");
  await expect(scope).toBeChecked();
  const mine = settings.getByRole("textbox", { name: "你的准则" });
  await mine.fill("改接口前先问我\n测试都跑全量");
  await settings.getByRole("button", { name: "保存" }).click();
  await expect(settings.getByRole("button", { name: "保存" })).toHaveCount(0);
});

test("卡片按格式显示 Agent 写的内容，预览里不露出标记", async ({ page }) => {
  await page.goto(url("thread=m-review"));
  const card = page.getByRole("region", { name: "等你验收" });
  await expect(card.getByRole("listitem")).toHaveText([
    "安装、升级和卸载都覆盖了",
    "卸载后的残留目录没有覆盖，不影响这次的标准",
  ]);
  await expect(card).not.toContainText("**");
  await shoot(page, "card-markdown");
  await page.goto(url("pending"));
  await expect(page.getByText("全部通过").first()).toBeVisible();
  await expect(page.locator("main")).not.toContainText("**");
  await shoot(page, "brief-markdown");
});

test("每次询问旁边的问号说明 Supervisor 哪里不一样，自动放行时不显示", async ({
  page,
}) => {
  await page.goto(url(""));
  const help = page.getByRole("button", { name: "每次询问说明" });
  await help.hover();
  await expect(page.getByRole("tooltip")).toContainText("不会逐次问你");
  await shoot(page, "approval-note");
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: /审批默认模式/ }).click();
  await page.getByRole("menuitemradio", { name: /自动放行/ }).click();
  await expect(help).toHaveCount(0);
});
