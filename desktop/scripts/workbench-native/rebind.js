export async function rebindCarets({ all, button, click, insert, lines, press, shot, wait, stage }) {
  const action = "向下添加光标";
  const edit = () => all('[aria-label="编辑快捷键 ' + action + '"]')[0];
  const capture = () => all('input[aria-label="录入快捷键 ' + action + '"], input[aria-label="录入快捷键 查找"]')[0];
  const panel = () => capture()?.closest("[data-shortcut-capture]");
  const local = label => [...(panel()?.querySelectorAll("button") ?? [])].find(b => b.innerText.trim() === label);
  const text = () => lines().map(el => el.textContent).join("\n");
  const before = text();
  await button("设置");
  await click(() => all("#settings-tab-shortcuts")[0], "shortcut settings");
  const filter = label => all('[aria-label="快捷键筛选"] button').find(b => b.innerText.trim() === label);
  const section = label => all("#settings-panel-shortcuts summary").find(el => el.innerText.trim() === label);
  await wait(() => filter("全部")?.getAttribute("aria-pressed") === "true" && edit(), "enabled shortcuts visible");
  const find = () => all('[aria-label="编辑快捷键 查找"]')[0];
  if (all('#settings-panel-shortcuts input[type="search"]').length ||
      all('#settings-panel-shortcuts button').some(el => el.innerText.trim() === "按键搜索"))
    throw Error("unexpected shortcut search controls");
  await click(() => section("编辑"), "collapse editing shortcuts");
  await wait(() => !section("编辑").parentElement.open && !edit()?.checkVisibility({contentVisibilityAuto: true}) && find()?.checkVisibility({contentVisibilityAuto: true}), "editing collapsed, find still visible");
  await click(() => section("编辑"), "expand editing shortcuts");
  await wait(() => section("编辑").parentElement.open && edit()?.checkVisibility({contentVisibilityAuto: true}) && find(), "editing visible again");
  await click(edit, "edit from all shortcuts");
  await click(() => local("Ctrl+Alt+ArrowDown"), "select old chord");
  await click(capture, "record conflicting chord");
  await press("f", "KeyF", 70, 2);
  await click(() => local("替换原绑定"), "replace Ctrl+F owner");
  await wait(() => !capture() && edit()?.innerText.trim() === "Ctrl+F", "replacement saved");
  await click(() => filter("已修改"), "modified after conflict");
  await wait(() => edit()?.innerText.trim() === "Ctrl+F" && find()?.innerText.trim() === "添加快捷键", "both owners changed");
  await stage("modified after Ctrl+F replacement: caret=Ctrl+F, find=unbound");
  for (const target of [edit, find]) {
    await click(target, "restore modified owner");
    await click(() => local("恢复默认"), "restore shortcut");
    await click(() => local("保存"), "save restored owner");
    await wait(() => !target() && !capture(), "owner no longer modified");
  }
  await click(() => filter("全部"), "return to all");
  await wait(() => section("编辑").parentElement.open && edit()?.checkVisibility({contentVisibilityAuto: true}) && find()?.innerText.trim() === "Ctrl+F", "restored Ctrl+F");
  await stage("chord conflict moved both owners and restored defaults");
  await click(edit, "edit shortcut");
  await click(() => local("Ctrl+Alt+ArrowDown"), "replace existing chord");
  await click(capture, "capture shortcut");
  await press("f", "KeyF", 70, 2);
  await wait(() => local("替换原绑定") && panel().querySelector('[role="status"]')?.textContent.includes("冲突"), "conflict warning");
  await shot(31);
  await press("F9", "F9", 120);
  await click(() => local("保存"), "save F9");
  await wait(() => !capture() && edit()?.innerText.trim() === "F9", "only F9");
  await button("关闭设置");
  await wait(() => text() === before, "original editor");
  for (const active of [false, true]) {
    await click(() => all(".cm-lineNumbers [data-annotation-line='1']")[0], "rebound line one");
    if (active) await press("F9", "F9", 120);
    else await press("ArrowDown", "ArrowDown", 40, 3);
    await insert("Q");
    const expected = before.split("\n").map((s, i) => i === 0 || (active && i === 1) ? "Q" + s : s).join("\n");
    await wait(() => text() === expected, active ? "new multi" : "old inactive");
    if (active) await shot(32);
    await press("z", "KeyZ", 90, 2);
    await wait(() => text() === before && !all('[data-hint="修改尚未写入磁盘"]').length, "rebound undo");
  }
  await button("设置");
  await click(() => all("#settings-tab-shortcuts")[0], "reopen shortcuts");
  await click(() => filter("已修改"), "show saved binding");
  await wait(() => edit()?.innerText.trim() === "F9", "binding persisted across settings");
  await click(edit, "reopen F9 editor");
  await click(() => local("恢复默认"), "restore default");
  await click(() => local("保存"), "save default");
  await wait(() => !capture() && !edit(), "restored no longer modified");
  await click(() => filter("全部"), "all shortcuts");
  await wait(() => !capture() && edit()?.innerText.trim() === "Ctrl+Alt+ArrowDown", "restored default binding");
  await button("关闭设置");
  await wait(() => text() === before, "return to editor");
  await click(() => all(".cm-lineNumbers [data-annotation-line='1']")[0], "restored shortcut");
  await press("ArrowDown", "ArrowDown", 40, 3);
  await insert("R");
  await wait(() => text() === before.split("\n").map((s, i) => i < 2 ? "R" + s : s).join("\n"), "restored multi input");
  await press("z", "KeyZ", 90, 2);
  await wait(() => text() === before && !all('[data-hint="修改尚未写入磁盘"]').length, "restored undo");
  await stage("shortcut conflict replaced old inactive new multi undo passed");
}
