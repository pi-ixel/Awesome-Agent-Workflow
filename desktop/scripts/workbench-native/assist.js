/* global document, window */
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
  await shot(29);
  await press("Enter", "Enter", 13);
  const call = () => line("api.run(id);");
  await wait(call, "member applied");
  const tip = '.aaw-assistance[role="tooltip"]';
  await wait(() => all(tip + " strong").some(el => el.textContent.includes("Boolean")), "active parameter");
  await shot(30);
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
  await shot(31);
  // 指针已在调用处，按住 Ctrl 后必须改为可读、可定位的单一导航提示。
  const ctrl = down => input("dispatchKeyEvent", {
    type: down ? "rawKeyDown" : "keyUp", key: "Control", code: "ControlLeft",
    windowsVirtualKeyCode: 17, modifiers: down ? 2 : 0,
  });
  await ctrl(true);
  const card = () => all(tip + ".aaw-definition-card")[0];
  const link = () => call()?.querySelector(".aaw-definition-link");
  await wait(() => {
    const hint = card(), word = link();
    if (!hint || !word || all(tip).length !== 1) return false;
    const [location, signature, action, coverage] = hint.children;
    if (!location?.innerText.includes("Api.java") ||
        !signature?.innerText.includes("run(Boolean)") ||
        signature.querySelector("b")?.innerText !== "run" ||
        action?.innerText !== "Ctrl + 单击查找声明" ||
        !coverage?.innerText.includes("部分结果")) return false;
    const rect = hint.getBoundingClientRect(), label = word.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      rect.left >= 0 && rect.right <= window.innerWidth && rect.top >= 0 && rect.bottom <= window.innerHeight &&
      (rect.bottom <= label.top || rect.top >= label.bottom) &&
      location.getBoundingClientRect().bottom <= signature.getBoundingClientRect().top &&
      signature.getBoundingClientRect().bottom <= action.getBoundingClientRect().top &&
      action.getBoundingClientRect().bottom <= coverage.getBoundingClientRect().top &&
      window.getComputedStyle(word).cursor === "pointer" &&
      window.getComputedStyle(word).textDecorationLine.includes("underline");
  }, "Ctrl hover declaration layout");
  await ctrl(false);
  await wait(() => !card() && !link(), "Ctrl hover released");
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
  await wait(() => item("a") && item("b"), "both imports");
  if (item("c")) throw Error("package-private import");
  await click(() => item("b"), "choose b.ArrayList");
  await wait(() => line("class TypeUse { ArrayList names; }") && line("import b.ArrayList;") && line("import java.util.Map; // keep"), "import transaction");
  if (line("import a.ArrayList;")) throw Error("wrong import");
  await shot(32);
  await undo();
  await wait(() => line(before) && !line("import b.ArrayList;") && line("import java.util.Map; // keep"), "atomic import undo");
  await stage("Java member signature hover import undo passed");
}
