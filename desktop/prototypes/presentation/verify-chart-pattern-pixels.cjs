const assert = require("node:assert/strict");

async function sampleRenderedChartPattern(page, mark, pair) {
    const box = await mark.boundingBox();
    assert.ok(box, "图案柱条未显示");
    const size = Math.min(16, Math.floor((Math.min(box.width, box.height) - 4) / 4) * 4);
    assert.ok(size >= 8, `图案柱条太小，无法取样：${JSON.stringify(box)}`);
    const capture = await page.screenshot({clip: {
      x: Math.round(box.x + (box.width - size) / 2),
      y: Math.round(box.y + (box.height - size) / 2),
      width: size, height: size,
    }});
    return page.evaluate(async ({image, pair}) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))]));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      bitmap.close();
      const count = [0, 0];
      const shades = new Map();
      for (let i = 0; i < data.length; i += 4) {
        const pixel = data.slice(i, i + 3).join(",");
        shades.set(pixel, (shades.get(pixel) ?? 0) + 1);
        for (const [index, rgb] of pair.entries())
          if (rgb.every((color, offset) => color === data[i + offset])) count[index]++;
      }
      return {
        originalColorFractions: count.map(n => n / (data.length / 4)),
        mostCommonColors: [...shades].sort((a, b) => b[1] - a[1]).slice(0, 4),
      };
    }, {image: capture.toString("base64"), pair});
}

module.exports = { sampleRenderedChartPattern };
