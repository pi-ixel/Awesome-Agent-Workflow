import type { Locator } from "@playwright/test";
export async function openGitPage(panel: Locator, name: string) {
  const page = panel.page();
  const branch = name === "分支",
    trees = name === "工作树";
  if (name === "提交历史" || name === "变更") {
    await panel
      .getByLabel("Git 工作区", { exact: true })
      .getByRole("button", { name, exact: true })
      .click();
    return;
  }
  await panel
    .getByRole("button", {
      name: branch ? /^选择分支 / : trees ? /^目录 / : "更多",
      exact: true,
    })
    .click();
  await page
    .getByText(branch || trees ? "查看全部" + name : name, { exact: true })
    .last()
    .click();
}
