import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  draftBot,
  fits,
  inbox,
  openCard,
  openTab,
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
const newBot = (page: Page) => page.getByRole("region", { name: "新建 Bot" });

test("侧栏：Bot 在汇报箱下面，能收起，收着也看得出有事等你；一个都没建时没有这一组", async ({
  page,
}) => {
  await page.goto(url(""));
  const rows = group(page).getByRole("listitem");
  // 有事在等用户的，读屏也听得到。
  await expect(rows).toHaveText([
    "开发待改进有事等你",
    "测试实习",
    "文案有事等你",
  ]);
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
  await expect(fold).toHaveClass(/text-warn-ink/);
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
  await expect(newBot(page)).toBeVisible();

  await page.goto(url("nobots"));
  await expect(
    sidebar(page).getByRole("button", { name: /首页改版/ }),
  ).toBeVisible();
  await expect(group(page)).toHaveCount(0);
});

test("Bot：对话、工作、设置三页互相切换，页签不动；工作里看得到从哪来、现在怎样", async ({
  page,
}) => {
  await page.goto(url(""));
  await row(page, "开发").click();
  const tabs = head(page, "开发");
  const at = async () => (await tabs.boundingBox())!.x;
  const before = await at();
  await tabs.getByRole("button", { name: "工作" }).click();
  expect(await at()).toBe(before);
  const works = page.getByRole("region", { name: "开发的工作" });
  const active = works.getByRole("region", { name: "进行中" });
  await expect(active.getByRole("listitem")).toHaveText(/日报差 1 分的问题/);
  await expect(active).toContainText("你交代的");
  await expect(active).toContainText("待回答");
  // Supervisor 交来的写明是哪件事，点了过去。
  const done = works.getByRole("region", { name: "已完成" });
  await done.getByRole("button", { name: "会员日满减上线" }).click();
  await expect(
    page.getByRole("region", { name: "会员日满减上线" }),
  ).toBeVisible();

  await row(page, "开发").click();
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
  // 侧栏停在它那一行，能回到原来那件事。
  await expect(row(page, "测试")).toHaveAttribute("aria-current", "true");
  await progress(page).getByRole("button", { name: "会员日满减上线" }).click();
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

test("新建：先问负责什么，挑一类就起草好，每步能改；建好直接进它的对话", async ({
  page,
}) => {
  await page.goto(url("page=create"));
  const view = newBot(page);
  await expect(view.getByRole("button", { name: "下一步" })).toBeDisabled();
  await draftBot(page);
  const preview = view.getByRole("complementary", { name: "配置预览" });
  await expect(preview).toContainText("每周五 16:00 撰写本周周报");
  await view.getByRole("textbox", { name: "名称" }).fill("汇报");
  await page.keyboard.press("Enter");
  await expect(preview).toContainText("汇报");
  // 负责还是不负责，来回改。
  const scope = view.getByRole("region", { name: "工作范围" });
  await scope
    .getByRole("group", { name: "日报" })
    .getByRole("button", { name: "负责", exact: true })
    .click();
  await expect(preview).toContainText("负责 周报、阶段总结、日报");
  await scope.getByRole("combobox", { name: "添加一类工作" }).fill("季度总结");
  await page.keyboard.press("Enter");
  await expect(preview).toContainText("季度总结");
  // 和它没关系的去掉：不负责里也不写。
  await scope.getByText("季度总结").hover();
  await scope.getByRole("button", { name: "去掉 季度总结" }).click();
  await expect(preview).not.toContainText("季度总结");

  // 去别的页面再回来，填的还在。
  await sidebar(page)
    .getByRole("button", { name: /汇报箱/ })
    .click();
  await group(page).hover();
  await group(page).getByRole("button", { name: "新建 Bot" }).click();
  await expect(view.getByRole("textbox", { name: "名称" })).toHaveValue("汇报");

  await view.getByRole("button", { name: "下一步" }).click();
  await view.getByText("现状调研").click();
  await expect(view.getByRole("checkbox", { name: "现状调研" })).toBeChecked();
  await view.getByRole("button", { name: "下一步" }).click();
  await view.getByRole("button", { name: "数字写明口径和来源" }).click();
  await view.getByRole("button", { name: "下一步" }).click();
  // 收不回来的不摆成能点的样子，写成一句说明。
  await expect(view).toContainText("删除、对外发送和花钱难以挽回");
  // 它碰不到代码，改代码才有的几类不列。
  await expect(view.getByRole("button", { name: "提到客户" })).toBeVisible();
  await expect(view.getByRole("button", { name: "修改接口" })).toHaveCount(0);
  await view.getByRole("button", { name: "下一步" }).click();
  // 推荐的先开着，关掉就不建，再打开还在。
  const weekly = view.getByRole("switch", { name: "撰写本周周报" });
  await expect(weekly).toBeChecked();
  await weekly.press("Space");
  await expect(weekly).not.toBeChecked();
  await expect(preview).not.toContainText("撰写本周周报");
  await weekly.press("Space");
  await expect(preview).toContainText("撰写本周周报");
  await view.getByRole("button", { name: "添加定时任务" }).click();
  const dialog = page.getByRole("dialog", { name: "定时任务" });
  await dialog.getByLabel("名称").fill("看一眼进展");
  await dialog.getByLabel("要做什么").fill("列出这周还没动的项目");
  await shoot(page, "create-timer");
  await dialog.getByRole("button", { name: "保存" }).click();
  await expect(preview).toContainText("看一眼进展");
  await shoot(page, "create-done");
  await view.getByRole("button", { name: "创建" }).click();
  await expect(head(page, "汇报")).toBeVisible();
  await expect(group(page).getByRole("listitem")).toHaveCount(4);

  await head(page, "汇报").getByRole("button", { name: "设置" }).click();
  await openTab(page, "自动化");
  await expect(
    page.getByRole("region", { name: "定时任务" }).getByRole("listitem"),
  ).toHaveCount(2);
  await openTab(page, "权限");
  await expect(page.getByRole("group", { name: "引用数据" })).toBeVisible();
});

test("新建：右侧的配置预览能拖宽拖窄，下次还是那么宽；窗口窄时收起", async ({
  page,
}) => {
  await page.goto(url("page=create"));
  const view = newBot(page);
  await draftBot(page);
  const preview = view.getByRole("complementary", { name: "配置预览" });
  const width = async () => Math.round((await preview.boundingBox())!.width);
  const start = await width();
  const box = (await preview.boundingBox())!;
  await page.mouse.move(box.x, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x - 120, box.y + 200, { steps: 6 });
  await page.mouse.up();
  await expect.poll(width).toBeGreaterThan(start + 100);
  await shoot(page, "create-wide-preview");
  await page.setViewportSize({ width: 960, height: 800 });
  await expect(preview).toHaveCount(0);
});

test("新建：添加按钮在输入框外面，写了字点它就加上", async ({ page }) => {
  await page.goto(url("page=create"));
  const view = newBot(page);
  await draftBot(page);
  const scope = view.getByRole("region", { name: "工作范围" });
  const input = scope.getByRole("combobox", { name: "添加一类工作" });
  await input.fill("季度总结");
  const add = scope.getByRole("button", { name: "添加", exact: true }).first();
  const field = (await input.locator("xpath=..").boundingBox())!;
  expect((await add.boundingBox())!.x).toBeGreaterThanOrEqual(
    field.x + field.width,
  );
  await shoot(page, "create-add");
  await add.click();
  await expect(scope.getByRole("group", { name: "季度总结" })).toBeVisible();
});

test("新建：自己描述一类工作也行；正在看最近做什么时不用等它", async ({
  page,
}) => {
  await page.goto(url("page=create&reading"));
  const view = newBot(page);
  await expect(view.getByRole("status")).toContainText("最近 30 天");
  await shoot(page, "create-reading");
  await view
    .getByRole("textbox", { name: "描述一类工作" })
    .fill("发布前检查配置");
  await page.keyboard.press("Enter");
  await expect(view.getByRole("textbox", { name: "名称" })).toHaveValue("周报");
  await expect(view.getByRole("button", { name: "重新开始" })).toHaveCount(0);
});

test("新建：起草时看得到写到哪一步、过了多久；能取消，也能不等了自己填", async ({
  page,
}) => {
  await page.goto(url("page=create&drafting"));
  const view = newBot(page);
  const said = view.getByRole("textbox", { name: "描述一类工作" });
  await said.fill("发布前检查配置");
  await page.keyboard.press("Enter");
  const drafting = view.getByRole("region", { name: "正在起草" });
  await expect(drafting.getByRole("status")).toHaveText("正在生成能力");
  await expect(drafting).toContainText("负责 发布前检查、配置核对");
  await expect(drafting).toContainText("2 秒");
  await shoot(page, "create-drafting");
  await drafting.getByRole("button", { name: "取消" }).click();
  await expect(drafting).toHaveCount(0);
  await expect(said).toHaveValue("发布前检查配置");
  await said.press("Enter");
  await drafting.getByRole("button", { name: "自己填写" }).click();
  await expect(view.getByRole("textbox", { name: "职责" })).toHaveValue(
    "发布前检查配置",
  );

  // 没起草出来时说清楚，不当成起草好了。
  await page.goto(url("page=create&nodraft"));
  await said.fill("发布前检查配置");
  await said.press("Enter");
  await expect(view.getByText("这次没有生成成功")).toBeVisible();
  await expect(view.getByRole("button", { name: "重新生成" })).toBeVisible();
});

test("新建：直接创建先说清跳过了哪几步、会按什么来；都看过的不再问", async ({
  page,
}) => {
  await page.goto(url("page=create"));
  const view = newBot(page);
  await draftBot(page);
  await view.getByRole("button", { name: "直接创建" }).click();
  const dialog = page.getByRole("dialog", { name: "确认创建" });
  await expect(dialog).toContainText("还有 4 步没有查看");
  await expect(dialog).toContainText("每周五 16:00 撰写本周周报");
  await shoot(page, "create-skipped");
  // 没建，去看跳过的第一步。
  await dialog.getByRole("button", { name: "查看能力" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(view.getByText("完成这类工作需要哪些能力？")).toBeVisible();
  await view.getByRole("button", { name: "直接创建" }).click();
  await expect(dialog).toContainText("还有 3 步没有查看");
  await dialog.getByRole("button", { name: "按推荐创建" }).click();
  await expect(head(page, "周报")).toBeVisible();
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
  await expect(others.getByRole("switch")).toHaveCount(5);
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

test("设置·定位：换形象和主色马上看得到；范围能加能去；删除要确认", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-write"));
  await page.getByRole("button", { name: "换形象" }).click();
  const picker = page.getByRole("group", { name: "形象", exact: true });
  await picker.getByRole("button", { name: "打盹" }).click();
  await picker.getByRole("button", { name: "青色" }).click();
  await shoot(page, "face-picker");
  await expect(
    group(page)
      .getByRole("listitem")
      .filter({ hasText: "文案" })
      .locator('[data-bot-face="nap"]'),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);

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

test("还靠不住的看得出来：实习、待改进有标记，「工作」页写清差在哪；请用户补的点一下就能说", async ({
  page,
}) => {
  await page.goto(url("page=settings&bot=bot-dev"));
  await head(page, "开发").getByRole("button", { name: "工作" }).click();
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
