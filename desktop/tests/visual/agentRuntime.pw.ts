import { expect, test } from "@playwright/test";

for (const width of [1280, 780]) {
  test(`宽度 ${width} 下 CodeAgent 两行独立可见，SDK 不可用时保留 iCode`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/visual/fixture.html?agent-runtime");
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    await dialog.getByRole("tab", { name: "Agent", exact: true }).click();
    const current = dialog.getByLabel("agent-iCode", { exact: true });
    const acp = dialog.getByLabel("agent-CodeAgent · ACP", { exact: true });
    const sdk = dialog.getByLabel("agent-CodeAgent · SDK", { exact: true });
    await expect(current.getByText("当前使用")).toBeVisible();
    await expect(acp.getByRole("button", { name: "协议自检" })).toBeVisible();
    await expect(sdk.getByRole("button", { name: "检测 SDK" })).toBeVisible();
    await expect(sdk.getByRole("button", { name: "协议自检" })).toHaveCount(0);
    const confirm = page.getByRole("dialog", { name: "切换 Agent 确认" });
    await sdk.getByRole("button", { name: "检测 SDK" }).click();
    await expect(sdk.getByText(/当前宿主不支持 CodeAgent SDK/)).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(current.getByText("当前使用")).toBeVisible();

    for (const [row, mode] of [
      [acp, "ACP"],
      [sdk, "SDK"],
    ] as const) {
      await row.getByRole("button", { name: /CodeAgent.*内置/ }).click();
      await expect(confirm).toContainText("CodeAgent · " + mode);
      await confirm.getByRole("button", { name: "取消" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(current.getByText("当前使用")).toBeVisible();
      await row
        .getByRole("button", { name: `编辑 CodeAgent · ${mode}` })
        .click();
      await expect(row.getByLabel(`CodeAgent ${mode} 路径`)).toBeVisible();
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
    }
    await sdk.getByRole("button", { name: "切换到 SDK" }).click();
    await confirm.getByRole("button", { name: "确认切换" }).click();
    // 浏览器宿主未提供 Desktop 工作流，确认后才会在任务检查处报错。
    await expect(
      dialog
        .getByRole("alert")
        .filter({ hasText: "工作流服务需要在 Desktop 中使用" }),
    ).toBeVisible();
    await expect(current.getByText("当前使用")).toBeVisible();
  });
}
