import { expect, type Locator } from "@playwright/test";

/** 焦点应为覆盖整个控件的半透明底色，避免把已有投影或一条底边误判成焦点。 */
export async function expectSoftFocus(control: Locator) {
  await expect(control).toHaveCSS(
    "box-shadow",
    / 0px 0px 0px [1-9][\d.]*px inset/,
  );
  const fill = await control.evaluate((node) => {
    const shadow = getComputedStyle(node).boxShadow;
    const match = shadow.match(
      /([\w-]+\([^()]+\)) 0px 0px 0px ([\d.]+)px inset/,
    );
    if (!match?.[1]) throw new Error("未找到焦点底色：" + shadow);
    const { width, height } = node.getBoundingClientRect();
    if (Number(match[2]) < Math.min(width, height) / 2)
      throw new Error("焦点底色未覆盖控件：" + shadow);
    const context = document.createElement("canvas").getContext("2d")!;
    context.fillStyle = match[1];
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255] as [number, number, number, number];
  });
  expect(fill[3]).toBeGreaterThanOrEqual(0.09);
  expect(fill[3]).toBeLessThanOrEqual(0.2);
  return fill;
}
