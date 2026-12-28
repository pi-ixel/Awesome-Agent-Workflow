/* global document */
// Pause only the handoff to the real writer. Neither the editor's pending
// version nor the native save and recovery acknowledgements are simulated.
export function interceptSave(files) {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const requests = [];
  const write = files.saveText;
  files.saveText = async (...args) => {
    if (args[1].endsWith("SysUserServiceImpl.java")) {
      requests.push(args);
      if (requests.length === 1) await blocked;
    }
    return write(...args);
  };
  return { requests, release, recovery: files.recovery };
}

export async function verifyInFlight(gate, ui) {
  const { all, btn, button, click, editor, file, insert, lines, press, shot, sleep, stage, wait } = ui;
  await button("设置");
  await file("编辑器");
  const toggle = () => document.querySelector('input[aria-label="本地自动保存"]');
  await wait(toggle, "autosave");
  if (toggle().checked) await click(() => toggle().closest("label"), "manual save");
  await wait(() => !toggle()?.checked && toggle(), "manual mode");
  await button("关闭设置");
  const source = () => editor()?.state.doc.toString();
  const before = await wait(() => source()?.includes("class SysUserServiceImpl") && source(), "real source");
  const dirty = () => !!all('[data-hint="修改尚未写入磁盘"]').length;
  const prepend = async (prefix, expected) => {
    await click(() => lines()[1], "focus source", 25);
    await press("Home", "Home", 36, 2);
    let trusted = false;
    editor().contentDOM.addEventListener("beforeinput", e => {
      trusted = e.isTrusted && e.data === prefix;
    }, { once: true, capture: true });
    await insert(prefix);
    await wait(() => trusted && source() === expected && dirty(), "trusted dirty input " + prefix);
  };
  const v = "//甲🙂" + before;
  const next = "//乙" + v;
  const norm = s => s.replaceAll("\r\n", "\n");
  async function receipt(matches) {
    const [root, path] = gate.requests[0];
    for (let i = 0; i < 60; i++) {
      const result = await gate.recovery.read(root, path);
      const value = result && JSON.parse(result.payload);
      if (matches(value)) return value;
      await sleep(75);
    }
    throw Error("missing recovery version");
  }
  await prepend("//甲🙂", v);
  await button("保存文件");
  await wait(() => gate.requests.length === 1, "V writer entered");
  const [root, path, base, first] = gate.requests[0];
  if (norm(base) !== before || norm(first) !== v) throw Error("wrong V");
  await prepend("//乙", next);
  const pending = await receipt(r => r?.text === next && r.pendingBase === first);
  await stage("save pending V+1=" + pending.bufferVersion);
  gate.release();
  const saved = await receipt(r => r?.text === next && r.base === first && !r.pendingBase);
  if (saved.bufferVersion !== pending.bufferVersion || saved.savedVersion + 1 !== saved.bufferVersion ||
      saved.savedVersion <= pending.savedVersion || source() !== next || !dirty())
    throw Error("first acknowledgement lost newer edit");
  await wait(() => btn("保存文件") && !btn("保存文件").disabled, "V+1 savable");
  await shot(31);
  await stage("save advanced V=" + saved.savedVersion + " dirty=" + saved.bufferVersion);
  await button("保存文件");
  await wait(() => btn("保存文件")?.disabled && !dirty(), "second save clean");
  await receipt(r => r === null);
  const [owner, target, expected, contents] = gate.requests[1];
  if (gate.requests.length !== 2 || owner !== root || target !== path ||
      expected !== first || norm(contents) !== next || source() !== next)
    throw Error("wrong second write");
  await stage("RuoYi saved V then V+1 recovery cleared");

  const attempted="//race"+next;
  await prepend("//check", "//check"+next);
  await press("z","KeyZ",90,2);
  await wait(()=>source()===next&&!dirty(),"undo UTF8 draft to clean");
  await stage("RACE undo clean");
  await prepend("//race",attempted);
  await button("保存文件");
  const conflict=()=>all('[role="alert"]').some(el=>/文件已变化|未覆盖磁盘内容/.test(el.textContent));
  await sleep(550);
  await stage("RACE local="+(source()===attempted)+" dirty="+dirty()+" alerts="+all('[role="alert"]').map(el=>el.textContent).join("|").slice(0,150));
  await wait(()=>conflict()&&source()===attempted&&dirty(),"visible conflict and preserved source");
  const r=await receipt(x=>x?.text===attempted&&x.base===contents);
  await stage("RACE retained "+r.savedVersion+" "+r.bufferVersion);
  await button("重新载入");
  const dialog=()=>all('[role="dialog"][aria-label="放弃本地修改并重新载入？"]')[0];
  await wait(dialog,"confirm reload");
  await button("取消");
  await wait(()=>!dialog()&&conflict()&&source()===attempted&&dirty(),"cancel retained");
  await button("重新载入");
  await wait(dialog,"confirm reload again");
  await button("放弃并重新载入");
  await wait(()=>source()==="//丙"+v&&!dirty()&&!conflict(),"use external only after confirmation");
  await receipt(x=>x===null);
  await stage("RACE confirmed external and recovery cleared");
}

