export async function verifyConflict({ all, button, click, file, insert, lines, press, shot, wait, stage }) {
  await file("Other.java");
  const text = () => lines().map(el => el.textContent).join("\n");
  const conflict = () => all('[role="alert"]').some(el => el.textContent.includes("磁盘文件已变化，本地编辑已保留"));
  const confirm = () => all('[role="dialog"][aria-label="放弃本地修改并重新载入？"]')[0];
  const prepend = async () => {
    await click(() => lines()[0], "focus Other", 20);
    await press("Home", "Home", 36, 2);
    await insert("LOCAL ");
  };
  const original = "public class Other {}";
  const disk = "DISK public class Other {\n// middle\n}";
  await wait(() => text() === original, "Other before outside edit");
  await prepend();
  await wait(() => text() === "LOCAL " + original, "local conflict input");
  await shot(25);
  await wait(() => conflict() && text() === "LOCAL " + original, "preserved conflict");
  await button("重新载入");
  await wait(confirm, "discard confirmation");
  await button("取消");
  await wait(() => !confirm() && conflict() && text() === "LOCAL " + original, "cancel preserves local");
  await shot(26);
  await button("重新载入");
  await wait(confirm, "second confirmation");
  await button("放弃并重新载入");
  await wait(() => !conflict() && text() === disk, "reload external");
  await prepend();
  await wait(() => text() === "LOCAL " + disk, "local disjoint edit");
  await shot(29);
  await wait(() => !conflict() && text() === "LOCAL " + disk + " // external", "disjoint merge");
  const save = () => all('button[aria-label="保存文件"]')[0];
  const node = await wait(() => !save()?.disabled && save(), "save enabled");
  const describe = () => {
    const r = node.getBoundingClientRect();
    const hit = node.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return [r.x, r.y, r.width, r.height, node.disabled, node.contains(hit), node.isConnected];
  };
  const start = describe();
  const events = [];
  const record = (e) => events.push([e.type, e.isTrusted, node.contains(e.target),
    e.target.closest("button")?.ariaLabel, e.clientX, e.clientY, node.getBoundingClientRect().x]);
  const doc = node.ownerDocument;
  for (const type of ["pointerdown","pointerup","click"]) doc.addEventListener(type, record, true);
  await button("保存文件");
  for (const type of ["pointerdown","pointerup","click"]) doc.removeEventListener(type, record, true);
  await stage("save hit " + JSON.stringify([start, describe(), events]).slice(0, 340));
  // Check the event targets as well as the settled toolbar after saving.
  if (events.some(e => Math.abs(start[0] - e[6]) > 1)) throw Error("save target moved during click");
  if (!events.some(e => e[0] === "click" && e[1] && e[2])) throw Error("save button missed");
  try {
    await wait(() => !all('[data-hint="修改尚未写入磁盘"]').length, "merged save");
  } catch (error) {
    for (const sel of ['[role="alert"]', '[data-hint="修改尚未写入磁盘"]', '[role="dialog"]']) {
      await stage("after save " + sel + "=" + JSON.stringify(all(sel).map(el => el.parentElement.innerText.slice(0, 60))).slice(0, 112));
    }
    await stage("after save source=" + JSON.stringify(text()).slice(0, 100));
    throw error;
  }
  await wait(() => save()?.disabled, "clean save button");
  const end = save().getBoundingClientRect();
  await stage("settled save delta=" + (end.x - start[0]));
  if (Math.abs(start[0] - end.x) > 1 || Math.abs(start[1] - end.y) > 1)
    throw Error("save target moved after save");
  await shot(30);
  await stage("conflict cancel reload disjoint save passed");
}
