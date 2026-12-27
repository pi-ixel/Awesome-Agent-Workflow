/* global document */
export async function checkAssistance({ all, click, file, input, lines, press, shot, stage, wait }) {
  const line = (text) => lines().find(el => el.textContent.trim() === text);
  const options = () => all('.aaw-assistance [aria-label="代码补全"] [role="option"]');
  const complete = () => press("/", "Slash", 191, 1);
  const undo = () => press("z", "KeyZ", 90, 2);
  const endBefore = async (text, suffix) => {
    await click(() => line(text), "edit " + text, 18);
    await press("End", "End", 35);
    for (let i = 0; i < suffix.length; i++) await press("ArrowLeft", "ArrowLeft", 37);
  };
  await file("Member.java");
  await endBefore("api.ru(id);", "(id);");
  await complete();
  await wait(() => options().some(el => el.textContent.includes("run(Boolean)")), "run completion");
  await shot(23);
  await press("Enter", "Enter", 13);
  const call = () => line("api.run(id);");
  await wait(call, "member applied");
  const tip = '.aaw-assistance[role="tooltip"]';
  await wait(() => all(tip + " strong").some(el => el.textContent.includes("Boolean")), "active parameter");
  await shot(24);
  await press("Escape", "Escape", 27);
  const walker = document.createTreeWalker(call(), 4);
  let offset = call().textContent.indexOf("run") + 1;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (offset < node.length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const rect = range.getBoundingClientRect();
      await input("dispatchMouseEvent", {type: "mouseMoved", x: rect.left + rect.width / 2, y: rect.top + rect.height / 2});
      break;
    }
    offset -= node.length;
  }
  await wait(() => all(tip).some(el => el.textContent.includes("run(Boolean)") && el.textContent.includes("Api") && !el.querySelector("strong")), "method hover");
  await shot(25);
  await undo();
  await wait(() => line("api.ru(id);"), "member undo");
  await file("TypeUse.java");
  const before = "class TypeUse { Arr names; }";
  // End follows the visual wrap. Click the rendered edge of Arr instead.
  const typeLine = await wait(() => line(before), "type declaration");
  const textNodes = document.createTreeWalker(typeLine, 4);
  let column = before.indexOf(" names") - 1;
  while (textNodes.nextNode()) {
    const node = textNodes.currentNode;
    if (column < node.length) {
      const glyph = document.createRange();
      glyph.setStart(node, column);
      glyph.setEnd(node, column + 1);
      const rect = glyph.getBoundingClientRect();
      const x = rect.left + rect.width * 0.8;
      const y = rect.top + rect.height / 2;
      if (!typeLine.contains(document.elementFromPoint(x, y))) throw Error("Arr not visible");
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
        await input("dispatchMouseEvent", {
          type, x, y, button: type === "mouseMoved" ? "none" : "left",
          buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1,
        });
      }
      break;
    }
    column -= node.length;
  }
  await wait(() => {
    const sel = document.getSelection();
    if (!typeLine.contains(sel.focusNode)) return false;
    const range = document.createRange();
    range.selectNodeContents(typeLine);
    range.setEnd(sel.focusNode, sel.focusOffset);
    return range.toString() === "class TypeUse { Arr";
  }, "caret after Arr");
  await complete();
  const item = pkg => options().find(el => el.querySelector("small")?.textContent.includes(pkg + ".ArrayList"));
  try {
    await wait(() => item("a") && item("b"), "both imports");
  } catch (error) {
    const sel = document.getSelection();
    const prefix = document.createRange();
    prefix.selectNodeContents(line(before));
    prefix.setEnd(sel.focusNode, sel.focusOffset);
    const tip = all(".aaw-assistance").map(el => el.textContent).join("|").slice(0, 65);
    await stage("imports caret=" + prefix.toString().length + " expected=" + before.indexOf(" names") +
      " options=" + options().length + " popup=" + tip.replace(/[\r\n]/g, " "));
    throw error;
  }
  if (item("c")) throw Error("package-private import");
  await click(() => item("b"), "choose b.ArrayList");
  await wait(() => line("class TypeUse { ArrayList names; }") && line("import b.ArrayList;") && line("import java.util.Map; // keep"), "import transaction");
  if (line("import a.ArrayList;")) throw Error("wrong import");
  await shot(26);
  await undo();
  await wait(() => line(before) && !line("import b.ArrayList;") && line("import java.util.Map; // keep"), "atomic import undo");
  await stage("Java member signature hover import undo passed");
}
