import { chromium, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";

// 仅操作隔离宿主的主窗口，使用真实编辑器并核对磁盘文件。
export async function verifySessionPanel({
  port,
  origin,
  workspace,
  restarted,
}) {
  const browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const page = browser
    .contexts()[0]
    .pages()
    .find((p) => new URL(p.url()).origin === new URL(origin).origin);
  if (!page) throw new Error("找不到隔离的工作台窗口");
  page.setDefaultTimeout(15000);
  await page.getByTestId("window-control-close").waitFor({ timeout: 45000 });
  await page.evaluate(() =>
    globalThis.__TAURI_INTERNALS__.invoke("set_close_to_tray", {
      enabled: false,
    }),
  );
  const project = page
    .getByRole("button", { name: path.basename(workspace), exact: true })
    .first();
  const session = async (id) => {
    if ((await project.getAttribute("aria-expanded")) === "false")
      await project.click();
    await page
      .locator('.workspace-sidebar [data-selection-key*="' + id + '"]')
      .first()
      .click();
  };
  const editor = page.getByLabel("预览区").locator(".cm-editor").first();
  const active = editor.locator(".cm-activeLine");
  if (!restarted) {
    await session("alpha");
    await project.hover();
    await page
      .getByRole("button", { name: "浏览项目文件", exact: true })
      .first()
      .click();
    await page.getByRole("treeitem", { name: "entry.txt" }).click();
    await editor.locator(".cm-line").nth(1).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" updated");
  } else {
    await expect(active).toContainText("two updated", { timeout: 20000 });
  }
  await session("beta");
  await expect(editor).not.toBeVisible();
  await expect
    .poll(() => readFile(path.join(workspace, "entry.txt"), "utf8"))
    .toContain("two updated");
  await session("alpha");
  await expect(active).toContainText("two updated");
  await page.getByTestId("window-control-close").click();
  await page.getByRole("button", { name: "退出", exact: true }).click();
}
