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
      occurrences.push([...range.getClientRects()].filter(r => r.width && r.height));
    }
  }
  if (occurrences.length !== 2) throw Error("expected both SysUser tokens");
  // A soft-wrapped word has one rectangle per visual line. The union may span
  // the whole editor and its midpoint can land on entirely different text.
  const parts = occurrences[1];
  const first = parts[0], last = parts.at(-1);
  const middle = r => Math.round(r.top + r.height / 2);
  const x1 = Math.round(first.left), y1 = middle(first);
  const x2 = Math.round(last.right), y2 = middle(last);
  await stage("parameter boxes " + JSON.stringify(parts.map(r => [r.left, r.right, r.top, r.height].map(Math.round))));
  if (!line.contains(document.elementFromPoint(x1, y1)) || !line.contains(document.elementFromPoint(x2, y2)))
    throw Error("parameter offscreen");
  await mouse("mouseMoved", x1, y1);
  await mouse("mousePressed", x1, y1);
  for (let i = 1; i <= 10; i++) {
    await input("dispatchMouseEvent", {
      type: "mouseMoved", x: x1 + (x2 - x1) * i / 10, y: y1 + (y2 - y1) * i / 10, button: "left", buttons: 1,
    });
    await sleep(20);
  }
  await mouse("mouseReleased", x2, y2);
  const current = () => document.getSelection()?.toString();
  await stage("parameter drag length=" + current()?.length);
  await wait(() => current() === "SysUser", "drag parameter");
  await wait(() => editor.querySelector(".cm-selectionMatch"), "other occurrence");
  await sleep(250);
  const layer = await wait(() => editor.querySelector(".cm-selectionBackground"), "selection");
  const painted = [...editor.querySelectorAll(".cm-selectionBackground")].map(el => el.getBoundingClientRect());
  const margin = editor.querySelector(".cm-gutters").getBoundingClientRect().right;
  const aligned = parts.every(part => painted.some(r =>
    r.top <= middle(part) && r.bottom >= middle(part) &&
    r.left <= part.left + 2 && r.right >= part.right - 2 &&
    (part !== first || Math.abs(r.left - part.left) <= 2) &&
    (part !== last || Math.abs(r.right - part.right) <= 2)));
  if (current() !== "SysUser" || !aligned || painted.some(r => r.left < margin))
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
