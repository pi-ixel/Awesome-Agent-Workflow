// 从确认版蒙版生成方形图集。仅在修改设计稿时执行 node scripts/build-work-atlas.mjs。
import { chromium } from "@playwright/test";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { format } from "prettier";

const dir = new URL(
  "../src/plugins/project/conversation/ui/motion/",
  import.meta.url,
);
const browser = await chromium.launch({
  channel:
    process.env.PLAYWRIGHT_BROWSER_CHANNEL ||
    (process.platform === "win32" ? "msedge" : undefined),
});
try {
  const page = await browser.newPage();
  let css =
    "/* 由 scripts/build-work-atlas.mjs 生成。每个百分比对应原序列的一帧。 */\n";
  for (const file of (await readdir(dir))
    .filter((name) => /^[a-z]+\.webp$/.test(name))
    .sort()) {
    const name = file.slice(0, -5);
    const source = await readFile(new URL(file, dir));
    const { frames, images } = await page.evaluate(
      async (url) => {
        const image = new globalThis.Image();
        image.src = url;
        await image.decode();
        if (image.naturalWidth !== 6400 || image.naturalHeight !== 64)
          throw Error("应为 100 帧 64px 横向蒙版");
        const canvas = globalThis.document.createElement("canvas");
        canvas.width = canvas.height = 640;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        let previous = "";
        const frames = [];
        for (let frame = 0; frame < 100; frame++) {
          const x = (frame % 10) * 64,
            y = Math.floor(frame / 10) * 64;
          ctx.drawImage(image, frame * 64, 0, 64, 64, x, y, 64, 64);
          const alpha = ctx
            .getImageData(x, y, 64, 64)
            .data.filter((_, i) => i % 4 === 3)
            .join(",");
          if (alpha !== previous) frames.push(frame);
          previous = alpha;
        }
        const images = [];
        for (const size of [64, 32]) {
          const edge = size * 10;
          const sheet = globalThis.document.createElement("canvas");
          sheet.width = sheet.height = edge;
          const dest = sheet.getContext("2d", { willReadFrequently: true });
          // 整数倍缩小，逐格取样，不能让相邻帧的像素混入。
          for (let f = 0; f < 100; f++) {
            const x = f % 10,
              y = Math.floor(f / 10);
            dest.drawImage(
              canvas,
              x * 64,
              y * 64,
              64,
              64,
              x * size,
              y * size,
              size,
              size,
            );
          }
          const data = sheet.toDataURL("image/webp", 0.9);
          const checked = new globalThis.Image();
          checked.src = data;
          await checked.decode();
          const before = dest.getImageData(0, 0, edge, edge).data;
          dest.clearRect(0, 0, edge, edge);
          dest.drawImage(checked, 0, 0);
          const after = dest.getImageData(0, 0, edge, edge).data;
          if (
            !data.startsWith("data:image/webp;") ||
            before.some((v, i) => i % 4 === 3 && v !== after[i])
          )
            throw Error("编码后透明度变化");
          images.push({ size, base64: data.split(",")[1] });
        }
        return { frames, images };
      },
      "data:image/webp;base64," + source.toString("base64"),
    );
    for (const { size, base64 } of images)
      await writeFile(
        new URL(name + "-" + size + ".webp", dir),
        Buffer.from(base64, "base64"),
      );
    const key =
      { terminal: "execute", network: "fetch", tool: "other" }[name] ?? name;
    css +=
      '[data-motion-icon="' +
      key +
      '"]{--work-animation:work-' +
      key +
      ";}@keyframes work-" +
      key +
      "{";
    for (const frame of [...frames, 100]) {
      const i = frame % 100;
      css +=
        frame +
        "%{transform:translate3d(" +
        -10 * (i % 10) +
        "%," +
        -10 * Math.floor(i / 10) +
        "%,0)}";
    }
    css += "}\n";
    console.log(name, frames.length);
  }
  await writeFile(
    new URL("atlas.css", dir),
    await format(css, { parser: "css" }),
  );
} finally {
  await browser.close();
}
