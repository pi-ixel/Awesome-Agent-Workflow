/* global document */
export async function verifyToggle({ all, button, click, file, insert, lines, master, press, shot, wait, stage }) {
  await file("Same.java");
  const content = () => all('.cm-content[aria-label="文件源码"]')[0];
  const first = () => lines().find(el => el.textContent.trim() === "void middle();");
  const arrow = () => all('[data-code-gutter-line="3"] button.code-relation')[0];
  const open = async (enabled) => {
    await button("设置");
    await file("代码智能");
    await wait(() => master() && !master().disabled && master().checked === enabled, "remembered master " + enabled);
  };
  const change = async (enabled) => {
    await click(() => master()?.closest("label"), "toggle " + enabled);
    await wait(() => master() && !master().disabled && master().checked === enabled &&
      document.body.innerText.includes("当前工作区已授权") === enabled, "authorization " + enabled);
    await button("关闭设置");
  };
  const top = async () => {
    await wait(() => content() && lines().length, "source mounted");
    await click(() => lines().find(el => {
      const r = el.getBoundingClientRect();
      const box = el.closest(".cm-scroller").getBoundingClientRect();
      return r.top > box.top && r.bottom < box.bottom;
    }), "focus Same", 10);
    await press("Home", "Home", 36, 2);
    await wait(first, "top of Same");
  };
  await top();
  await wait(arrow, "enabled arrow");
  await open(true);
  await change(false);
  await top();
  await wait(() => !arrow(), "arrow removed");
  await click(() => all(".cm-lineNumbers [data-annotation-line='3']")[0], "disabled row");
  await insert("Q");
  await wait(() => lines().some(el => el.textContent === "Q    void middle();"), "edit while disabled");
  await press("z", "KeyZ", 90, 2);
  await wait(first, "undo while disabled");
  if (arrow()) throw Error("arrow returned while off");
  await shot(23);
  await open(false);
  await change(true);
  await top();
  await wait(arrow, "enabled again");
  await click(arrow, "implementation after enabling");
  await wait(() => lines().some(el => el.textContent.trim() === "public void middle() {}"), "Same implementation");
  await shot(24);
  await stage("code on off edit undo on jump passed");
}
