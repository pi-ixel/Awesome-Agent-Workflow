// 仅修改壁纸时运行。原图与磨砂图共享坐标和随机种子，运行时不绘制星空。
import { writeFile } from "node:fs/promises";
import { chromium } from "@playwright/test";
const styles = new URL("../src/shared/styles/", import.meta.url);
const browser = await chromium.launch({
  channel: process.platform === "win32" ? "msedge" : undefined,
  args: ["--disable-gpu"],
});
try {
  const page = await browser.newPage();
  for (const theme of ["dark", "warm"]) {
    const images = await page.evaluate((theme) => {
      // 使用设计稿坐标，在固定尺寸的纹理上绘制，避免按窗口尺寸缓存。
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = 1024;
      canvas.height = 600;
      const g = canvas.getContext("2d");
      g.scale(canvas.width / 1220, canvas.height / 790);
      function glow(x, y, width, height, color) {
        g.save();
        g.translate(x, y);
        g.scale(width, height);
        const gradient = g.createRadialGradient(0, 0, 0, 0, 0, 1);
        gradient.addColorStop(0, color);
        gradient.addColorStop(1, color.slice(0, 7) + "00");
        g.fillStyle = gradient;
        g.fillRect(-1, -1, 2, 2);
        g.restore();
      }
      function ivory() {
        glow(0, 740, 650, 650, "#d8a74c85");
        glow(1220, 800, 500, 470, "#d0a35362");
        glow(190, 0, 520, 410, "#ebc7814d");
        glow(690, 220, 620, 550, "#fff8e909");
        g.filter = "blur(9px)";
        for (const [i, color] of [
          "#f0bd5940",
          "#f5e3b53a",
          "#dca13b44",
          "#f4d69444",
        ].entries()) {
          g.fillStyle = color;
          g.beginPath();
          g.moveTo(-50, 530 + i * 65);
          g.bezierCurveTo(
            330,
            420 + i * 110,
            660,
            940 - i * 28,
            1300,
            630 + i * 60,
          );
          g.lineTo(1300, 850);
          g.lineTo(-50, 850);
          g.fill();
        }
      }
      function galaxy() {
        let seed = 305;
        function random() {
          seed = (seed * 16807) % 2147483647;
          return seed / 2147483647;
        }
        glow(110, 20, 550, 590, "#25355ba0");
        glow(1220, 790, 480, 560, "#4a386d99");
        for (let i = 0; i < 100; i++) {
          const x = random() * 1320;
          glow(
            x,
            630 - x * 0.65 + random() * 180,
            60 + random() * 160,
            40 + random() * 100,
            i % 2 ? "#618ccc0b" : "#ae93e80a",
          );
        }
        // 正文、输入区和侧栏两端保留连续的暗底。
        for (let i = 0; i < 700; i++) {
          const x = random() * 1220,
            y = random() * 790;
          if (
            (x < 300 && (y < 108 || y > 680)) ||
            (x > 360 && y > 675) ||
            (x > 335 && x < 1170 && y > 72 && y < 685)
          )
            continue;
          const light = random(),
            alpha = 0.26 + random() * 0.64;
          if (light > 0.955) {
            glow(x, y, 7, 7, "#8cbfff58");
            if (light > 0.98) {
              glow(x, y, 5, 0.65, "#e2f5ffea");
              glow(x, y, 0.7, 5, "#e2f5ffea");
            }
          }
          g.fillStyle = "rgba(228,239,255," + alpha + ")";
          g.beginPath();
          g.arc(x, y, 0.36 + light ** 4 * 0.88, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.fillStyle = theme === "warm" ? "#eae3d4" : "#0c0f1c";
      g.fillRect(0, 0, 1220, 790);
      if (theme === "warm") ivory();
      else galaxy();
      const frosted = globalThis.document.createElement("canvas");
      frosted.width = canvas.width;
      frosted.height = canvas.height;
      const layer = frosted.getContext("2d");
      // 先铺满原图，避免模糊边缘透出底色。
      layer.drawImage(canvas, 0, 0);
      layer.filter = theme === "warm" ? "blur(8px)" : "blur(1px)";
      layer.drawImage(canvas, 0, 0);
      return [canvas, frosted].map((image) => image.toDataURL().split(",")[1]);
    }, theme);
    for (const [index, data] of images.entries()) {
      const file = "glass-" + theme + (index ? "-frosted" : "") + ".png";
      await writeFile(new URL(file, styles), Buffer.from(data, "base64"));
    }
  }
} finally {
  await browser.close();
}
