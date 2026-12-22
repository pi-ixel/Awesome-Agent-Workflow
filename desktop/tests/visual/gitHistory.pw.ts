import {openGitPage} from "./gitOpenPage.ts";
import { expect, test, type Page } from "@playwright/test";

async function openHistory(
  page: Page,
  width: number,
  long = false,
  images = false,
) {
  await page.setViewportSize({
    width: Math.max(width + 80, 1100),
    height: 840,
  });
  await page.goto(
    "/tests/visual/uiScaleFixture.html?git-navigation&workspace&history-design" +
      (long ? "&long" : "") +
      (images ? "&history-images" : ""),
  );
  const panel = page.getByLabel("工作区示例");
  await panel.evaluate((el, w) => {
    el.style.width = w + "px";
    el.style.maxWidth = "none";
    el.style.height = "760px";
  }, width);
  await panel.getByText("提交历史", { exact: true }).click();
  await expect(panel.locator("[data-commit]")).toHaveCount(9);
  return panel;
}

for (const warm of [true, false])
  for (const glass of [true, false]) {
    test(
      "Git 历史单行、分支连线、选中与详情 · " +
        (warm ? "暖白" : "暗夜") +
        (glass ? "玻璃" : "普通"),
      async ({ page }, testInfo) => {
        const panel = await openHistory(page, 942);
        await page.evaluate(
          ({ warm, glass }) => {
            document.documentElement.classList.toggle("theme-warm", warm);
            document.documentElement.classList.toggle("theme-glass", glass);
          },
          { warm, glass },
        );
        const list = panel.getByLabel("提交记录列表");
        const detail = panel.getByLabel("提交详情", { exact: true });
        await expect(
          detail.getByRole("heading", { name: "完善分支搜索测试" }),
        ).toBeVisible();
        await expect(panel.getByLabel("历史分支导航")).toBeHidden();
        await list.getByText("合并 feature/git 到 main").click();
        await expect(
          detail.getByRole("heading", { name: "合并 feature/git 到 main" }),
        ).toBeVisible();
        await expect(
          detail.getByText("父提交", { exact: false }),
        ).toContainText("6ba1712");
        await expect(detail.locator("li")).toHaveText([
          "MGitPanel.tsx+8−3",
          "MBranchDialog.tsx+10−4",
          "MBranchSearch.tsx+14−6",
        ]);
        const op = detail.getByRole("button", { name: "提交操作" });
        await expect(op).toBeVisible();
        await expect(panel.getByLabel("提交信息", { exact: true })).toHaveCount(
          0,
        );
        await expect(detail.getByText("+32", { exact: true })).toBeVisible();
        await expect(detail.getByText("−13", { exact: true })).toBeVisible();
        const files = await detail.getByLabel("提交变更文件").boundingBox();
        const heading = await detail
          .getByRole("heading", { name: "合并 feature/git 到 main" })
          .boundingBox();
        expect(files!.y + files!.height).toBeLessThanOrEqual(heading!.y);
        const head = await list.getByLabel("提交历史列头").boundingBox();
        const toolbar = await panel.getByLabel("筛选分支").boundingBox();
        const folder = await panel
          .getByLabel(/^目录 /)
          .first()
          .boundingBox();
        expect(Math.abs(toolbar!.y - folder!.y)).toBeLessThan(3);
        expect(head!.height).toBeCloseTo(32, 0);
        const l = await list.boundingBox(),
          d = await detail.boundingBox();
        expect(d!.x).toBeGreaterThanOrEqual(l!.x + l!.width - 1);
        expect(Math.abs(d!.width - 942 * 0.29)).toBeLessThan(3);
        expect(Math.abs(d!.y - l!.y)).toBeLessThan(1);
        await expect(list.locator("[aria-current=true]")).toHaveCount(1);
        await page.mouse.move(0, 0);
        const rows = await list.locator("[data-commit]").evaluateAll((nodes) =>
          nodes.map((el) => {
            const rect = (s: string) =>
              el.querySelector(s)!.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            const graph = rect("svg");
            const dot = rect("circle");
            return {
              y: r.y,
              h: r.height,
              width: r.width,
              edges: [...el.querySelectorAll("path")]
                .filter((p) => p.parentElement?.hasAttribute("aria-label"))
                .map((p) => p.getAttribute("d")),
              center: [
                "[data-subject]",
                "[data-author]",
                "time",
                "code",
                "circle",
              ].map(
                (s) => rect(s).y + rect(s).height / 2 - (r.y + r.height / 2),
              ),
              columns: ["[data-author]", "time", "code"].map(
                (s) => rect(s).right,
              ),
              graph: [graph.top, graph.bottom],
              dotX: dot.x + dot.width / 2,
              dotWidth: dot.width,
              dotHeight: dot.height,
              ink: getComputedStyle(el.querySelector("circle")!).fill,
              bg: getComputedStyle(el).backgroundColor,
              ref: el.querySelector("[data-ref]")?.textContent,
              chip:
                el.querySelector("[data-ref]") &&
                getComputedStyle(el.querySelector("[data-ref]")!)
                  .backgroundColor,
            };
          }),
        );
        const top = rows[0]!,
          merge = rows[1]!,
          feature = rows[2]!;
        expect(top.ref).toBe("main");
        expect(feature.ref).toBe("feature/git");
        expect(rows[6]!.ref).toBe("v1.2");
        expect(top.chip).not.toBe(feature.chip);
        expect(merge.bg).not.toBe(top.bg);
        expect(merge.bg).toBe(
          await list.evaluate((el) => {
            const v = document.createElement("span");
            v.className = "bg-info-bg";
            el.append(v);
            const color = getComputedStyle(v).backgroundColor;
            v.remove();
            return color;
          }),
        );
        expect(merge.dotWidth).toBeGreaterThan(top.dotWidth);
        expect(feature.dotX - merge.dotX).toBeGreaterThan(18);
        expect(feature.ink).not.toBe(top.ink);
        expect(feature.ink).toBe(rows[4]!.ink);
        expect(merge.edges).toHaveLength(3);
        expect(rows[8]!.edges).toHaveLength(1);
        for (const [i, row] of rows.entries()) {
          expect(row.h).toBeGreaterThanOrEqual(36);
          expect(row.h).toBeLessThanOrEqual(40);
          expect(Math.abs(row.dotWidth - row.dotHeight)).toBeLessThan(0.5);
          expect(row.columns).toEqual(top.columns);
          expect(Math.max(...row.center.map(Math.abs))).toBeLessThan(1.6);
          if (i)
            expect(
              Math.abs(row.graph[0]! - rows[i - 1]!.graph[1]!),
            ).toBeLessThan(0.5);
        }
        await panel.screenshot({ path: testInfo.outputPath("history.png") });
        await testInfo.attach("提交历史", {
          body: await panel.screenshot({ animations: "disabled" }),
          contentType: "image/png",
        });
        await op.click();
        await expect(
          page.getByRole("menuitem", { name: "复制 Hash" }),
        ).toBeVisible();
      },
    );
  }

test("Git 历史长标题和远程引用不挤压列，窄屏详情可关闭，分支可筛选", async ({
  page,
}) => {
  const panel = await openHistory(page, 960, true);
  const first = panel.locator("[data-commit]").first();
  await expect(first.getByText("v4.2.0")).toBeVisible();
  await expect(first.locator("[data-author]")).toHaveAttribute(
    "data-hint",
    "ZCode Source Sync Bot",
  );
  expect(
    await first
      .locator("[data-subject]")
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBeTruthy();
  const list = panel.getByLabel("提交记录列表");
  const detail = panel.getByLabel("提交详情", { exact: true });
  await list.getByText("合并 feature/git 到 main").click();
  for (const width of [790, 520, 420, 340]) {
    await panel.evaluate((el, w) => {
      el.style.width = w + "px";
    }, width);
    if (width < 695) {
      await expect(detail).toHaveCSS("position", "absolute");
      await expect.poll(async () => {
        const d = await detail.boundingBox();
        const l = await list.boundingBox();
        return d && l ? Math.abs(d.x + d.width - l.x - l.width) : Infinity;
      }).toBeLessThan(1);
    }
    const d = await detail.boundingBox(),
      l = await list.boundingBox();
    if (width < 695) {
      expect(Math.abs(d!.y - l!.y)).toBeLessThan(1);
      expect(d!.x).toBeGreaterThanOrEqual(l!.x - 1);
    }
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(
      await list.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (width < 695) await expect(first.locator("code")).toBeHidden();
  }
  await panel.getByLabel("关闭提交详情").click();
  await expect(detail).toBeHidden();
  await expect(panel.getByLabel("筛选分支")).toHaveText("历史范围");
  await panel.getByLabel("筛选分支").click();
  const nav = page.getByRole("listbox", { name: "历史分支筛选" });
  const popup=page.getByRole("dialog",{name:"历史分支筛选"});
  await expect(nav.getByText("当前分支 · main")).toBeVisible();
  await expect(nav.getByText("本地分支")).toBeVisible();
  await expect(nav.getByText("远程分支")).toBeVisible();
  await expect(nav.getByText("展开分支导航")).toHaveCount(0);
  await expect(nav.getByRole("option",{name:"main",exact:true})).toHaveCount(0);
  await popup.screenshot({path:"out/git-agent-nav/history-scope.png"});
  await popup.getByRole("combobox").fill("origin/feature");
  await expect(nav.getByText("本地分支")).toHaveCount(0);
  await expect(nav.getByText("远程分支")).toBeVisible();
  await nav.getByText("origin/feature", { exact: true }).click();
  await expect(nav).toBeHidden();
  await expect(panel.getByLabel("筛选分支")).toContainText("origin/feature");
  await expect(panel.getByRole("button",{name:"选择分支 main",exact:true})).toBeVisible();
  await panel.getByLabel("筛选分支").click();
  await nav.getByText("当前分支 · main").click();
  await expect(panel.getByLabel("筛选分支")).toContainText("main");
  await panel.getByLabel("筛选分支").click();
  await nav.getByText("全部分支",{exact:true}).click();
  await expect(panel.getByLabel("筛选分支")).toHaveText("历史范围");
});

test("Git 历史仅保留列头筛选，切换拓扑及文件差异时列表位置稳定", async ({
  page,
}, testInfo) => {
  const panel = await openHistory(page, 992);
  await panel.evaluate((el) => {
    el.style.height = "640px";
    document.documentElement.classList.add("theme-warm");
  });
  const list = panel.getByLabel("提交记录列表");
  const header = list.getByLabel("提交历史列头");
  const detail = panel.getByLabel("提交详情", { exact: true });
  await list.getByText("合并 feature/git 到 main").click();
  const more = panel.getByRole("button", { name: "更多", exact: true });
  await expect(panel.getByText("高级筛选")).toHaveCount(0);
  await expect(header.getByRole("button")).toHaveCount(4);
  const y = async () => (await header.boundingBox())!.y;
  const top = await y();
  await header.getByLabel("筛选提交", { exact: true }).click();
  await page.getByLabel("按提交筛选").fill("合并");
  await page.keyboard.press("Escape");
  expect(await y()).toBe(top);
  await more.click();
  await page.getByText("隐藏拓扑图", { exact: true }).click();
  await expect(
    list.locator("[data-commit] svg[aria-label] circle"),
  ).toHaveCount(0);
  expect(await y()).toBe(top);
  await more.click();
  await page.getByText("显示拓扑图", { exact: true }).click();
  await expect(
    list.locator("[data-commit] svg[aria-label] circle").first(),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await panel.screenshot({ path: testInfo.outputPath("compact.png") });
  await detail
    .getByRole("button", { name: "GitPanel.tsx", exact: true })
    .click();
  const patch = panel.getByLabel("提交文件差异");
  await expect(
    patch.getByText("const selected = true;", { exact: false }),
  ).toBeVisible();
  await panel.evaluate((el) => {
    el.style.width = "380px";
  });
  await expect(detail).toBeHidden();
  await expect(patch).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(patch).toBeHidden();
  await expect(
    detail.getByRole("heading", { name: "合并 feature/git 到 main" }),
  ).toBeVisible();
  await detail.getByLabel("关闭提交详情").click();
  await expect(list.locator("[aria-current=true]")).toHaveCount(1);
  await panel.screenshot({ path: testInfo.outputPath("narrow.png") });
  await more.click();
  await expect(page.getByText("筛选文件路径…")).toBeVisible();
  await page.keyboard.press("Escape");
  await openGitPage(panel, "分支");
  await more.click();
  await expect(page.getByText("筛选文件路径…")).toHaveCount(0);
});

test("历史复用变更差异、隐藏补丁头并按新增修改删除显示图片", async ({
  page,
}, info) => {
  const panel = await openHistory(page, 1160, false, true);
  await panel.getByText("合并 feature/git 到 main").first().click();
  const patch = panel.getByLabel("提交文件差异");
  const open = async (name: string) =>
    panel.getByRole("button", { name, exact: true }).click();
  await open("GitPanel.tsx");
  await expect(patch.getByLabel("Git 左右差异")).toBeVisible();
  const back = patch.getByRole("button",{name:"返回提交列表"});
  await expect(back).toBeVisible();
  await expect(back).toHaveCSS("border-top-width","1px");
  await panel.screenshot({path:"out/git-agent-nav/history-return.png"});
  await back.click();
  await expect(patch).toHaveCount(0);
  await open("GitPanel.tsx");
  await expect(patch.getByLabel("Git 左右差异")).toBeVisible();
  await expect(patch).not.toContainText("diff --git");
  await expect(patch).not.toContainText("@@");
  await expect(patch.locator("[data-edit-range]").last()).toHaveText("tru");
  const added = patch.locator("[data-edit-range]").last().locator("..");
  await expect
    .poll(() => added.evaluate((el) => el.textContent))
    .toBe("            const selected = true;");
  await expect
    .poll(() =>
      added
        .locator("span")
        .first()
        .evaluate((el) => el.getBoundingClientRect().width),
    )
    .toBe(0);
  await patch.getByText("换行").click();
  await expect(patch.getByRole("button", { name: "换行" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  for (const [name, count] of [
    ["edit.webp", 1],
    ["photo.png", 2],
    ["old.gif", 1],
  ] as const) {
    await open(name);
    await expect(patch.locator("img")).toHaveCount(count);
    await expect
      .poll(() =>
        patch
          .locator("img")
          .evaluateAll((images) =>
            images.every((i) => (i as HTMLImageElement).naturalWidth > 0),
          ),
      )
      .toBe(true);
    await patch.getByText("200%").click();
    await expect(patch.getByRole("button", { name: "200%" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await patch.getByText("适应窗口").click();
    await panel.screenshot({ path: info.outputPath(name + ".png") });
  }
  await open("GitPanel.tsx");
  await panel.evaluate((el) => (el.style.width = "380px"));
  await expect(patch.getByLabel("Git 统一差异")).toBeVisible();
});

test("变更与历史刷新同尺寸，历史范围沿用分支菜单动效",async({page})=>{
  await page.emulateMedia({reducedMotion:"no-preference"});
  const panel=await openHistory(page,820);
  const refresh=panel.getByRole("button",{name:"刷新",exact:true});
  const size=()=>refresh.evaluate(el=>[el.getBoundingClientRect().width,el.getBoundingClientRect().height,el.querySelector("svg")!.getBoundingClientRect().width]);
  const historySize=await size();
  await openGitPage(panel,"变更");
  await expect(panel.getByLabel("文件与提交")).toBeVisible();
  expect(await size()).toEqual(historySize);
  await openGitPage(panel,"提交历史");
  for(const name of [/^选择分支 /,/^筛选分支$/]){
    await panel.getByRole("button",{name}).click();
    const menu=page.getByRole("dialog",{name:/^(切换分支|历史分支筛选)$/});
    await expect(menu).toHaveCSS("animation-duration","0.16s");
    await expect(menu).toHaveCSS("animation-name",/^context-menu-in-(top|bottom)$/);
    await expect(menu.getByRole("listbox")).toHaveCSS("transition-property","max-height");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
  await page.emulateMedia({reducedMotion:"reduce"});
  await panel.getByLabel("筛选分支").click();
  await expect(page.getByRole("dialog",{name:"历史分支筛选"})).toHaveCSS("animation-name","none");
});
