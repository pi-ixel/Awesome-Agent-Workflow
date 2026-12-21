import { test, expect, type Page } from "@playwright/test";
import { openGitPage } from "./gitOpenPage.ts";

async function capture(page: Page, key: string) {
  const dialog = page.getByRole("dialog").last();
  await expect(dialog.getByRole("heading")).toBeVisible();
  const close = dialog.getByRole("button", { name: "关闭", exact: true });
  await expect(close).toBeVisible();
  await dialog.evaluate(async (node) => {
    await Promise.all(
      node.getAnimations().map((a) => a.finished.catch(() => {})),
    );
  });
  expect(
    await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  const cancel = dialog
    .getByRole("button", { name: /^(取消|返回|上一步)$/ })
    .last();
  if (await cancel.count()) {
    const footer = cancel.locator("..");
    const last = footer.getByRole("button").last();
    const a = (await cancel.boundingBox())!,
      b = (await last.boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(1);
    expect(b.x).toBeGreaterThan(a.x);
  }
  await dialog.screenshot({
    path: "out/git-dialogs/" + key + ".png",
    animations: "disabled",
  });
  return dialog;
}

for (const [section, entry, action] of [
  ["变更", "新建分支", ""],
  ["变更", "回退", ""],
  ...[
    "分支详情",
    "切换",
    "重命名",
    "设置上游",
    "合并到当前分支",
    "将当前分支变基到此处",
    "删除",
  ].map((name) => ["分支", "分支操作 develop", name] as const),
  ["远程仓库", "新增远程", ""],
  ["远程仓库", "origin 更多操作", "编辑"],
  ["远程仓库", "origin 更多操作", "移除远程"],
  ["临时保存", "保存当前修改", ""],
  ...["恢复并保留", "恢复并移除", "删除记录"].map(
    (name) => ["临时保存", "远程仓库筛选与对齐 更多操作", name] as const,
  ),
  ["工作树", "codex/git-worktree-read 更多操作", "移除工作树"],
] as const) {
  test("Git 弹窗 · " + (action || entry), async ({ page }) => {
    await page.setViewportSize({ width: 1240, height: 780 });
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&workspace&branch-design",
    );
    await page.getByRole("button", { name: "暖白", exact: true }).click();
    const panel = page.getByLabel("工作区示例");
    await openGitPage(panel, section === "变更" ? entry : section);
    if (section !== "变更")
      await panel
        .getByRole("button", { name: entry, exact: true })
        .first()
        .click();
    if (action)
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    const dialog = await capture(page, action || entry);
    if (entry === "回退") {
      await dialog.getByLabel("目标提交").fill("HEAD~1");
      await dialog.getByLabel("回退方式").click();
      await page.getByRole("option", { name: /hard/ }).click();
      await expect(dialog.getByRole("checkbox")).toBeChecked();
      await dialog.getByRole("button", { name: "预览回退" }).click();
      await expect(
        dialog.getByRole("button", { name: "执行回退" }),
      ).toBeVisible();
      await expect(dialog.getByText("src/client.ts")).toBeVisible();
      await expect(dialog.getByText(/retry: 3/)).toHaveCount(0);
      await capture(page, "回退预览");
      await dialog.getByRole("button", { name: "执行回退" }).click();
      await dialog.getByText("src/config.ts").click();
      await expect(dialog).toContainText("retry: 3");
      await expect(dialog).toContainText("retry: 5");
      await expect(dialog).not.toContainText(/diff --git|@@ |reset-v1|100644/);
      await capture(page, "回退差异");
    } else if (
      ["合并到当前分支", "将当前分支变基到此处", "删除"].includes(action)
    ) {
      await dialog.getByRole("button", { name: /^(合并|变基|删除)$/ }).click();
    } else if (action === "编辑") {
      await dialog.getByText("高级选项").click();
      await capture(page, "编辑高级选项");
      await dialog.getByLabel("其他地址").fill("https://example.org/repo.git");
      await dialog.getByText("移除推送地址").click();
      const nested = await capture(page, "移除推送地址");
      await nested.getByRole("button", { name: "取消" }).click();
      await expect(dialog.getByLabel("其他地址")).toHaveValue(
        "https://example.org/repo.git",
      );
    }
    if (await dialog.getByRole("button", { name: "确认执行" }).count()) {
      await capture(page, (action || entry) + "确认");
      await dialog.getByRole("button", { name: "返回" }).click();
      await expect(
        dialog.getByRole("button", { name: "确认执行" }),
      ).toHaveCount(0);
    }
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

for (const item of [
  "新建分支…",
  "创建标签…",
  "创建工作树…",
  "检出提交（分离 HEAD）…",
  "变基到此提交…",
  "拣选到当前分支",
  "撤销此提交",
  "回退到此提交…",
  "筛选文件路径…",
]) {
  test("Git 历史弹窗 · " + item, async ({ page }) => {
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&workspace&history-design",
    );
    const panel = page.getByLabel("工作区示例");
    await openGitPage(panel, "提交历史");
    const row = panel.locator("[data-commit]").first();
    await expect(row).toBeVisible();
    if (item === "筛选文件路径…")
      await panel.getByRole("button", { name: "更多", exact: true }).click();
    else await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: item, exact: true }).click();
    const dlg = await capture(page, "历史-" + item);
    if (
      [
        "检出提交（分离 HEAD）…",
        "变基到此提交…",
        "拣选到当前分支",
        "撤销此提交",
      ].includes(item)
    ) {
      await dlg.getByRole("button", { name: "返回" }).click();
    } else await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect(panel.locator("[data-commit]").first()).toBeVisible();
  });
}

for (const scene of ["conflict", "resume", "discard", "force"]) {
  test("Git 安全确认 · " + scene, async ({ page }) => {
    await page.goto(
      "/tests/visual/uiScaleFixture.html?git-navigation&git-dialog=" + scene,
    );
    const click = (name: string) =>
      page.getByRole("button", { name, exact: true }).last().click();
    if (scene === "conflict") {
      await click("解决冲突");
      await capture(page, "解决冲突");
      for (const side of ["接受当前", "接受传入"]) {
        await click(side);
        await expect(page.getByText("替换整个文件？")).toBeVisible();
        await capture(page, side);
        await click("取消");
      }
      return;
    }
    if (scene === "resume") {
      await click("变基中");
      await capture(page, "恢复操作");
      for (const action of ["中止", "跳过"]) {
        await click(action);
        await capture(page, action);
        await click("返回");
      }
      return;
    }
    if (scene === "discard") {
      await capture(page, "撤销文件修改");
      await click("预览撤销");
    } else {
      await click("推送");
      await click("预览推送");
      await expect(page.getByText("待推送的提交")).toBeVisible();
      await capture(page, "推送预览");
      await page.getByText("更多选项").click();
      await page.getByText("带租约强推").click();
      await click("强制推送…");
    }
    await expect(page.getByText("确认执行")).toBeVisible();
    await capture(page, scene === "force" ? "强推确认" : "撤销文件确认");
    await click("返回");
    await expect(page.getByText("确认执行")).toHaveCount(0);
  });
}
