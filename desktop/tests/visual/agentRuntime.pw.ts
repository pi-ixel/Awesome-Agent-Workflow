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
    const inUse = current.getByRole("button", { name: "当前使用" });
    const detail = dialog.getByRole("region", { name: /详情$/ });
    const view = (row: typeof acp) =>
      row.getByRole("button", { name: /^CodeAgent/ }).click();
    await expect(inUse).toBeVisible();
    await view(acp);
    await expect(
      detail.getByRole("button", { name: "协议自检" }),
    ).toBeVisible();
    await view(sdk);
    await expect(detail.getByRole("button", { name: "协议自检" })).toHaveCount(
      0,
    );
    const confirm = page.getByRole("dialog", { name: "切换 Agent 确认" });
    await detail.getByRole("button", { name: "检测 SDK" }).click();
    await expect(
      detail.getByText(/当前宿主不支持 CodeAgent SDK/),
    ).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(inUse).toBeVisible();

    for (const [row, mode] of [
      [acp, "ACP"],
      [sdk, "SDK"],
    ] as const) {
      const name = `CodeAgent · ${mode}`;
      await row.getByRole("button", { name: `切换到 ${name}` }).click();
      await expect(confirm).toContainText(name);
      await confirm.getByRole("button", { name: "取消" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(inUse).toBeVisible();
      await view(row);
      await expect(detail.getByLabel(`CodeAgent ${mode} 路径`)).toBeVisible();
      for (const part of [row, detail])
        expect(
          await part.evaluate((el) => el.scrollWidth <= el.clientWidth),
        ).toBe(true);
    }
    await sdk.getByRole("button", { name: "切换到 CodeAgent · SDK" }).click();
    await confirm.getByRole("button", { name: "确认切换" }).click();
    // 浏览器宿主未提供 Desktop 工作流，确认后才会在任务检查处报错。
    await expect(
      dialog
        .getByRole("alert")
        .filter({ hasText: "工作流服务需要在 Desktop 中使用" }),
    ).toBeVisible();
    await expect(inUse).toBeVisible();
  });
}
