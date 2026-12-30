const assert = require("node:assert/strict");

async function compareStackedText(scope, reference, tolerance) {
  const textBoxes = scope.locator(".shape-text").filter({ hasText: "ABCD甲乙丙丁" });
  await textBoxes.first().waitFor();
  await textBoxes.first().evaluate(node => node.ownerDocument.fonts.ready);
  const actual = await textBoxes.evaluateAll((nodes, size) => nodes.map(node => {
    const slide = node.closest(".sheet").getBoundingClientRect();
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const glyphs = [];
    for (let part; (part = text.nextNode());) {
      for (let index = 0; index < part.length; index++) {
        range.setStart(part, index);
        range.setEnd(part, index + 1);
        const bounds = range.getBoundingClientRect();
        glyphs.push({
          text: part.data[index],
          x: (bounds.left - slide.left) * size.width / slide.width,
          y: (bounds.top - slide.top) * size.height / slide.height,
        });
      }
    }
    return { upright: getComputedStyle(node).textOrientation, glyphs };
  }), { width: reference.width, height: reference.height });
  assert.equal(actual.length, reference.cases.length);
  const starts = glyphs => glyphs.flatMap(({ y }, index) =>
    !index || y < glyphs[index - 1].y - 1 ? [index] : []);
  return reference.cases.map(({ name, glyphs }, index) => {
    const view = actual[index];
    assert.equal(view.upright, "upright", name);
    assert.deepEqual(view.glyphs.map(glyph => glyph.text), glyphs.map(glyph => glyph.text), name);
    const columns = starts(glyphs);
    assert.deepEqual(starts(view.glyphs), columns, name);
    const next = columns[1];
    const expectedPitch = glyphs[next].x - glyphs[0].x;
    const pitch = view.glyphs[next].x - view.glyphs[0].x;
    const pitchError = Math.abs(pitch - expectedPitch);
    assert.ok(pitchError < tolerance, `${name} column pitch offset: ${pitchError}pt`);
    const yError = Math.max(...glyphs.map(({ y }, at) => Math.abs(y - view.glyphs[at].y)));
    assert.ok(yError < tolerance, `${name} vertical offset: ${yError}pt`);
    return { name, columns: columns.length, maxVerticalErrorPt: Number(yError.toFixed(2)),
      columnPitchErrorPt: Number(pitchError.toFixed(2)) };
  });
}

async function stackedOutlineInk(scope) {
  const canvases = scope.locator("canvas.text-outline[width]");
  await canvases.last().waitFor();
  return canvases.evaluateAll(nodes => nodes.map(node => {
    const {width, height} = node;
    const pixels = node.getContext("2d").getImageData(0, 0, width, height).data;
    let left = width, right = 0, top = height, bottom = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (pixels[(y * width + x) * 4 + 3] < 100) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    return {width: right - left, height: bottom - top};
  }));
}

module.exports = { compareStackedText, stackedOutlineInk };
