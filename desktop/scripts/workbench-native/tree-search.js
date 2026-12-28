/* global document, window */
export async function doubleShift(input, sleep) {
  for (let i = 0; i < 2; i++) {
    for (const type of ["rawKeyDown", "keyUp"]) {
      await input("dispatchKeyEvent", {
        type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16,
        modifiers: type === "keyUp" ? 0 : 8,
      });
    }
    await sleep(65);
  }
}

// Run before the first file opens. An editor can mask a missing directory scope.
export async function verifyTreeSearch({ on, all, click, input, press, sleep, stage, wait }) {
  const tree = () => all('input[aria-label="搜索文件"]')[0];
  const notice = () => all('[data-feedback-tone="info"] [role="status"]').some(
    el => el.innerText.includes("请在设置 → 编辑器中开启代码智能，再搜索项目内容。"),
  );
  const globalField = () => all('[role="dialog"][aria-label="全局搜索"] input[aria-label="全局搜索"]')[0];
  const projectField = () => all('[role="dialog"][aria-label="项目内容搜索"] textarea[aria-label="搜索内容"]')[0];
  const focusTree = async () => {
    await click(tree, "directory search field");
    await wait(() => tree() && document.activeElement === tree(), "tree focus");
    if (all(".cm-content").length || notice()) throw Error("expected clean tree without editor");
  };
  const keys = [];
  const observe = e => keys.push(e);
  window.addEventListener("keydown", observe, true);
  try {
    await focusTree();
    await doubleShift(input, sleep);
    await wait(() => globalField() && document.activeElement === globalField(), "tree double Shift focus");
    await press("Escape", "Escape", 27);
    await wait(() => !globalField(), "tree global search dismissed");
    await focusTree();
    await press("F", "KeyF", 70, 10);
    if (on) {
      await wait(() => projectField() && document.activeElement === projectField(), "tree project search focus");
      if (notice()) throw Error("unexpected project search warning");
      await press("Escape", "Escape", 27);
      await wait(() => !projectField(), "tree project search dismissed");
    } else {
      await wait(notice, "tree project search disabled feedback");
      if (projectField() || document.activeElement !== tree()) throw Error("disabled search took focus");
    }
    const expected = "ShiftLeft,ShiftLeft,Escape,KeyF" + (on ? ",Escape" : "");
    if (keys.some(e => !e.isTrusted) || keys.map(e => e.code).join() !== expected)
      throw Error("untrusted or missing directory search shortcut");
    await stage("tree-only double Shift focused, Ctrl+Shift+F " + (on ? "focused" : "disabled notice"));
  } finally {
    window.removeEventListener("keydown", observe, true);
  }
}
