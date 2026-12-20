import { expect, test, type Page } from "@playwright/test";

async function openHistory(page: Page, width: number, long = false) {
  await page.setViewportSize({
    width: Math.max(width + 80, 1100),
    height: 840,
  });
  await page.goto(
    "/tests/visual/uiScaleFixture.html?git-navigation&workspace&history-design" +
      (long ? "&long" : ""),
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
        const icon = await op.locator("svg").boundingBox(),
          label = await op.getByText("提交操作").boundingBox();
        expect(
          Math.abs(icon!.y + icon!.height / 2 - label!.y - label!.height / 2),
        ).toBeLessThan(2);
        const l = await list.boundingBox(),
          d = await detail.boundingBox();
        expect(d!.x).toBeGreaterThanOrEqual(l!.x + l!.width - 1);
        expect(Math.abs(d!.width - 260)).toBeLessThan(3);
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
          expect(row.h).toBeGreaterThanOrEqual(44);
          expect(row.h).toBeLessThanOrEqual(50);
          expect(Math.abs(row.dotWidth - row.dotHeight)).toBeLessThan(0.5);
          expect(row.columns).toEqual(top.columns);
          expect(Math.max(...row.center.map(Math.abs))).toBeLessThan(1.6);
          if (i)
            expect(
              Math.abs(row.graph[0]! - rows[i - 1]!.graph[1]!),
            ).toBeLessThan(0.5);
        }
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
    if (width < 760) await expect(detail).toHaveClass(/border-t/);
    const d = await detail.boundingBox(),
      l = await list.boundingBox();
    if (width < 760) expect(d!.y).toBeGreaterThanOrEqual(l!.y + l!.height - 1);
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(
      await list.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await expect(first.locator("code")).toBeVisible();
  }
  await panel.getByLabel("关闭提交详情").click();
  await expect(detail).toBeHidden();
  await panel.getByLabel("筛选分支").click();
  const nav = panel.getByLabel("历史分支导航");
  await nav.getByText("origin/feature", { exact: true }).click();
  await expect(nav).toBeHidden();
  await expect(panel.getByLabel("筛选分支")).toContainText("origin/feature");
});
