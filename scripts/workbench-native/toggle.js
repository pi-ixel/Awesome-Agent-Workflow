/* global document */
export async function openCodeSettings({ all, click, wait }) {
  const tab = id => all('#settings-tab-' + id + '[role="tab"]')[0];
  await wait(() => tab("editor") && tab("shortcuts"), "code and shortcut tabs");
  await wait(() => !tab("editor")?.closest("[data-modal-layer]")?.getAnimations({ subtree: true }).some(a => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity), "settings animation");
  for (const [id, name] of [["editor", "代码智能"], ["shortcuts", "快捷键"]]) {
    const item = tab(id);
    const icon = item.querySelector("svg");
    const rect = icon?.getBoundingClientRect();
    if (item.innerText.trim() !== name || !rect || rect.width <= 0 || Math.abs(rect.height - rect.width) > 0.01 ||
        Math.abs(rect.width - tab("general").querySelector("svg").getBoundingClientRect().width) > 0.01)
      throw Error("unexpected settings tab or icon size " + name + " " + JSON.stringify(rect));
  }
  await click(() => tab("editor"), "代码智能");
  await wait(() => tab("editor")?.getAttribute("aria-selected") === "true", "code settings selected");
}

// 同一文件可能停在实现处。先聚焦可见行，再用键盘回到声明。
export async function focusSameStart({ click, lines, press }) {
  const dx = 10;
  await click(() => {
    const rows = lines();
    const box = rows[0]?.closest(".cm-scroller")?.getBoundingClientRect();
    if (!box) return;
    const middle = box.top + box.height / 2;
    // 恢复滚动后首行可能被吸顶内容盖住，优先选择视口中间能实际命中的行。
    let target, distance = Infinity;
    for (const row of rows) {
      const r = row.getBoundingClientRect();
      const y = r.top + r.height / 2;
      const delta = Math.abs(y - middle);
      if (r.top <= box.top || r.bottom >= box.bottom || delta >= distance) continue;
      if (!row.contains(document.elementFromPoint(r.left + dx, y))) continue;
      target = row;
      distance = delta;
    }
    return target;
  }, "focus Same", dx);
  await press("Home", "Home", 36, 2);
}

export async function verifyToggle({ all, button, click, file, insert, lines, master, press, shot, wait, stage }) {
  await file("Same.java");
  const content = () => all('.cm-content[aria-label="文件源码"]')[0];
  const first = () => lines().find(el => el.textContent.trim() === "void middle();");
  const arrow = () => all('[data-code-gutter-line="3"] button.code-relation')[0];
  const open = async (enabled) => {
    await button("设置");
    await openCodeSettings({ all, click, wait });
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
    await focusSameStart({ click, lines, press });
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
