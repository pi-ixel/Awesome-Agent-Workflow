import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  fits,
  inbox,
  openCard,
  openTab,
  planCard,
  progress,
  shoot,
  sidebar,
  url,
  titleBar,
} from "./supervisorPage.ts";

const group = (page: Page) =>
  sidebar(page).getByRole("region", { name: "Bot" });
/** 点它那一行；旁边的更多操作不算。 */
const row = (page: Page, name: string) =>
  group(page).getByRole("button", { name: new RegExp(`^${name}(?!的)`) });
const head = (page: Page, name: string) =>
  page.getByRole("group", { name, exact: true });

test("侧栏：Bot 在汇报箱下面，能收起；一个都没建时没有这一组", async ({
  page,
}) => {
  await page.goto(url(""));
  const rows = group(page).getByRole("listitem");
  // 有事在等用户的，读屏也听得到。
  await expect(rows).toHaveText(["开发待改进", "测试实习", "文案"]);
  const matters = sidebar(page).getByRole("navigation", { name: "事项" });
  await expect(matters.getByText("会员日满减上线")).toBeVisible();
  await expect(matters.getByText("上线前回归")).toHaveCount(0);
  const top = async (target: Locator) => (await target.boundingBox())!.y;
  const box = sidebar(page).getByRole("button", { name: /汇报箱/ });
  expect(await top(box)).toBeLessThan(await top(group(page)));
  expect(await top(group(page))).toBeLessThan(await top(matters));
  const fold = group(page).getByRole("button", { name: "Bot", exact: true });
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(rows.first()).toBeHidden();
  await shoot(page, "team-folded");
  await fold.click();
  await expect(rows.first()).toBeVisible();
  // 新建不常用，悬停到这一组才出来。
  await box.focus();
  await page.mouse.move(900, 500);
  const add = group(page).getByRole("button", { name: "新建 Bot" });
  await expect(add.locator("..")).toHaveCSS("opacity", "0");
  await group(page).hover();
  await add.click();
  await expect(opening(page)).toBeVisible();

  await page.goto(url("nobots"));
  await expect(
    sidebar(page).getByRole("button", { name: /首页改版/ }),
  ).toBeVisible();
  await expect(group(page)).toHaveCount(0);
});

test("侧栏：事项不管谁在办都列在一起，能按项目、按负责人换着看；从哪进去都停在它那一行", async ({
  page,
}) => {
  await page.goto(url(""));
  const list = sidebar(page).getByRole("navigation", { name: "事项" });
  const orders = list.getByRole("region", { name: "订单服务" });
  const dev = orders.getByRole("button", { name: /日报差 1 分的问题/ });
  // 「开发」在办的和别的事一起列在项目下，写明是谁；等你的亮在这件事上。
  await expect(dev).toBeVisible();
  await expect(dev.getByRole("img", { name: "开发在办" })).toBeVisible();
  await expect(dev.getByRole("img", { name: "待回答" })).toBeVisible();
  // 交给 Bot 的那几份算在原来那件里。
  await expect(list.getByText("三个项目加满减")).toHaveCount(0);
  await shoot(page, "matters-project");

  await list.getByRole("button", { name: "按负责人分组" }).click();
  const own = list.getByRole("region", { name: "开发", exact: true });
  await expect(own.getByRole("listitem")).toHaveText(["日报差 1 分的问题"]);
  await expect(orders).toHaveCount(0);
  // 组名前面是谁的头像；它的事项缩进着挂在下面。
  const title = own.getByRole("button", { name: "开发", exact: true });
  await expect(title.locator("img").first()).toBeVisible();
  const left = async (target: Locator) => (await target.boundingBox())!.x;
  expect(
    await left(own.getByRole("button", { name: /日报差 1 分的问题/ })),
  ).toBeGreaterThan((await left(title)) + 20);
  await shoot(page, "matters-owner");
  await own.getByRole("button", { name: /日报差 1 分的问题/ }).click();
  const matter = page.getByRole("region", { name: "日报差 1 分的问题" });
  await expect(matter).toBeVisible();
  await expect(
    own.getByRole("button", { name: /日报差 1 分的问题/ }),
  ).toHaveAttribute("aria-current", "true");
  await expect(row(page, "开发")).not.toHaveAttribute("aria-current", "true");
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "matter-owner");
  // 页头写着谁在办，点了和它说话。
  await titleBar(page).getByRole("button", { name: "负责人 开发" }).click();
  await expect(row(page, "开发")).toHaveAttribute("aria-current", "true");
  await list.getByRole("button", { name: "按项目分组" }).click();
  await expect(dev).toBeVisible();

  await page.goto(url("nobots"));
  await expect(list.getByRole("listitem").first()).toBeVisible();
  // 没有事在等用户的项目先收着。
  await expect(orders.getByRole("listitem")).toHaveCount(0);
  await expect(list.getByRole("button", { name: /分组$/ })).toHaveCount(0);
  await expect(list.getByRole("img", { name: /在办$/ })).toHaveCount(0);
});

test("Bot：对话、表现、设置三页互相切换，页签不动", async ({ page }) => {
  await page.goto(url(""));
  await row(page, "开发").click();
  const tabs = head(page, "开发");
  const at = async () => (await tabs.boundingBox())!.x;
  const before = await at();
  await tabs.getByRole("button", { name: "表现" }).click();
  expect(await at()).toBe(before);
  await expect(page.getByRole("region", { name: "开发的表现" })).toContainText(
    "待改进",
  );
  await tabs.getByRole("button", { name: "设置" }).click();
  expect(await at()).toBe(before);
  await expect(page.getByRole("textbox", { name: "名称" })).toHaveValue("开发");
});

test("Bot 的对话：没说过话时写明它接什么活，点一下填进输入框；那句话改了什么看得到、撤得回", async ({
  page,
}) => {
  await page.goto(url("thread=bot-qa"));
  await page.getByRole("button", { name: "问题复现" }).click();
  expect(await page.evaluate(() => window.supervisorFixture.filled)).toEqual([
    "问题复现：",
  ]);

  await page.goto(url("thread=bot-write"));
  const notes = page.getByRole("list", { name: "改了的设置" });
  await notes
    .getByRole("button", { name: "规则：标题不超过 15 个字", exact: true })
    .click();
  const rules = page.getByRole("region", { name: "文案的规则" });
  await expect(rules.getByRole("listitem")).toHaveCount(2);
  await expect(rules).toContainText("依据：“以后标题都控制在 15 个字以内”");
  await row(page, "文案").click();
  await notes.getByRole("button", { name: /^撤回/ }).click();
  await expect(notes).toContainText("已撤回");
  await shoot(page, "bot-undone");
  await head(page, "文案").getByRole("button", { name: "设置" }).click();
  await openTab(page, "规则");
  await expect(rules.getByRole("listitem")).toHaveCount(1);
});

test("交给 Bot 的几份：进展里各占一行，写明是谁；在做的把它开的会话列在下面，点开看它那边", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(url("thread=m-launch"));
  await page.getByRole("button", { name: /^进展/ }).click();
  const works = progress(page).getByRole("region", { name: "执行" });
  await expect(works.getByText("31 个用例通过")).toBeVisible();
  const testing = works
    .getByRole("listitem")
    .filter({ hasText: "上线前回归" })
    .first();
  await expect(testing).toContainText("测试");
  await testing.getByRole("button", { name: /退款和取消的边界/ }).click();
  expect(await page.evaluate(() => window.supervisorFixture.opened)).toContain(
    "s-qa-1",
  );
  // 还没轮到的点不开。
  await expect(works.getByRole("button", { name: /上线公告/ })).toBeDisabled();
  await testing.getByRole("button", { name: /上线前回归/ }).click();
  const own = page.getByRole("region", { name: "上线前回归" });
  await expect(own).toBeVisible();
  // 侧栏停在原来那件事上，页头也写着它，点了回去。
  await expect(
    sidebar(page).getByRole("button", { name: /会员日满减上线/ }),
  ).toHaveAttribute("aria-current", "true");
  await shoot(page, "matter-part");
  await titleBar(page).getByRole("button", { name: "会员日满减上线" }).click();
  await expect(
    page.getByRole("region", { name: "会员日满减上线" }),
  ).toBeVisible();
});

test("汇报箱：按谁、类型、项目、时间筛；处理过的翻得到当时怎么回的", async ({
  page,
}) => {
  await page.goto(url("page=inbox&pending"));
  const box = inbox(page);
  const cards = box.locator("article");
  await expect(cards.first()).toContainText("开发");
  const all = await cards.count();

  await box.getByRole("combobox", { name: "谁的" }).click();
  await page.getByRole("option", { name: "开发" }).click();
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(2);
  await box.getByRole("combobox", { name: "类型" }).click();
  await page.getByRole("option", { name: "待授权" }).click();
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("删除订单服务里三个过期的迁移脚本");
  await shoot(page, "inbox-filtered");
  await box.getByRole("button", { name: "清除筛选" }).click();
  await expect(cards).toHaveCount(all);

  // 处理过的收成一行，点了去看那件事。
  await titleBar(page)
    .getByRole("button", { name: "全部", exact: true })
    .click();
  await box.getByRole("combobox", { name: "谁的" }).click();
  await page.getByRole("option", { name: "测试" }).click();
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(0);
  await expect(box.getByText("清空测试库")).toBeVisible();
  await expect(box.getByText("允许一次")).toBeVisible();
  await box.getByRole("button", { name: "清除筛选" }).click();
  await box.getByText("按下单当天归账").scrollIntoViewIfNeeded();
  await shoot(page, "inbox-all");
  await box.getByText("按下单当天归账").click();
  await expect(
    page.getByRole("region", { name: "日报差 1 分的问题" }),
  ).toBeVisible();
});

test("交来的稿子：话里和清单里只显示文件名，点开在右边看全文；它改了跟着变", async ({
  page,
}) => {
  await page.goto(url("page=inbox&pending"));
  const card = await openCard(page, "十二月更新公告");
  await card.scrollIntoViewIfNeeded();
  const names = card.getByRole("button", { name: "十二月更新.md" });
  await expect(names).toHaveCount(2);
  await expect(card).not.toContainText("D:\\dev");
  await names.first().click();
  const paper = page.getByRole("complementary", { name: "项目右侧工具栏" });
  await expect(paper).toContainText("自动减 50 元");
  await shoot(page, "file");
  await page.evaluate(() =>
    (window as unknown as { reviseDraft: () => void }).reviseDraft(),
  );
  await expect(paper).toContainText("自动减 60 元");
  // 和会话页一样是个标签，不看了就关掉。
  await paper.getByRole("button", { name: "关闭 十二月更新.md" }).click();
  await expect(paper).not.toContainText("自动减 60 元");
});

const opening = (page: Page) => page.getByText("想让它帮你做什么？");
const planUrl = "thread=new-bot-a1b2c3&plan";
const count = (page: Page) =>
  planCard(page).getByRole("button", { name: /^\d+ 处拿不准$/ });
/** 展开稿子里的一块。 */
const openPart = (page: Page, name: string) =>
  planCard(page)
    .getByRole("region", { name })
    .getByRole("button")
    .first()
    .click();
const sent = (page: Page) =>
  page.evaluate(() => JSON.stringify(window.supervisorFixture.sent));

test("侧栏的标记紧跟名字：鼠标移上去不消失，和更多操作各占各的位置", async ({
  page,
}) => {
  await page.goto(url(""));
  const row = group(page).getByRole("listitem").filter({ hasText: "测试" });
  const mark = row.locator("[data-hint^=实习中]");
  const more = row.getByRole("button", { name: "测试的更多操作" });
  await mark.hover();
  await expect(more.locator("..")).toHaveCSS("opacity", "1");
  for (let at = mark; (await at.count()) > 0; at = at.locator("..")) {
    await expect(at).toHaveCSS("opacity", "1");
    if ((await at.evaluate((element) => element.tagName)) === "LI") break;
  }
  const [left, right] = [await mark.boundingBox(), await more.boundingBox()];
  expect(left!.x + left!.width).toBeLessThan(right!.x);
  await expect(page.getByText("实习中，需要你带一带。")).toBeVisible();
  await shoot(page, "mark-hover");
});

test("新建：打开是一段对话，列着最近反复做的，点一下填进输入框；自己填就建一个空的去设置", async ({
  page,
}) => {
  await page.goto(url(""));
  await group(page).hover();
  await group(page).getByRole("button", { name: "新建 Bot" }).click();
  await expect(opening(page)).toBeVisible();
  await shoot(page, "create-clicked");
  await page
    .getByRole("region", { name: "最近反复做的" })
    .getByRole("button", { name: /整理周报/ })
    .click();
  expect(await page.evaluate(() => window.supervisorFixture.filled)).toEqual([
    "建一个专门整理周报的 Bot：把各项目这周的进展汇总成一份周报",
  ]);
  // 没说过话，没有什么可以另建的。
  await expect(page.getByRole("button", { name: "另建一个" })).toHaveCount(0);
  await page.getByRole("button", { name: "自己填" }).click();
  await expect(page.getByRole("textbox", { name: "名称" })).toHaveValue(
    "新 Bot",
  );
  await expect(group(page).getByRole("listitem")).toHaveCount(4);

  // 最近没有反复做的，就不列。
  await page.goto(url("empty&thread=new-bot-x"));
  await expect(opening(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "最近反复做的" })).toHaveCount(
    0,
  );
});

test("新建：稿子跟在对话后面，一次展开一块；拿不准的一处处写过去，原样回车就是没意见", async ({
  page,
}) => {
  await page.goto(url(planUrl));
  const card = planCard(page);
  await expect(count(page)).toHaveText("8 处拿不准");
  await expect(card.getByRole("button", { expanded: true })).toHaveCount(1);
  await openPart(page, "怎么发");
  await expect(card.getByRole("button", { expanded: true })).toHaveText(
    /怎么发/,
  );

  // 打字就换掉原来的，回车去下一处，跨块自动展开。
  await count(page).click();
  const field = card.getByRole("textbox", { name: "改这一处" });
  await expect(field).toHaveValue("每周二、周四下午各一次");
  await expect(card.getByRole("note")).toHaveText("最近五次有四次在这两天");
  await shoot(page, "plan-editing");
  await page.keyboard.type("一周一次就够了，周三下午");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("停下来问你");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("改动超过 20 个文件");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("等你点头");
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("一小时");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(count(page)).toHaveText("4 处拿不准");
  await expect(card.getByText("你写了 1 处")).toBeVisible();
  await shoot(page, "plan-edited");

  // 去别处再回来，写的还在。
  await sidebar(page)
    .getByRole("button", { name: /汇报箱/ })
    .click();
  await group(page).hover();
  await group(page).getByRole("button", { name: "新建 Bot" }).click();
  await expect(card.getByText("你写了 1 处")).toBeVisible();

  // 交出去的写明改了什么；它改好之后看得出动了哪里。
  await card.getByRole("button", { name: "照我写的改" }).click();
  await expect
    .poll(() => sent(page))
    .toContain(
      "什么时候发：「每周二、周四下午各一次」改成「一周一次就够了，周三下午」",
    );
  await page.evaluate(() =>
    (window as unknown as { revisePlan: () => void }).revisePlan(),
  );
  await expect(card.getByText("改了 1 处")).toHaveCount(2);
  await expect(card.locator("mark")).toHaveText("每周三下午一次，");
  await page.evaluate(() =>
    window.supervisorFixture.reply("改好了，界线也跟着放宽到 40 个文件。"),
  );
  await expect(card.getByRole("button", { name: "创建" })).toBeEnabled();
  await shoot(page, "plan-revised");
});

test("新建：没画线的整句也能改，清空就是不要；空着的能填，填了又清掉还算空着", async ({
  page,
}) => {
  await page.goto(url(planUrl));
  const card = planCard(page);
  await shoot(page, "plan-first");
  // 整行都能点，行尾有铅笔。
  const line = card.getByRole("listitem").filter({ hasText: "没有改动就跳过" });
  await line.hover();
  await shoot(page, "plan-hover");
  await expect(line.getByRole("button", { name: "改这一句" })).toBeVisible();
  await line.click({ position: { x: 500, y: 18 } });
  const whole = card.getByRole("textbox", { name: "改这一句" });
  await expect(whole).toHaveValue("没有改动就跳过，跟你说一声。");
  await whole.fill("");
  await page.keyboard.press("Enter");
  await expect(card.getByText("没有改动就跳过")).toHaveCSS(
    "text-decoration-line",
    "line-through",
  );
  await openPart(page, "发完盯着");
  const blank = card.getByRole("button", { name: "哪里看线上数据" });
  await blank.click();
  await page.keyboard.type("监控平台");
  await page.keyboard.press("Escape");
  await expect(blank).toBeVisible();
  await blank.click();
  await page.keyboard.type("监控平台");
  await card.getByText("发版", { exact: true }).click();
  await expect(card.getByRole("button", { name: "监控平台" })).toBeVisible();
  await expect(count(page)).toHaveText("7 处拿不准");
  await card.getByRole("button", { name: "监控平台" }).click();
  await page.getByRole("textbox", { name: "改这一处" }).fill("");
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("8 处拿不准");
  // 下一处正开着，写完不用先离开，直接点。
  await page.keyboard.type("老周");
  await card.getByRole("button", { name: "照我写的改" }).click();
  await expect.poll(() => sent(page)).toContain("改成「老周」");
  await expect
    .poll(() => sent(page))
    .toContain("不要「没有改动就跳过，跟你说一声。」");
});

test("新建：能往一块里加几句；没写就不算加", async ({ page }) => {
  await page.goto(url(planUrl));
  const card = planCard(page);
  const add = card.getByRole("button", { name: "加一句" });
  const field = card.getByRole("textbox", { name: "改这一句" });
  // 和上面的句子一样整行能点、整行变色。
  const line = card.getByRole("listitem").filter({ hasText: "没有改动就跳过" });
  await add.hover();
  const [whole, other] = [await add.boundingBox(), await line.boundingBox()];
  expect([whole!.x, whole!.width]).toEqual([other!.x, other!.width]);
  await shoot(page, "plan-add-hover");
  await add.click();
  await expect(field).toHaveValue("");
  await page.keyboard.press("Enter");
  await expect(field).toHaveCount(0);
  await expect(card.getByRole("button", { name: "创建" })).toBeVisible();
  for (const text of ["发版当天先在群里说一声。", "撞上大促就往后挪。"]) {
    await add.click();
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
  }
  await expect(card.getByText("你写了 2 处")).toBeVisible();
  await shoot(page, "plan-added");
  // 加的也能再改、清空就不要了。
  await card.getByText("撞上大促就往后挪。").click();
  await field.fill("");
  await page.keyboard.press("Enter");
  await expect(card.getByText("你写了 1 处")).toBeVisible();
  await card.getByRole("button", { name: "照我写的改" }).click();
  await expect
    .poll(() => sent(page))
    .toContain("什么时候发：加一句「发版当天先在群里说一声。」");
});

test("新建：没有要改的就直接创建，建好进它的对话，稿子里的都设好了", async ({
  page,
}) => {
  await page.goto(url(planUrl));
  await planCard(page).getByRole("button", { name: "创建" }).click();
  await expect(head(page, "发版")).toBeVisible();
  await expect(planCard(page)).toHaveCount(0);
  await expect(group(page).getByRole("listitem")).toHaveCount(4);
  await shoot(page, "plan-made");
  await head(page, "发版").getByRole("button", { name: "设置" }).click();
  await openTab(page, "能力");
  await expect(
    page.getByRole("region", { name: "工作方法" }).getByText("发之前检查"),
  ).toBeVisible();
  await openTab(page, "规则");
  await expect(
    page.getByRole("region", { name: "发版的规则" }).getByRole("listitem"),
  ).toHaveCount(2);
  await openTab(page, "自动化");
  await expect(
    page.getByRole("region", { name: "定时任务" }).getByRole("listitem"),
  ).toHaveCount(1);
  // 谈完的不再接着谈，再点新建就是新的一段。
  await group(page).hover();
  await group(page).getByRole("button", { name: "新建 Bot" }).click();
  await expect(opening(page)).toBeVisible();
});

test("新建：在对话里说可以、由它建好的，从这里去找新的 Bot", async ({
  page,
}) => {
  await page.goto(url(planUrl));
  await expect(planCard(page)).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { makePlan: () => void }).makePlan(),
  );
  const go = page.getByRole("button", { name: "去和发版说" });
  await expect(planCard(page)).toHaveCount(0);
  await expect(go).toBeVisible();
  // 建好的留在当时的位置，展开看得到当时怎么定的；后面接着聊，它不跟着往下走。
  const record = page.getByRole("region", { name: "建好的「发版」" });
  await expect(record).toContainText("已创建");
  await page.evaluate(() =>
    window.supervisorFixture.reply("建好了，以后发版直接找它。"),
  );
  await shoot(page, "plan-made-by-chat");
  await record.getByRole("button", { expanded: false }).click();
  await expect(record).toContainText("没有改动就跳过，跟你说一声。");
  await expect(record).not.toContainText("{");
  await shoot(page, "plan-record-open");
  await go.click();
  await expect(head(page, "发版")).toBeVisible();
});

test("新建：关掉回到 Bot 列表，再打开接着谈；也能放下这个另建一个", async ({
  page,
}) => {
  await page.goto(url(planUrl));
  await titleBar(page).getByRole("button", { name: "关闭" }).click();
  const add = page
    .getByRole("main")
    .getByRole("button", { name: "新建 Bot" })
    .first();
  await add.click();
  await expect(planCard(page)).toBeVisible();
  await titleBar(page).getByRole("button", { name: "另建一个" }).click();
  await expect(opening(page)).toBeVisible();
  await expect(planCard(page)).toHaveCount(0);
});

test("删除 Bot：侧栏、页头、设置的列表里都能删，先说清会怎样", async ({
  page,
}) => {
  await page.goto(url(""));
  const rows = group(page).getByRole("listitem");
  const dialog = page.getByRole("alertdialog", { name: "删除 Bot" });
  const pick = () => page.getByRole("menuitem", { name: "删除" }).click();
  await rows.filter({ hasText: "开发" }).hover();
  await group(page).getByRole("button", { name: "开发的更多操作" }).click();
  await shoot(page, "bot-menu");
  await pick();
  await expect(dialog).toContainText("1 件未完成的工作交回 Supervisor");
  await shoot(page, "bot-remove");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(rows).toHaveCount(3);

  // 在它自己的页面里删，删完回到 Bot 列表。
  await row(page, "开发").click();
  await page
    .locator("header")
    .getByRole("button", { name: "开发的更多操作" })
    .click();
  await pick();
  await dialog.getByRole("button", { name: "删除" }).click();
  await expect(rows).toHaveCount(2);
  const team = page.getByRole("region", { name: "Bot", exact: true }).last();
  await team.getByText("上线前回归和问题复现").hover();
  await team.getByRole("button", { name: "测试的更多操作" }).click();
  await pick();
  await dialog.getByRole("button", { name: "删除" }).click();
  await expect(rows).toHaveCount(1);
});

test("汇报箱：核验依据是很长的命令时也不撑出卡片，点开才看", async ({
  page,
}) => {
  for (const width of [2000, 1100]) {
    await page.setViewportSize({ width, height: 1200 });
    await page.goto(url("page=inbox&pending"));
    await openCard(page, "补充技能管理的回归用例");
    const checks = inbox(page).getByText(/--input-type=module/);
    const card = inbox(page)
      .locator("article")
      .filter({ has: page.getByText(/--input-type=module/) });
    await expect(checks).toBeHidden();
    const right = async (target: Locator) => {
      const box = (await target.boundingBox())!;
      return box.x + box.width;
    };
    const items = card.locator("li");
    // 每一条都占满一行，不会挤成一字一行。
    for (const item of await items.all())
      expect((await item.boundingBox())!.height).toBeLessThan(90);
    await card.getByText("非法报错：安装包的来源填错时").click();
    await expect(checks).toBeVisible();
    expect(await right(checks)).toBeLessThan(await right(card));
    await shoot(page, `inbox-evidence-${width}`);
  }
});

test("设置·能力：工作方法点开看得到原文，改了还能恢复；别的 Bot 自己写的也能挑来用", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-write"));
  await openTab(page, "能力");
  const skills = page.getByRole("region", { name: "工作方法" });
  // 不悬停也看得出能点进去：每一行的末尾都有箭头。
  const rows = skills.getByRole("listitem");
  const opens = rows.getByRole("button").filter({ has: page.locator("svg") });
  await expect(
    opens.filter({ hasText: "内容撰写" }).locator("svg"),
  ).toBeVisible();
  await shoot(page, "ability");
  await rows.filter({ hasText: "内容撰写" }).hover();
  await shoot(page, "ability-hover");
  await skills.getByText("内容撰写", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "内容撰写" });
  const text = dialog.getByLabel("具体做法");
  const preset = await text.inputValue();
  await text.fill("先列提纲。");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(dialog).toHaveCount(0);
  await skills.getByText("内容撰写", { exact: true }).click();
  await expect(text).toHaveValue("先列提纲。");
  await shoot(page, "skill");
  await dialog.getByRole("button", { name: "恢复预置" }).click();
  await expect(text).toHaveValue(preset);
  await dialog.getByRole("button", { name: "保存" }).click();

  // 换一个 Bot，能挑到文案自己写的那份。
  await page.goto(url("page=settings&bot=bot-qa"));
  await openTab(page, "能力");
  await skills.getByRole("button", { name: "添加工作方法" }).click();
  await shoot(page, "skill-add");
  await page.getByText("活动稿的口吻").click();
  await expect(skills.getByText("活动稿的口吻")).toBeVisible();
});

test("设置·能力：Bot 只列可以开关的，停用后说明由 Agent 遵守；固定的底线收成一行", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-dev"));
  await openTab(page, "能力");
  const scope = page.getByRole("region", { name: "可以使用" });
  const files = scope.getByRole("switch", { name: "写入文件" });
  await expect(files).not.toBeChecked();
  await expect(scope).toContainText("应用不强制拦截");
  await expect(scope.getByRole("switch")).toHaveCount(5);
  for (const name of ["交付评估", "待完善项", "基本能力", "运行环境"])
    await expect(page.getByRole("region", { name })).toHaveCount(0);
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "ability-scope");
  await files.press("Space");
  await expect(files).toBeChecked();
  // 能写文件了，接着问存到哪里。
  await expect(
    page.getByRole("region", { name: "交付物存放位置" }),
  ).toBeVisible();

  await openTab(page, "规则");
  const fixed = page.getByRole("region", { name: "安全底线" });
  await expect(fixed.getByRole("listitem")).toHaveCount(0);
  await fixed.getByRole("button", { name: "安全底线" }).click();
  await expect(fixed.getByRole("listitem")).toHaveCount(5);
  await shoot(page, "fixed-rules");

  await openTab(page, "定位");
  const accepts = page.getByRole("switch", { name: /^接受 .* 分派$/ });
  await accepts.press("Space");
  await expect(page.getByRole("region", { name: "分派" })).toContainText(
    /仅处理|由 .* 分派/,
  );
  await shoot(page, "position");
});

test("Supervisor 没单独选过 Agent 时跟着应用，也能改成一直用某一个", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=main"));
  await openTab(page, "定位");
  const agent = page
    .getByRole("region", { name: "运行环境" })
    .getByRole("combobox", { name: "Agent" });
  await expect(agent).toContainText("与应用相同");
  await agent.click();
  await expect(page.getByRole("option").first()).toContainText("与应用相同");
  await shoot(page, "agent-followed");
  await page.getByRole("option").nth(1).click();
  await expect(agent).not.toContainText("与应用相同");
});

test("设置·能力：Supervisor 的六步点开能改，能选的就在那一行选", async ({
  page,
}) => {
  await page.goto(url("page=settings"));
  await openTab(page, "能力");
  const steps = page.getByRole("region", { name: "处理一件事的步骤" });
  const rows = steps.getByRole("listitem");
  await expect(rows).toHaveCount(6);
  await expect(steps.getByRole("switch")).toHaveCount(0);
  const choose = async (label: string, option: string) => {
    const box = steps.getByRole("combobox", { name: label });
    await box.click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await expect(box).toContainText(option);
    // 选的时候不会打开那一步。
    await expect(page.getByRole("dialog")).toHaveCount(0);
  };
  await choose("何时开始", "直接开始");
  await choose("审查范围", "全部工作");
  await choose("验收方式", "自动完成");
  await choose("验收方式", "由你确认");
  await shoot(page, "lead-steps");

  await steps.getByText("核对结果", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "核对结果" });
  const text = dialog.getByLabel("具体做法");
  // 名称和时机是固定的，不摆出来。
  await expect(dialog.getByRole("textbox")).toHaveCount(1);
  await text.fill("先看日志，再逐条核对。");
  await shoot(page, "lead-step");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(rows.nth(3)).toContainText("已修改");

  // 其他工作：随应用带的只能停用，不能删；自己写的能删。
  const others = page.getByRole("region", { name: "其他工作" });
  await expect(others.getByRole("switch")).toHaveCount(6);
  await others.getByRole("listitem").nth(2).hover();
  await expect(others.getByRole("button", { name: "删除" })).toHaveCount(0);
  await others.getByRole("button", { name: "添加工作" }).click();
  await page.getByRole("button", { name: "新建工作" }).click();
  const own = page.getByRole("dialog", { name: "新建工作" });
  await own.getByLabel("名称").fill("整理周会材料");
  await own.getByLabel("具体做法").fill("按项目列出进展和风险。");
  await own.getByRole("button", { name: "保存" }).click();
  const mine = others.getByRole("listitem").filter({ hasText: "整理周会材料" });
  await mine.hover();
  await mine.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 整理周会材料" }).click();
  await expect(mine).toHaveCount(0);
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
});

test("用了未启用的能力：对话里标明做了什么，长命令也不溢出", async ({
  page,
}) => {
  await page.goto(url("thread=main&breach"));
  const notes = page.getByText("使用了未启用的能力");
  await expect(notes).toBeVisible();
  await expect(page.getByText(/^写入了文件：/)).toBeVisible();
  await expect(page.getByText(/^运行了命令：/)).toBeVisible();
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "breach");
});

test("设置·定位：换形象和定制搭配马上看得到；范围能加能去；删除要确认", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-write"));
  await page.getByRole("button", { name: "换形象" }).click();
  const picker = page.getByRole("dialog", { name: "形象", exact: true });
  await picker.getByRole("button", { name: "代码审查" }).click();
  await picker.getByRole("button", { name: "自由拼接" }).click();
  await picker.getByRole("button", { name: "白大褂" }).click();
  await shoot(page, "face-picker");
  await picker.getByRole("button", { name: "应用" }).click();
  await expect(picker).toHaveCount(0);
  await expect(
    group(page)
      .getByRole("listitem")
      .filter({ hasText: "文案" })
      .locator('[data-bot-face="layered"][data-bot-outfit="labcoat"]'),
  ).toBeVisible();

  const range = page.getByRole("region", { name: "工作范围" });
  await range.getByRole("combobox").first().fill("活动稿");
  await page.keyboard.press("Enter");
  await expect(range.getByRole("group", { name: "活动稿" })).toBeVisible();

  const remove = page.getByRole("region", { name: "删除" });
  await remove.getByRole("button", { name: "删除" }).click();
  await page.getByRole("button", { name: "确认删除 文案" }).click();
  await expect(group(page).getByRole("listitem")).toHaveCount(2);
  await expect(group(page)).not.toContainText("文案");
});

test("Supervisor 自己给 Bot 补的：在说这事的对话里写着改了什么、为什么，能撤回", async ({
  page,
}) => {
  await page.goto(url("thread=main"));
  const notes = page.getByRole("list", { name: "改了的设置" });
  await expect(notes).toContainText("开发的工作方法：查谁在用");
  await expect(notes).toContainText("原因：两次漏改调用接口的页面");
  await expect(notes.getByRole("button", { name: /^撤回/ })).toBeVisible();
  await shoot(page, "bot-improved");
});

test("还靠不住的看得出来：实习、待改进有标记，「表现」页写清差在哪；请用户补的点一下就能说", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-dev"));
  await head(page, "开发").getByRole("button", { name: "表现" }).click();
  const team = sidebar(page).getByRole("listitem");
  await expect(team.filter({ hasText: "开发" }).first()).toContainText(
    "待改进",
  );
  await expect(team.filter({ hasText: "测试" }).first()).toContainText("实习");
  await expect(team.filter({ hasText: "文案" }).first()).not.toContainText(
    /实习|待改进/,
  );
  await expect(page.getByText("订单页显示成 0 元")).toBeVisible();
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "bot-gaps");
  await page.getByRole("button", { name: "补充信息" }).click();
  await expect
    .poll(() => page.evaluate(() => window.supervisorFixture.filled))
    .toEqual(["线上的日志放在哪："]);
  await expect(page.getByLabel("消息输入框")).toBeVisible();
});

test("实习：刚开始说清要他带；交来的请他看，没有要改的几次之后问放不放手；改进记录看得到", async ({
  page,
}) => {
  await page.goto(url(""));
  await row(page, "测试").click();
  const mark = row(page, "测试").getByText("实习");
  await expect(page.getByText("头几次请多看看")).toBeVisible();
  await shoot(page, "trial-intro");

  await page.goto(url("trial"));
  await row(page, "测试").click();
  const care = page.getByRole("group", { name: "实习" });
  await expect(care).toContainText("这份请仔细看看");
  await expect(
    page.getByText("“逐项写明结果”改成“先写没通过的，通过的合成一句”"),
  ).toBeVisible();
  expect(await fits(page)).toEqual({ page: 0, wide: [] });
  await shoot(page, "trial-look");
  await care.getByRole("button", { name: "有地方要改" }).click();
  await expect(care).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => window.supervisorFixture.filled))
    .toEqual(["要改的地方："]);

  await head(page, "测试").getByRole("button", { name: "表现" }).click();
  const changes = page.getByRole("region", { name: "改进记录" });
  await expect(changes).toContainText("你说：“先说没过的，过了的一句带过”");
  await shoot(page, "trial-works");
  await page.getByRole("button", { name: "结束实习" }).click();
  await expect(mark).toHaveCount(0);

  // 前两次都没有要改的：这次再说没问题，就问放不放手；不点头就还是实习。
  await page.goto(url("trial=2"));
  await row(page, "测试").click();
  await care.getByRole("button", { name: "没问题" }).click();
  await expect(care).toContainText("以后放手让它做吗");
  await shoot(page, "trial-let-go");
  await care.getByRole("button", { name: "再带一带" }).click();
  await expect(care).toBeHidden();
  await expect(mark).toHaveCount(1);
});

test("设置·Bot：列出每个负责什么、接不接分派；点开就是它的设置", async ({
  page,
}) => {
  await page.goto(url("page=settings"));
  await openTab(page, "Bot");
  const team = page.getByRole("region", { name: "Bot", exact: true }).last();
  const open = team.getByRole("switch", { name: "测试 接受分派" });
  await expect(open).toBeChecked();
  await open.press("Space");
  await expect(open).not.toBeChecked();
  await team.getByText("上线前回归和问题复现").click();
  await expect(page.getByRole("textbox", { name: "名称" })).toHaveValue("测试");
});
