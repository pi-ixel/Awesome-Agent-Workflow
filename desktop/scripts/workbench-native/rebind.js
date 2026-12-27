export async function rebindCarets({ all, button, click, insert, lines, press, shot, wait, stage }) {
  const action = "向下添加光标";
  const edit = () => all('[aria-label="编辑快捷键 ' + action + '"]')[0];
  const capture = () => all('input[aria-label="录入快捷键 ' + action + '"]')[0];
  const panel = () => capture()?.closest("[data-shortcut-capture]");
  const local = label => [...(panel()?.querySelectorAll("button") ?? [])].find(b => b.innerText.trim() === label);
  const text = () => lines().map(el => el.textContent).join("\n");
  const before = text();
  await button("设置");
  await click(() => all("#settings-tab-shortcuts")[0], "shortcut settings");
  await click(() => all('input[aria-label="搜索快捷键"]')[0], "search shortcuts");
  await insert(action);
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
  await stage("shortcut conflict replaced old inactive new multi undo passed");
}
