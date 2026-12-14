import { expect, test } from "@playwright/test";

for (const width of [1280, 780]) {
  test(`CodeAgent 接入方式在宽度 ${width} 可见，宿主不可用时保留 ACP`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/tests/visual/fixture.html?agent-runtime");
    const dialog = page.getByRole("dialog", { name: "设置", exact: true });
    await dialog.getByRole("tab", { name: "Agent", exact: true }).click();
    await dialog
      .getByRole("button", { name: "编辑 CodeAgent", exact: true })
      .click();
    const group = dialog.getByRole("group", { name: "接入方式" });
    const mode = group.getByRole("button", { name: "ACP", exact: true });
    await expect(mode).toHaveAttribute("aria-pressed", "true");
    await group.getByRole("button", { name: "SDK", exact: true }).click();
    await expect(
      dialog.getByText(/当前宿主不支持 CodeAgent SDK/),
    ).toBeVisible();
    await expect(mode).toHaveAttribute("aria-pressed", "true");
    const field = dialog.getByRole("button", { name: "检测 SDK" });
    await expect(field).toBeVisible();
    expect(
      await field.evaluate((el) => {
        const row = el.closest("fieldset")!;
        return row.scrollWidth <= row.clientWidth;
      }),
    ).toBe(true);
  });
}
