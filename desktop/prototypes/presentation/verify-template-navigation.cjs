const assert = require("node:assert/strict");

async function verifyTemplateNavigation(editor) {
  const show = editor.locator("#slideshowFrame");
  const action = name => show.getByRole("button", {
    name: new RegExp(`^${name} · `),
  });
  const at = number => editor.locator("#showSlideNumber").filter({hasText: `${number} / 4`}).waitFor();
  assert.equal(await editor.locator("#canvas [data-show-action]").count(), 0);
  await editor.locator("#startSlideshow").click();
  await at(1);
  await action("Master Last").click();
  await at(4);
  await show.getByText("Sheet Cover", {exact: true}).click();
  await at(4);
  await action("Layout Overlap").click();
  await at(1);
  await action("Layout First").evaluate(node => {
    const box = node.getBoundingClientRect();
    node.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true,
      pointerType: "mouse",
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    }));
  });
  await at(2);
  assert.equal(await show.locator("[data-show-action], [data-show-hover-action]").count(), 0);
  await editor.locator("#nextShowSlide").click();
  await at(3);
  const buttons = show.locator("[data-show-action]");
  assert.equal(await buttons.count(), 1);
  await action("Only Layout").press("Enter");
  await at(4);
  await show.press("Escape");
}

module.exports = { verifyTemplateNavigation };
