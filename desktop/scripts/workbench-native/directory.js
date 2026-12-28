/* global document */
export async function checkDirectory({ all, btn, click, input, insert, lines, press, sleep, stage, wait }) {
  await stage("directory start");
  const key = (e) => e.dataset.fileTreeKey.toLowerCase().replaceAll("\\", "/");
  const rows = () => all('[role="tree"] [role="treeitem"][data-file-tree-key]');
  const row = (suffix) => rows().find((e) => key(e).endsWith("/" + suffix));
  const box = (el) => el.getBoundingClientRect();
  const visible = (el) => {
    if (!el) return false;
    const r = box(el);
    return el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
  };
  const source = (v) => lines().find((el) => el.textContent.trim() === v);
  const keys = [];
  const record = (event) => { if (event.isTrusted) keys.push(event.code); };
  document.addEventListener("keydown", record, true);
  try {
    if (btn("展开目录")) await click(() => btn("展开目录"), "tree pane");
    await click(() => btn("刷新文件树"), "fixture refresh");
    await wait(() => row("00bulk"), "bulk folder");
    const viewport = () => rows()[0].closest('[role="tree"]').parentElement;
    async function wheel(deltaY) {
      const r = box(viewport());
      const x = r.left + r.width/2, y = r.top + r.height/2;
      if (!viewport().contains(document.elementFromPoint(x,y))) throw Error("tree wheel blocked");
      await input("dispatchMouseEvent", { type: "mouseWheel", x, y, deltaY: Math.round(deltaY), deltaX: 0 });
      await sleep(420);
    }
    if (!visible(row("00bulk"))) await wheel(-viewport().scrollHeight);
    await wait(() => visible(row("00bulk")), "visible folder");
    await click(() => row("00bulk"), "10001 folder");
    await wait(() => row("00bulk/f00000.txt") && viewport().scrollHeight > 100000, "virtual 10001");
    const h = box(row("00bulk/f00000.txt")).height;
    const height = viewport().scrollHeight;
    await stage("directory height=" + height + " step=" + h + " rows=" + rows().length);
    if (height < h * 10001 || rows().length > 150) throw Error("incomplete or not virtual");
    const tail = () => row("00bulk/zboundarytail.java");
    await wheel(10001*h - viewport().scrollTop - viewport().clientHeight/2);
    for (let attempt=0; attempt<3 && !visible(tail()); ++attempt) {
      const item = rows().find((r) => /\/f\d{5}\.txt$/.test(key(r)));
      if (!item && !tail()) throw Error("lost virtual rows");
      const r = box(tail() || item);
      const offset = tail() ? 0 : 10000 - Number(key(item).slice(-9,-4));
      await wheel(r.top + offset*h - box(viewport()).top - viewport().clientHeight/2);
    }
    await wait(() => visible(tail()), "visible item 10001");
    await stage("directory tail scroll=" + viewport().scrollTop + " total=" + height);
    await click(tail, "visible ZBoundaryTail.java");
    await wait(() => source("void boundaryJump();"), "tail preview");
    const arrow = () => all('[data-code-gutter-line="3"] button.code-relation').find((b) =>
      b.ariaLabel?.startsWith("转到实现 "));
    await click(arrow, "boundary arrow");
    await wait(() => source("public void boundaryJump() {}"), "deep method");
    await stage("directory tail preview and deep implementation");
    const tab = () => all('[role="tab"][data-side-pane-tab-id="files"]')[0];
    if (tab()?.getAttribute("aria-selected") !== "true") await click(tab, "back to tree");
    const field = () => all('input[aria-label="搜索文件"],input[placeholder="搜索文件…"]')[0];
    await click(field, "tree file query");
    await wait(() => document.activeElement === field(), "tree search focus");
    await press("a","KeyA",65,2);
    await insert("ZBoundary");
    const deep = "01cases/src/dist/" + "d/".repeat(32) + "zboundarydeep.java";
    const matches = ["00bulk/zboundarytail.java", deep,
      "01cases/src/coverage/zboundarymarker.txt", "01cases/src/node_modules/zboundarymarker.txt"];
    await wait(() => matches.every((path) => row(path)) && !all('[aria-label="正在搜索文件"]').length, "4 allowed matches");
    await sleep(400);
    await stage("directory search results=" + rows().length + " depth=34 key=" + keys.includes("KeyA"));
    if (rows().length !== 4 || !matches.every((path) => row(path)) || !keys.includes("KeyA"))
      throw Error("excluded or missing path");
    await click(() => row("00bulk/zboundarytail.java"), "tail search result");
    await wait(() => source("void boundaryJump();") && btn("保存文件")?.disabled, "tail result preview");
    await stage("directory 10001 deep arrow four matches clean");
  } finally {
    document.removeEventListener("keydown", record, true);
  }
}
