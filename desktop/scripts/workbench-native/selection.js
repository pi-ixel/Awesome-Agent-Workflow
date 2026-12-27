/* global document, NodeFilter, getComputedStyle */
// The Windows WebView2 journey checks the actual range, paint layer and gutter.
// Edge tests separately sample the composited pixels in light and dark themes.
export async function checkSelection({ all, click, file, input, mouse, press, sleep, stage, wait, mode }) {
  if (mode === "editor-off") await file("SysUserMapper.java");
  const expand = () => all('[data-testid="full-view-toggle"]')[0];
  if ((await wait(expand, "source view")).getAttribute("aria-pressed") !== "true")
    await click(expand, "expand selection source");
  const target = () => all('.cm-line[data-file-line="21"]')
    .find(line => line.textContent.includes("selectUserList(SysUser sysUser)"));
  await wait(() => expand()?.getAttribute("aria-pressed") === "true", "expanded editor");
  await click(target, "focus line 21", 30);
  await press("End", "End", 35, 2);
  await document.fonts.ready;
  await sleep(500);

  const line = await wait(target, "parameter line");
  const editor = line.closest(".cm-editor");
  const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const occurrences = [];
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    for (const match of node.textContent.matchAll(/SysUser/g)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      occurrences.push(range.getBoundingClientRect());
    }
  }
  if (occurrences.length !== 2) throw Error("expected both SysUser tokens");
  const { left, right, top, height } = occurrences[1];
  const y = Math.round(top + height / 2);
  // Use the nearest CSS pixel to the actual caret boundaries, including at 125%.
  const from = Math.round(left), to = Math.round(right);
  if (![from, to].every(x => line.contains(document.elementFromPoint(x, y))))
    throw Error("parameter offscreen");
  await mouse("mouseMoved", from, y);
  await mouse("mousePressed", from, y);
  for (let i = 1; i <= 10; i++) {
    await input("dispatchMouseEvent", {
      type: "mouseMoved", x: from + (to - from) * i / 10, y, button: "left", buttons: 1,
    });
    await sleep(20);
  }
  await mouse("mouseReleased", to, y);
  const current = () => document.getSelection()?.toString();
  await stage("parameter drag x=" + from + ".." + to + " y=" + y + " length=" + current()?.length);
  await wait(() => current() === "SysUser", "drag parameter");
  await wait(() => editor.querySelector(".cm-selectionMatch"), "other occurrence");
  await sleep(250);
  const layer = await wait(() => editor.querySelector(".cm-selectionBackground"), "selection");
  const r = layer.getBoundingClientRect();
  const margin = editor.querySelector(".cm-gutters").getBoundingClientRect().right;
  if (document.getSelection()?.toString() !== "SysUser" || Math.abs(r.left - left) > 2 ||
      Math.abs(r.right - right) > 2 || r.top > y || r.bottom < y || r.left < margin)
    throw Error("selection not aligned with parameter");

  const canvas = document.createElement("canvas").getContext("2d");
  const rgb = (...elements) => {
    for (const element of elements) {
      canvas.fillStyle = getComputedStyle(element).backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
    }
    return canvas.getImageData(0, 0, 1, 1).data;
  };
  const row = rgb(editor, line);
  const selected = rgb(editor, layer, line);
  const delta = Math.hypot(...[0, 1, 2].map(i => row[i] - selected[i]));
  if (delta <= 50) throw Error("selection hidden by line " + delta);
  await stage("selection visible " + mode + " delta=" + delta.toFixed(1));
}
