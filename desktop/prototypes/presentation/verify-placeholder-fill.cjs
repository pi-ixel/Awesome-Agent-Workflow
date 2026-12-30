const { expect } = require("@playwright/test");

async function verifyPlaceholderFill(editor, assertUnchanged, reopen) {
  const rgb = (hex) => hex.slice(1).match(/../g).map((channel) => parseInt(channel, 16));
  const paint = async (scope, color) => {
    const figure = editor.locator(`${scope} canvas[data-placeholder-fill]`);
    if (color === null) {
      await expect(figure).toHaveCount(0);
      return;
    }
    await expect(figure).toHaveCount(1);
    await expect.poll(() => figure.evaluate((canvas) => {
      const context = canvas.getContext("2d");
      return Array.from(context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data);
    })).toEqual([...rgb(color), 255]);
  };
  const apply = async (scope, mode, color) => {
    const choices = scope.getByRole("combobox", { name: "占位符填充方式", exact: true });
    await choices.selectOption(mode);
    if (color) await scope.getByLabel("占位符填充颜色", { exact: true }).fill(color.toLowerCase());
    await scope.getByRole("button", { name: "应用占位符填充", exact: true }).click();
    await expect(scope.getByRole("button", { name: "应用占位符填充", exact: true })).toBeDisabled();
  };
  const title = (text) => editor.locator("#canvas .shape").filter({ hasText: text });
  const page = (index) => editor.locator("#pages .thumb").nth(index);
  const prior = "#AF9BDE";
  const inherited = "#46AD73";
  const replacement = "#E14329";

  await paint("#canvas", prior);
  await editor.getByRole("button", { name: "母版与版式", exact: true }).click();
  const dialog = editor.getByRole("dialog", { name: "母版与版式", exact: true });
  const target = dialog.locator("#templateTarget");
  const layout = await target.inputValue();
  const master = await target.locator("option").first().getAttribute("value");
  const openFill = () => dialog.locator("#templatePaint > summary").click();
  await dialog.getByText("对象编辑", { exact: true }).click();
  await target.selectOption(master);
  await openFill();
  await apply(dialog, "solid", inherited);
  await paint("#canvas", prior);
  await target.selectOption(layout);
  await openFill();
  await apply(dialog, "inherit");
  await dialog.locator("#cancelTemplate").click();
  await paint("#canvas", inherited);

  await page(1).click();
  await title("Explicit no fill").click();
  await apply(editor.locator("#runEditor"), "none");
  await paint("#canvas", null);
  await page(2).click();
  await title("Explicit color").click();
  await apply(editor.locator("#runEditor"), "solid", replacement);
  await paint("#canvas", replacement);
  await apply(editor.locator("#runEditor"), "inherit");
  await paint("#canvas", inherited);
  await apply(editor.locator("#runEditor"), "solid", replacement);
  await paint("#canvas", replacement);

  await page(0).click();
  await editor.locator("#startSlideshow").click();
  const show = "#slideshowFrame";
  await paint(show, inherited);
  await editor.locator("#nextShowSlide").click();
  await paint(show, null);
  await editor.locator("#nextShowSlide").click();
  await paint(show, replacement);
  await editor.locator("#slideshowFrame").press("Escape");
  assertUnchanged();

  await editor.locator("#save").click();
  await expect(editor.locator("#info")).toHaveText("已保存");
  await reopen();
  for (const [index, color] of [inherited, null, replacement].entries()) {
    await page(index).click();
    await paint("#canvas", color);
  }
  return { inherited, suppressed: true, localColor: replacement, playback: true, reopened: true };
}

module.exports = { verifyPlaceholderFill };
