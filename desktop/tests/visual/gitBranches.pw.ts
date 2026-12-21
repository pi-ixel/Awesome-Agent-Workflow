import { expect, test } from "@playwright/test";
for (const warm of [true, false])
  for (const glass of [false, true]) {
    test(
      "Git 分支三列、双列筛选与窄屏 " +
        (warm ? "暖白" : "暗夜") +
        (glass ? "玻璃" : "普通"),
      async ({ page }, info) => {
        await page.setViewportSize({ width: 1250, height: 950 });
        await page.goto(
          "/tests/visual/uiScaleFixture.html?git-navigation&workspace&branch-design",
        );
        const panel = page.getByLabel("工作区示例");
        await panel.getByRole("button", { name: "分支", exact: true }).click();
        await panel.evaluate(
          (el, { warm, glass }) => {
            const root = document.documentElement;
            root.classList.toggle("theme-warm", warm);
            root.classList.toggle("theme-glass", glass);
            root.style.setProperty("--ui-font-size", glass ? "18px" : "14px");
            el.style.width = "714px";
            el.style.height = "665px";
          },
          { warm, glass },
        );
        const rows = panel.getByRole("region", { name: "分支列表" });
        const row = (name: string) =>
          rows
            .getByRole("button", { name: "分支操作 " + name, exact: true })
            .locator("../..");
        await expect(row("main").getByText("当前")).toBeVisible();
        await expect(row("origin/main").getByText("历史")).toBeVisible();
        await expect(
          row("codex/desktop-ui-scale-local").getByText("打开"),
        ).toBeVisible();
        await expect(
          row("fix/session-resume").getByLabel("领先 1 个提交，落后 2 个提交"),
        ).toBeVisible();
        await expect(
          rows.getByText(/工作树占用|已同步|未发布|已关联/),
        ).toHaveCount(0);
        await expect(
          panel.getByRole("button", { name: "新建分支", exact: true }),
        ).toBeVisible();
        await panel.screenshot({ path: info.outputPath("branches.png") });
        for (const width of [714, 480, 365]) {
          await panel.evaluate((el, w) => (el.style.width = w + "px"), width);
          await expect
            .poll(() => rows.evaluate((el) => el.scrollWidth - el.clientWidth))
            .toBeLessThanOrEqual(1);
          const rect = await row("main").boundingBox();
          const peer = await row("main")
            .getByText("origin/main", { exact: true })
            .boundingBox();
          const title = await row("main")
            .getByText("main", { exact: true })
            .boundingBox();
          expect(Math.abs(peer!.y - title!.y)).toBeLessThan(
            width === 365 ? rect!.height : 6,
          );
          if (width === 365) {
            expect(peer!.y).toBeGreaterThan(title!.y);
            await panel.screenshot({ path: info.outputPath("narrow.png") });
          }
        }
        await panel.getByRole("button", { name: "只看收藏" }).click();
        await expect(rows.getByLabel(/^分支操作 /)).toHaveCount(1);
        await panel.getByRole("button", { name: "只看收藏" }).click();
        for (const [name, value] of [
          ["分支", "fix"],
          ["关联分支", "origin"],
        ] as const) {
          await rows
            .getByRole("button", { name: "筛选" + name, exact: true })
            .click();
          const input = page.getByLabel("按" + name + "筛选");
          await input.fill(value);
          await input.press("Enter");
        }
        await expect(rows.getByLabel(/^分支操作 /)).toHaveCount(1);
        await expect(row("fix/session-resume")).toBeVisible();
        await panel
          .getByRole("button", { name: "远程仓库", exact: true })
          .click();
        await panel.getByRole("button", { name: "分支", exact: true }).click();
        await expect(
          panel.getByLabel("分支列表").getByLabel(/^分支操作 /),
        ).toHaveCount(1);
      },
    );
  }
