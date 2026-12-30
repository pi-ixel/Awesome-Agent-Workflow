// 只在修改色带源图时运行。常规开发、打包和运行时都不需要生成图片。
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const styles = new URL("../src/shared/styles/", import.meta.url);
const browser = await chromium.launch({
  channel: process.platform === "win32" ? "msedge" : undefined,
  args: ["--disable-gpu"],
});
try {
  const page = await browser.newPage();
  for (const theme of ["dark", "warm"]) {
    const base = `glass-${theme}`;
    const svg = await readFile(new URL(`${base}.svg`, styles), "base64");
    for (const frosted of [false, true]) {
      const src = `data:image/svg+xml;base64,${svg}${frosted ? "#frosted" : ""}`;
      const png = await page.evaluate(async (url) => {
        const image = new globalThis.Image();
        image.src = url;
        await image.decode();
        const canvas = globalThis.document.createElement("canvas");
        // 与源图 viewBox 一致，避免按窗口大小或设备缩放倍数生成纹理。
        canvas.width = 1024;
        canvas.height = 600;
        canvas
          .getContext("2d")
          .drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL().split(",")[1];
      }, src);
      const file = new URL(`${base}${frosted ? "-frosted" : ""}.png`, styles);
      await writeFile(file, Buffer.from(png, "base64"));
    }
  }
} finally {
  await browser.close();
}
