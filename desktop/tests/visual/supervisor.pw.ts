import { expect, test, type Page } from "@playwright/test";
import {
  fits,
  inbox,
  openCard,
  openTab,
  planCard,
  progress,
  settingsTabs,
  shoot,
  sidebar,
  url,
  titleBar,
} from "./supervisorPage.ts";

const say = async (page: Page, text: string) => {
  await page.getByRole("textbox", { name: "消息输入框" }).fill(text);
  await page.keyboard.press("Enter");
};

type Shot = readonly [
  name: string,
  query: string,
  act?: (page: Page) => Promise<void>,
];
const tab = (name: string) => (page: Page) => openTab(page, name);
const openProgress = (page: Page) =>
  page.getByRole("button", { name: /^进展/ }).click();
const groups: Readonly<Record<string, readonly Shot[]>> = {
  主要的几页: [
    ["home", ""],
    ["inbox", "page=inbox"],
    ["inbox-pending", "page=inbox&pending"],
    ["matter", "thread=m-long", openProgress],
    ["records", "page=records"],
  ],
  "Supervisor 的设置": [
    ["asks", "page=settings", tab("权限")],
    ["auto", "page=settings", tab("自动化")],
    ["team", "page=settings", tab("Bot")],
    ["general", "page=settings", tab("通用")],
  ],
  Bot: [
    ["bot-chat", "thread=bot-write"],
    ["bot-works", "page=works&bot=bot-dev"],
    ["bot-given", "thread=m-launch", openProgress],
    ["bot-position", "page=settings&bot=bot-write"],
    ["bot-ability", "page=settings&bot=bot-write", tab("能力")],
    ["bot-rules", "page=settings&bot=bot-write", tab("规则")],
  ],
  "新建 Bot": [
    ["create-opening", "thread=new-bot-x"],
    ["create-plan", "thread=new-bot-a1b2c3&plan"],
    [
      "create-editing",
      "thread=new-bot-a1b2c3&plan",
      (page) =>
        planCard(page)
          .getByRole("button", { name: /处拿不准$/ })
          .first()
          .click(),
    ],
  ],
};
for (const theme of ["warm", "dark"])
  for (const [width, size] of [
    [1440, 14],
    [900, 14],
    [1280, 20],
  ] as const)
    for (const [group, list] of Object.entries(groups))
      test(`${theme} ${width}px ${size}px：${group}都不横向溢出`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        for (const [name, query, act] of list) {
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
            sidebar(page).getByRole("button", { name: /首页改版/ }),
          ).toBeVisible({ timeout: 15_000 });
          await act?.(page);
          expect(await fits(page), name).toEqual({ page: 0, wide: [] });
          await shoot(page, `${name}-${theme}-${width}-${size}`);
        }
      });

test("侧栏：按项目分组，每件有进度圈、名字和谁在办；要处理的亮着，悬停看得到详情", async ({
  page,
}) => {
  await page.goto(url(""));
  const list = sidebar(page).getByRole("navigation", { name: "事项" });
  const shop = list.getByRole("region", { name: "商城" });
  const orders = list.getByRole("region", { name: "订单服务" });
  // 有事等用户的项目展开着；做完的先收着，点一下展开。
  await expect(shop.getByRole("listitem")).toHaveCount(4);
  await expect(orders.getByRole("listitem")).toHaveCount(4);
  // 圈上读得出是什么状态。
  await expect(
    shop.getByRole("img", { name: "待回答", exact: true }),
  ).toBeVisible();
  await expect(
    orders.getByRole("img", { name: "第 2 次返工中，已完成 7/9" }),
  ).toBeVisible();
  await expect(orders.getByRole("img", { name: "已搁置" })).toBeVisible();

  const row = shop.getByRole("button", { name: /加铂金会员折扣/ });
  // 上面那组刚展开，这一行还在往下移。
  await expect(async () => {
    await row.hover();
    await expect(
      page.getByText("铂金会员下单也能打折，比黄金更低"),
    ).toBeVisible({ timeout: 1000 });
  }).toPass();
  await shoot(page, "sidebar-card");
  await row.click();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(
    page.getByRole("region", { name: "加铂金会员折扣" }),
  ).toBeVisible();

  // 做完的收在最后。
  const ended = list.getByRole("region", { name: "已完成" });
  await expect(ended.getByRole("listitem")).toHaveCount(0);
  await ended.getByRole("button", { name: "已完成" }).click();
  await ended.getByRole("button", { name: /清理过期缓存/ }).click();
  await expect(
    page.getByRole("region", { name: "清理过期缓存" }),
  ).toBeVisible();
  // 自己收起来的，不会又展开。
  await shop.getByRole("button", { name: "商城", exact: true }).click();
  await expect(shop.getByRole("listitem")).toHaveCount(0);
  await sidebar(page)
    .getByRole("button", { name: "Supervisor", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "首页" })).toBeVisible();
  await expect(shop.getByRole("listitem")).toHaveCount(0);
});

test("主对话：消息流纯粹不被待办占屏，顶栏可一键跳去独立汇报箱", async ({
  page,
}) => {
  await page.goto(url("collapsed"));
  const log = page.getByRole("log", { name: "消息流" });
  // 主对话直接显示真实聊天记录，底部不再塞入待办汇报。
  await expect(log.getByText("满减做到哪了？")).toBeInViewport();
  await expect(page.getByRole("region", { name: "现在" })).toHaveCount(0);
  await expect(page.locator("[data-supervisor-dock-fox]")).toHaveCount(0);
  await expect(page.locator("[data-composer-pet]")).toHaveCount(0);
  await expect(page.locator(".composer-garland")).toHaveCount(0);
  // 换过一段的，以前的接在前面。
  await expect(page.getByRole("region", { name: "以前的对话" })).toContainText(
    "去年双十一的满减是怎么做的",
  );
  await shoot(page, "home");

  // 侧栏收起时，顶栏的入口直接跳去汇报箱；展开时侧栏已经有了，不再重复。
  await titleBar(page)
    .getByRole("button", { name: /^汇报箱/ })
    .click();
  await expect(inbox(page)).toBeVisible();
  await expect(
    inbox(page).getByText(/把工作流引擎的节点重试策略/),
  ).toBeVisible();
  await expect(inbox(page).getByText("加铂金会员折扣")).toBeVisible();
  await shoot(page, "inbox");
});

test("首页：它在做什么和项目会话里一样看得到；离开再回来，还是刚问的那句和它做到的地方", async ({
  page,
}) => {
  await page.goto(url(""));
  const log = page.getByRole("log", { name: "消息流" });
  const asked = log.getByText("满减现在怎么样了");
  await say(page, "满减现在怎么样了");
  await page.evaluate(() => {
    window.supervisorFixture.work("mcp__aaw-supervisor__matter_get");
    window.supervisorFixture.work("mcp__aaw-supervisor__session_read");
  });
  await expect(log.getByText(/^工作中/)).toBeInViewport();
  await expect(log.getByText("正在读会话内容")).toBeInViewport();
  await shoot(page, "home-working");

  await sidebar(page)
    .getByRole("button", { name: /加铂金会员折扣/ })
    .click();
  await expect(asked).toHaveCount(0);
  await sidebar(page)
    .getByRole("button", { name: "Supervisor", exact: true })
    .click();
  await expect(asked).toBeInViewport();
  await expect(log.getByText("正在读会话内容")).toBeInViewport();

  await page.evaluate(() =>
    window.supervisorFixture.reply("商城还差 2 个快照，今天能完。"),
  );
  await expect(asked).toBeInViewport();
  await expect(log.getByText("商城还差 2 个快照")).toBeInViewport();
  await expect(log.getByText(/^工作中/)).toHaveCount(0);
  await expect(log.getByText("2 次工具调用")).toBeInViewport();
  await shoot(page, "home-worked");
});

test("输入框：没发的话换去别的事项再回来还在，开始新的一段也在；模型就在这里选", async ({
  page,
}) => {
  await page.goto(url(""));
  const box = page.getByRole("textbox", { name: "消息输入框" });
  const goHome = () =>
    sidebar(page)
      .getByRole("button", { name: "Supervisor", exact: true })
      .click();
  await box.fill("写到一半的");
  await sidebar(page)
    .getByRole("button", { name: /加铂金会员折扣/ })
    .click();
  await expect(box).toHaveValue("");
  await box.fill("说这件事的");
  await goHome();
  await expect(box).toHaveValue("写到一半的");
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("menuitem", { name: /开始新的一段/ }).click();
  await expect(page.getByRole("region", { name: "以前的对话" })).toContainText(
    "满减做到哪了",
  );
  await expect(box).toHaveValue("写到一半的");

  const model = page.getByRole("button", { name: "模型选择" });
  await model.click();
  await page.getByRole("option", { name: "强一点的模型" }).click();
  await expect(model).toContainText("强一点的模型");
});

test("事项页输入框显示专属职业狐狸，不带项目聊天节日装饰，且姿态随状态变化", async ({
  page,
}) => {
  for (const [thread, pose] of [
    ["m-promo", "working"],
    ["m-ask", "waiting"],
    ["m-talk", "reviewing"],
    ["m-done", "settled"],
  ] as const) {
    await page.goto(url(`thread=${thread}`));
    const dock = page.locator(`[data-supervisor-dock-fox="${pose}"]`);
    await expect(dock).toBeVisible();
    await expect(page.locator("[data-composer-pet]")).toHaveCount(0);
    await expect(page.locator(".composer-garland")).toHaveCount(0);
    await expect(page.locator(".composer-pet-hat")).toHaveCount(0);
  }
});

test("汇报箱：待授权、待验收与待拍板集中处置；会话审批就地处理", async ({
  page,
}) => {
  await page.goto(url("page=inbox&pending"));
  const box = inbox(page);
  await shoot(page, "inbox-pending");
  // 只有第一件展开，其余一件一行，写着要他定什么。
  const cards = box.locator("article");
  await expect(cards.locator("h4")).toHaveCount(1);
  await expect(cards.nth(1)).toContainText("确认没问题我就收尾，行吗？");
  const allowed = cards.filter({
    hasText: /三个过期的迁移脚本|分支推送到公司仓库/,
  });
  await expect(allowed).toHaveCount(2);
  for (let left = 2; left > 0; left -= 1) {
    await allowed.first().getByRole("button").first().click();
    await allowed.first().getByRole("button", { name: "允许一次" }).click();
    await expect(allowed).toHaveCount(left - 1);
  }

  // 验收卡片展示改动清单、可展开的原始证据和留意点，并支持一键收尾。
  const reviewCard = await openCard(page, "补充技能管理的回归用例");
  await expect(reviewCard).toContainText("待验收");
  await expect(reviewCard).toContainText("tests/skills/install.test.ts");
  await expect(reviewCard).toContainText("需要你留意 / 确认");
  await reviewCard
    .getByText("安装、升级与卸载三条主链路新增用例全部通过")
    .click();
  await expect(reviewCard).toContainText("Tests  142 passed (142)");
  await reviewCard.getByRole("button", { name: "没问题，收尾" }).click();
  await expect(reviewCard).toHaveCount(0);

  // 待决策卡片把几种做法并排列着，点哪个就用哪个。
  const askCard = await openCard(page, "加铂金会员折扣");
  const options = askCard.getByRole("list", { name: "可选的做法" });
  await expect(options.getByRole("listitem")).toHaveCount(2);
  await expect(options.getByRole("button").first()).toContainText("推荐");
  await options.getByRole("button", { name: /85 折（梯度一致）/ }).click();
  await expect
    .poll(() => page.evaluate(() => window.supervisorFixture.sent.length))
    .toBeGreaterThan(0);

  await page.goto(url("thread=m-session"));
  await expect(
    page.getByText("运行 npm install --save-dev vitest"),
  ).toBeVisible();
  const decided = () =>
    page.evaluate(() => window.supervisorFixture.decided.length);
  const dialog = page.getByRole("dialog", { name: "权限审批" });
  // 关掉只是先不处理。
  await page.getByRole("button", { name: "审批", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await decided()).toBe(0);
  await page.getByRole("button", { name: "审批", exact: true }).click();
  await dialog.getByRole("button", { name: "允许" }).click();
  await expect.poll(decided).toBe(1);
});

test("汇报箱：处理完一件，自动展开下面那件；自己点开、收起的照他的", async ({
  page,
}) => {
  await page.goto(url("page=inbox&pending"));
  const cards = inbox(page).locator("article");
  const first = cards.first();
  await expect(first).toContainText("日报差 1 分的问题");
  // 点开别的，第一件不跟着收起来。
  await openCard(page, "加铂金会员折扣");
  await expect(cards.locator("h4")).toHaveCount(2);
  await inbox(page)
    .getByRole("button", { name: "收起 加铂金会员折扣" })
    .click();
  await expect(cards.locator("h4")).toHaveCount(1);
  await first.getByRole("button", { name: "先放着" }).click();
  await expect(cards.locator("h4")).toHaveText("十二月更新公告");
  // 刚自动展开的，按钮等一下才能点。
  await expect(first.locator("[inert]")).toHaveCount(1);
  await expect(first.locator("[inert]")).toHaveCount(0);
});

test("汇报箱：定时任务的汇报在右侧看详情、打开对话", async ({ page }) => {
  await page.goto(url("page=inbox"));
  const card = await openCard(page, "写日报");
  await card.getByRole("button", { name: "查看详情" }).click();
  const result = page
    .getByRole("complementary")
    .getByRole("region", { name: "写日报" });
  await expect(result.getByText("今日进展与已完成")).toBeVisible();
  await shoot(page, "run");
  await result.getByRole("button", { name: "打开对话" }).click();
  expect(
    await page.evaluate(() => window.supervisorFixture.opened.at(-1)),
  ).toMatch(/^run-/);
  await page.getByRole("button", { name: "关闭 任务结果" }).click();
  await expect(result).toHaveCount(0);
});

test("事项：正文只有对话；进展点开在右边，还差什么、凭什么、谁在做都有", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("thread=m-long"));
  const chip = page.getByRole("button", { name: "进展 7/9" });
  await expect(progress(page)).toHaveCount(0);
  await chip.click();
  const panel = progress(page);
  const left = panel.getByRole("region", { name: "未完成" });
  await expect(left.getByRole("listitem")).toHaveCount(2);
  await expect(left.getByText("差 1 分时没有报错")).toBeVisible();
  const done = panel.getByRole("region", { name: "已完成" });
  await expect(done.getByText(/免运费/)).toHaveCount(0);
  await done.getByRole("button", { name: "已完成 7" }).click();
  await done.getByRole("button", { name: /免运费/ }).click();
  await expect(done.getByText("20 passed")).toBeVisible();
  await expect(done.getByText(/npm test（订单服务）/)).toBeVisible();

  const works = panel.getByRole("region", { name: "执行会话" });
  await expect(works.getByRole("listitem")).toHaveCount(4);
  await expect(works.getByText("核对接口文档")).toBeVisible();
  await shoot(page, "progress");
  await works.getByRole("button", { name: /日报汇总优惠券/ }).click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "s-daily",
  );
  // 换一件事，右边跟着换，不用再点开。
  await sidebar(page)
    .getByRole("button", { name: /大促满减/ })
    .click();
  await expect(panel.getByRole("region", { name: "目标" })).toContainText(
    "满 300 减 50",
  );
  await page.getByRole("button", { name: "进展 1/4" }).click();
  await expect(panel).toHaveCount(0);
});

test("事项：活在做、对话停着时，说清在做什么、第几次返工、为什么；点开就是那个会话", async ({
  page,
}) => {
  await page.goto(url("thread=m-long"));
  const doing = page.getByRole("list", { name: "正在做" });
  const row = doing.getByRole("button", {
    name: /日报汇总优惠券，第 2 次返工/,
  });
  await expect(row).toContainText("财务会以为账是平的");
  await shoot(page, "doing");
  await page.setViewportSize({ width: 760, height: 800 });
  await expect(row).toBeVisible();
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "doing-narrow");
  await row.click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "s-daily",
  );
});

test("事项：目标和标准就地改，清空就是不要；自己定的能纠正，等着说的能处理", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("thread=m-promo"));
  await page.getByRole("button", { name: "进展 1/4" }).click();
  const panel = progress(page);
  const goal = panel.getByRole("region", { name: "目标" });
  await goal.getByRole("button", { name: "编辑目标" }).click();
  await goal.getByRole("textbox").fill("全场满 300 减 60");
  await page.keyboard.press("Enter");
  await expect(goal.getByText("全场满 300 减 60")).toBeVisible();
  // Esc 不改。
  await goal.getByRole("button", { name: "编辑目标" }).click();
  await goal.getByRole("textbox").fill("别的");
  await page.keyboard.press("Escape");
  await expect(goal.getByText("全场满 300 减 60")).toBeVisible();

  const left = panel.getByRole("region", { name: "未完成" });
  // 会话自己说做到了的不算。
  await expect(
    left.getByRole("img", { name: /只有会话自己说做到了/ }),
  ).toHaveCount(1);
  const last = left.getByRole("listitem").filter({ hasText: "恢复原价" });
  await last.getByRole("button", { name: "编辑" }).click();
  await left.getByRole("textbox").fill("");
  await page.keyboard.press("Enter");
  await expect(left.getByRole("listitem")).toHaveCount(2);

  const works = panel.getByRole("region", { name: "执行会话" });
  await expect(works.getByText("修改 checkout.tsx")).toBeVisible();
  await expect(works.getByText(/赠品不算进满减/)).toBeVisible();
  await works.getByRole("button", { name: "不发送" }).click();
  await expect(works.getByText(/赠品不算进满减/)).toHaveCount(0);

  await page.goto(url("thread=m-long"));
  await page.getByRole("button", { name: /^进展/ }).click();
  const own = progress(page).getByRole("region", { name: "自主决定" });
  await own.getByRole("button", { name: "修改" }).click();
  expect(await page.evaluate(() => window.supervisorFixture.filled)).toEqual([
    expect.stringContaining("改成"),
  ]);
  await expect(own).toHaveCount(0);
});

test("事项：在等他什么，对话里用一句话问清楚，不放回答的按钮", async ({
  page,
}) => {
  for (const [id, title, text] of [
    ["m-start", "把工作流引擎", "可以开始吗？"],
    ["m-ask", "加铂金会员折扣", "铂金档位还没定过折扣力度"],
    ["m-failed", "首页改版", "要再试一次吗？"],
  ] as const) {
    await page.goto(url(`thread=${id}`));
    const talk = page.getByRole("region", { name: new RegExp(`^${title}`) });
    await expect(talk.getByText(text)).toBeVisible();
    for (const name of ["开始", "可以", "好", "通过", "再试一次"])
      await expect(talk.getByRole("button", { name, exact: true })).toHaveCount(
        0,
      );
    await shoot(page, `ask-${id}`);
  }
  // 它最后那句已经在问了，不再摆一遍。
  await page.goto(url("thread=m-review"));
  await expect(page.getByText(/没问题我就收尾，行吗？/)).toHaveCount(1);
});

test("事项：标为完成、取消、重命名在菜单里；结束后能看结果、重新打开", async ({
  page,
}) => {
  await page.goto(url("thread=m-promo"));
  const menu = async (name: string) => {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("menuitem", { name }).click();
  };
  await menu("重命名");
  await page.getByRole("textbox", { name: "名称" }).fill("双十二满减");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "双十二满减" })).toBeVisible();
  await menu("打开看板待办");
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "task",
  );

  await page.goto(url("thread=m-done"));
  await page.getByRole("button", { name: /^进展/ }).click();
  await expect(
    progress(page).getByRole("region", { name: "结果" }),
  ).toContainText("删了 3.2 GB");
  await shoot(page, "ended");
  await menu("重新打开");
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "取消事项" })).toBeVisible();
});

test("对话：事项的开头是当时怎么谈的；连不上时留在记录上，写明原因", async ({
  page,
}) => {
  await page.goto(url("thread=m-talk"));
  const origin = page.getByRole("region", { name: "这件事的来由" });
  await expect(origin.getByText("可以，先记下来")).toBeVisible();
  await expect(origin.getByText(/记成了事项/)).toBeVisible();
  await expect(page.getByText(/想推进什么/)).toHaveCount(0);
  await page.goto(url("offline"));
  const home = page.getByRole("region", { name: "首页" });
  await expect(home.getByText("满减做到哪了")).toBeVisible();
  await expect(home.getByText(/没有找到 chrys/)).toBeVisible();
  await expect(home.getByRole("button", { name: "重试" })).toBeVisible();
  // 连不上也不收走输入框。
  await expect(home.getByRole("textbox", { name: "消息输入框" })).toBeVisible();
  await shoot(page, "offline");
  // 附给它看的说明不摆出来。
  await page.goto(url("thread=m-promo"));
  await expect(page.getByText("明白，赠品不算进去。")).toBeVisible();
  await expect(page.getByText("Supervisor 工作说明")).toHaveCount(0);
});

test("连接 Agent 时照样能打字、能发；连上后输入框不动，字和光标都在", async ({
  page,
}) => {
  const box = () => page.locator("[data-chat-input] textarea");
  const card = () => page.locator("[data-chat-input] .composer-card");
  await page.goto(url("connecting"));
  const home = page.getByRole("region", { name: "首页" });
  await expect(home.getByText("满减做到哪了")).toBeVisible();
  await expect(box()).toBeEditable();
  // 慢了才提一句。
  await expect(home.getByRole("status")).toHaveText(
    "正在连接 Agent，可以先发消息",
  );
  await box().fill("先发一句");
  await page.keyboard.press("Enter");
  await expect(home.getByRole("region", { name: "等着送到" })).toContainText(
    "先发一句",
  );
  await expect(box()).toHaveValue("");
  await box().pressSequentially("还没写完的话");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await shoot(page, "connecting");
  const before = (await card().boundingBox())!;
  await page.evaluate(() => window.supervisorFixture.connect());
  await expect(home.locator('[aria-busy="true"]')).toHaveCount(0);
  await expect(box()).toBeFocused();
  await expect(box()).toHaveValue("还没写完的话");
  expect(
    await box().evaluate((field: HTMLTextAreaElement) => field.selectionStart),
  ).toBe(4);
  const after = (await card().boundingBox())!;
  await shoot(page, "connected");
  for (const side of ["x", "y", "width", "height"] as const)
    expect(Math.abs(after[side] - before[side]), side).toBeLessThanOrEqual(1);
  await expect
    .poll(() => page.evaluate(() => window.supervisorFixture.sent.length))
    .toBe(1);
});

test("没有内容、存不下时都说明情况", async ({ page }) => {
  await page.goto(url("empty"));
  const home = page.getByRole("region", { name: "首页" });
  await expect(home).toContainText("想做什么，说一声就行");
  await home.getByRole("button", { name: "巡检进行中会话" }).click();
  expect(
    await page.evaluate(() => window.supervisorFixture.filled),
  ).toHaveLength(1);
  await shoot(page, "empty");
  await page.goto(url("empty&page=inbox"));
  await expect(inbox(page)).toContainText("都处理完了");
  // 什么都没有时，没有东西可筛。
  await expect(inbox(page).getByRole("combobox")).toHaveCount(0);
  await shoot(page, "inbox-empty");
  await page.goto(url("empty&page=records"));
  await expect(page.getByText("这段时间没有运行")).toBeVisible();
  await page.goto(url("unsaved&thread=m-promo"));
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("menuitem", { name: "标为完成" }).click();
  await expect(page.getByText(/磁盘已满/)).toBeVisible();
});

test("设置·权限：先问的几类是标签，点了改名，能加能去掉，收不回来的写明每次都问；推送按项目放开", async ({
  page,
}) => {
  await page.goto(url("page=settings"));
  await openTab(page, "权限");
  const asks = page.getByRole("region", { name: "需要你确认的事项" });
  const tag = (name: string) => asks.getByRole("group", { name, exact: true });
  await expect(asks.getByRole("group")).toHaveCount(4);
  await expect(asks).toContainText("删除、对外发送和花钱难以挽回");
  // 验收在处理步骤里选，不在这里再列一遍。
  await expect(tag("结果验收")).toHaveCount(0);

  const input = asks.getByRole("combobox", { name: "添加需要确认的事项" });
  await input.click();
  const options = page.getByRole("listbox", { name: "常用" });
  // 加过的不再列。
  await expect(options.getByRole("option", { name: "修改接口" })).toHaveCount(
    0,
  );
  await shoot(page, "settings-add");
  await options.getByRole("option", { name: "升级版本" }).click();
  await expect(tag("升级版本")).toBeVisible();
  await input.fill("发版");
  await page.keyboard.press("Enter");
  await expect(tag("发版")).toBeVisible();
  // 重复的、已经固定在里面的不再加。
  await input.fill("推送");
  await page.keyboard.press("Enter");
  await expect(asks.getByRole("group")).toHaveCount(6);

  await tag("发版").getByRole("button", { name: "编辑 发版" }).click();
  await asks.getByRole("textbox", { name: "编辑 发版" }).fill("发布版本");
  await page.keyboard.press("Enter");
  await expect(tag("发布版本")).toBeVisible();
  await tag("发布版本").getByRole("button", { name: "移除 发布版本" }).click();
  // 点别处就是不去掉。
  await page.getByRole("heading", { name: "需要你确认的事项" }).click();
  await expect(tag("发布版本")).toBeVisible();
  await tag("发布版本").getByRole("button", { name: "移除 发布版本" }).click();
  await page.getByRole("button", { name: "确认移除 发布版本" }).click();
  await expect(tag("发布版本")).toHaveCount(0);

  // 推送按项目放开，加上之后能收回。
  const push = page.getByRole("region", { name: "可直接推送的项目" });
  await push.getByRole("combobox").click();
  await page.getByRole("option", { name: "商城" }).click();
  await expect(push.getByRole("listitem")).toHaveCount(1);
  await push.getByRole("listitem").hover();
  await shoot(page, "settings-push");
  await push.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 商城" }).click();
  await expect(push.getByRole("listitem")).toHaveCount(0);

  const allowed = page.getByRole("region", { name: "已允许的操作" });
  const item = allowed.getByRole("listitem").filter({ hasText: "运行测试" });
  await item.hover();
  await item.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 运行测试" }).click();
  await expect(item).toHaveCount(0);
});

test("设置·规则：一条一行，能加、改、删", async ({ page }) => {
  await page.goto(url("page=settings"));
  await openTab(page, "规则");
  const rules = page.getByRole("region", { name: "Supervisor 的规则" });
  await expect(rules.getByRole("listitem")).toHaveCount(2);
  await rules.getByRole("combobox", { name: "添加一条规则" }).fill("别用缩写");
  await page.keyboard.press("Enter");
  await expect(rules.getByRole("listitem").first()).toContainText("别用缩写");
  await rules.getByText("提交信息用中文").click();
  await rules.getByRole("textbox", { name: "编辑规则" }).fill("提交信息用英文");
  await page.keyboard.press("Enter");
  await expect(rules.getByText("提交信息用英文")).toBeVisible();
  const item = rules.getByRole("listitem").filter({ hasText: "别用缩写" });
  await item.hover();
  await item.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 别用缩写" }).click();
  await expect(rules.getByRole("listitem")).toHaveCount(2);
});

test("设置·定时任务：新建、编辑、停用、删除都在这里", async ({ page }) => {
  await page.goto(url("page=settings"));
  await openTab(page, "自动化");
  const tasks = page.getByRole("region", { name: "定时任务" });
  const rows = tasks.getByRole("listitem");
  const daily = rows.filter({ hasText: "写日报" });
  await expect(rows).toHaveCount(3);
  await expect(daily).toContainText("18:00");
  const enabled = daily.getByRole("switch", { name: "启用 写日报" });
  await enabled.press("Space");
  await expect(enabled).not.toBeChecked();
  await daily.getByText("写日报").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await daily.hover();
  await shoot(page, "timer-hover");
  await daily.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 写日报" }).click();
  await expect(rows).toHaveCount(2);

  await tasks.getByRole("button", { name: "添加定时任务" }).click();
  const dialog = page.getByRole("dialog", { name: "新建任务" });
  await dialog.getByLabel("任务名称").fill("看依赖更新");
  await dialog.getByLabel("让 Agent 做什么").fill("列出有安全问题的依赖");
  await shoot(page, "schedules-new");
  await dialog.getByRole("button", { name: "创建" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tasks.getByText("看依赖更新")).toBeVisible();
});

test("设置：Agent 在定位里，其他工作在能力里能停用，自动推进和停止条件在自动化里，通知和不查看的项目在通用里", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto(url("page=settings"));
  await page.getByRole("combobox", { name: "Agent" }).click();
  await expect(page.getByRole("option")).toHaveText([
    "与应用相同",
    "Chrys",
    "Codex",
    "我的 Agent",
  ]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "模型" })).toHaveCount(0);
  await openTab(page, "能力");
  const report = page.getByRole("switch", { name: "撰写汇报" });
  await expect(report).not.toBeChecked();
  await report.press("Space");
  await expect(report).toBeChecked();

  await openTab(page, "自动化");
  // 关掉自动推进，次数上限就没有意义了。
  const limit = page.getByRole("spinbutton", {
    name: "每日自动推进次数上限",
    exact: true,
  });
  await expect(limit).toBeVisible();
  await page.getByRole("switch", { name: "会话停止后自动继续" }).press("Space");
  await expect(limit).toHaveCount(0);
  // 停止条件改了就留着。
  const quiet = page.getByRole("spinbutton", { name: "无响应时长（分钟）" });
  await quiet.fill("5");
  await page.keyboard.press("Enter");
  await openTab(page, "通用");
  await openTab(page, "自动化");
  await expect(quiet).toHaveValue("5");

  await openTab(page, "通用");
  for (const name of ["需要你决定时通知", "完成时通知"]) {
    const notice = page.getByRole("switch", { name });
    await expect(notice).toBeChecked();
    await notice.press("Space");
    await expect(notice).not.toBeChecked();
  }
  await page.getByRole("button", { name: "不查看的项目" }).click();
  const hidden = page.getByRole("region", { name: "不查看的项目" });
  await expect(hidden.getByRole("listitem")).toHaveCount(1);
  await hidden.getByRole("combobox").click();
  await page.getByRole("option", { name: "商城" }).click();
  await expect(hidden.getByRole("listitem")).toHaveCount(2);
  await shoot(page, "settings-general");

  await page.getByRole("button", { name: "查看运行记录" }).click();
  await expect(page.getByRole("heading", { name: "运行记录" })).toBeVisible();
  await page.getByRole("button", { name: "返回设置" }).click();
  // 回到刚才那一块。
  await expect(
    settingsTabs(page).getByRole("tab", { name: "通用" }),
  ).toHaveAttribute("aria-selected", "true");
});

test("运行记录：每次为什么开始、做了什么；导出默认不带会话原文", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("page=records"));
  const records = page.getByRole("region", { name: "运行记录", exact: true });
  await records.getByText("满减做到哪了").click();
  const steps = records.getByRole("list", { name: "看了什么、做了什么" });
  await expect(steps.getByRole("listitem")).toHaveCount(2);
  await expect(steps.getByText("没成功")).toBeVisible();
  await records.getByRole("button", { name: "导出" }).click();
  const dialog = page.getByRole("dialog", { name: "导出运行记录" });
  await expect(
    dialog.getByRole("checkbox", { name: "也包含它读到的会话内容" }),
  ).not.toBeChecked();
  await dialog.getByRole("button", { name: "导出" }).click();
  await expect(dialog).toHaveCount(0);
  const [saved] = await page.evaluate(() => window.supervisorFixture.saved);
  expect(saved).toContain("满减做到哪了");

  await titleBar(page).getByRole("tab", { name: "账本" }).click();
  await records.getByText("修改任务「修登录页报错」").click();
  await expect(records.getByText("2026-12-14")).toBeVisible();
  await expect(records.getByText("查找会话")).toHaveCount(0);
  // 交给他定的：不点开就看得到问了什么、他怎么说的。
  const asked = records.locator("details", { hasText: "一单最多用两张" });
  await expect(asked.locator("summary")).toHaveText(
    "请示优惠券能不能和满减叠加？建议不叠加，去年也没有开。你说：可以叠加，但是一单最多用两张",
  );
  await expect(records.getByText("还没回")).toHaveCount(1);
  await shoot(page, "records-ledger");
  await records.getByRole("button", { name: "全部", exact: true }).click();
  await expect(records.getByText("查找会话")).toBeVisible();
});

test("每次询问旁边的问号说明 Supervisor 哪里不一样，自动放行时不显示", async ({
  page,
}) => {
  await page.goto(url(""));
  const help = page.getByRole("button", { name: "每次询问说明" });
  await help.hover();
  await expect(page.getByRole("tooltip")).toContainText("不会逐次问你");
  await page.mouse.move(0, 0);
  await page.getByRole("button", { name: /审批默认模式/ }).click();
  await page.getByRole("menuitemradio", { name: /自动放行/ }).click();
  await expect(help).toHaveCount(0);
});

test("和会话页一样：右侧边栏、终端、宽度、提问导航、重连和「/」里的工作流都在", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url("thread=main"));
  const bar = titleBar(page);
  const aside = page.getByRole("complementary", { name: "项目右侧工具栏" });
  await expect(page.getByRole("button", { name: "断开并重连" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^内容宽度/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: /提问/ })).toBeAttached();
  // 只有一层标题栏。
  await expect(page.locator("header")).toHaveCount(1);

  // 默认看上次看的项目，能换；换了还是同一个面板。
  await bar.getByTestId("side-pane-toggle").click();
  const project = aside.getByRole("combobox", { name: "右侧边栏的项目" });
  await expect(project).toContainText("商城");
  await aside.getByText("从目录中选择一个文件").click();
  await expect(aside.getByText("package.json")).toBeVisible();
  await project.click();
  await page.getByRole("option", { name: "订单服务" }).click();
  await expect(aside.getByText("README.md")).toBeVisible();
  await shoot(page, "panel-files");

  // @ 列的是正看着的项目的文件，写进去的是完整路径。
  const input = page.locator("[data-chat-input] textarea");
  await input.fill("看看 @refund");
  await page.getByRole("option", { name: /refund\.py/ }).click();
  await expect(input).toHaveValue(/@D:\/dev\/订单服务\/src\/refund\.py/);
  await input.fill("/评审");
  await expect(page.getByRole("option", { name: /评审改动/ })).toBeVisible();
  await input.fill("");

  await bar.getByTestId("terminal-toggle").click();
  await expect(page.getByText("终端 D:/dev/订单服务")).toBeVisible();

  // 去汇报箱再回来，开着的还在；汇报箱有自己的一份。
  await sidebar(page)
    .getByRole("button", { name: /汇报箱/ })
    .click();
  await expect(aside.getByText("README.md")).toHaveCount(0);
  await sidebar(page)
    .getByRole("button", { name: "Supervisor", exact: true })
    .click();
  await expect(aside.getByText("README.md")).toBeVisible();
});

test("完整视图：右侧边栏占满时，对话收成输入框浮在下面，照样能说", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url("thread=m-promo"));
  await page.getByRole("button", { name: /^进展/ }).click();
  await page.getByRole("button", { name: "进入完整视图" }).click();
  const input = page.locator("[data-chat-input] textarea");
  await expect(input).toBeVisible();
  await expect(progress(page)).toBeVisible();
  await shoot(page, "full-view");
  await input.click();
  await expect(
    page.getByRole("log", { name: "消息流" }).getByText(/赠品不算进去/),
  ).toBeInViewport();
});
