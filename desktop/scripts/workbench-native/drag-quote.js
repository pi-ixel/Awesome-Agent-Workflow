/* global document */
export async function dragQuote({ entry, mouse, input, sleep, wait, chip }) {
  // A wrapped selection can span several glyph runs separated by empty space.
  const selected = document.getSelection().getRangeAt(0);
  const run = Array.from(selected.getClientRects()).find(r => r.width >= 27 && r.height < 30);
  if (!run) throw Error("No visible drag source");
  const x = run.left + run.width / 2, y = run.top + run.height / 2;
  const dst = entry().getBoundingClientRect();
  let started = false, delivered = false;
  const start = e => { started = e.isTrusted; };
  const drop = e => {
    delivered = started && e.isTrusted && e.target === entry() &&
      e.dataTransfer.types.includes("application/x-aaw-editor-quote");
  };
  const move = (x, y) => input("dispatchMouseEvent", {
    type: "mouseMoved", x, y, buttons: 1, button: "left",
  });
  document.addEventListener("dragstart", start, true);
  document.addEventListener("drop", drop, true);
  try {
    await mouse("mouseMoved", x, y);
    await sleep(650);
    if (document.getSelection().toString().trim() !== "import java.util.ArrayList;" || chip())
      throw Error("Unexpected selection before drag");
    await mouse("mousePressed", x, y);
    await sleep(180);
    for (const dx of [1, 3, 6, 9]) {
      await move(x + dx, y);
      await sleep(60);
    }
    for (let i = 1; i <= 18; i++) {
      await sleep(35);
      await move(x + (dst.left + 20 - x) * i / 18, y + (dst.top + 10 - y) * i / 18);
    }
    await move(dst.left + 22, dst.top + 11);
    await mouse("mouseReleased", dst.left + 22, dst.top + 11);
    await wait(() => started, "trusted dragstart");
    await wait(() => delivered, "trusted editor drop on composer");
    await wait(() => chip() && !entry().value, "visible reference without pasted text");
  } finally {
    document.removeEventListener("dragstart", start, true);
    document.removeEventListener("drop", drop, true);
  }
}
