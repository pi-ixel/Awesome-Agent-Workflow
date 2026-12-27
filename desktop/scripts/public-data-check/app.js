/* global document, window, devicePixelRatio */
import { desktopManagedStorage } from "../../src/plugins/host/storage/storage.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";

import { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
export async function run(mode, root, stage, sleep) {
  desktopManagedStorage.available = () => false;
  dialogHost.pickDirectory = () => Promise.resolve(root);
  await stage("shell starting");
  let pendingClock, trace;
  window.navMark=label=>{if(trace && trace.marks.length<60) trace.marks.push([label,Math.round((performance.now()-trace.start)*10)/10])};
  window.observeIpc=(cmd,args,send)=>{
    const list=trace, at=performance.now();
    const result=send();
    if(list && !cmd.startsWith("i1_") && list.items.length<96){
      const op=args?.input?.op;
      const item={cmd:/^[a-zA-Z0-9_:-]{1,64}$/.test(cmd)?cmd:"other",op:typeof op==="string"&&/^[a-zA-Z0-9_:-]{1,32}$/.test(op)?op:"",sent:at-list.start};
      list.items.push(item);
      const done=()=>{item.received=performance.now()-list.start;};
      result.then(done,done);
    }
    return result;
  };
  for (const type of ["beforeinput","keydown"]) window.addEventListener(type,e=>pendingClock?.(e),true);
  const runtime=startDesktopRuntime(undefined, installDesktopWorkbench, {
    createHostBackend() {
      const h = createDemoHost();
      h.addDir(root);
      h.scriptCommand("icode", ["--version"], {
        code: 0,
        stdout: "1.0.0",
        stderr: "",
      });
      return h;
    },
    appearanceRoot: document.documentElement,
  });
  await import("../../src/bootstrap/appMain.tsx");
  await stage("shell loaded");

  let trusted = 0;
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.isTrusted) trusted++;
    },
    true,
  );
  const shot = async (step) => invoke("i1_shot", { step });
  const input = (method, params) =>
    invoke("i1_input", { method: "Input." + method, params });
  const all = (sel) =>
    [...document.querySelectorAll(sel)].filter(
      (el) => el.getClientRects().length,
    );
  const btn = (t) =>
    all("button").find((el) =>
      [el.innerText.trim(), el.ariaLabel, el.title, el.dataset.hint].includes(
        t,
      ),
    );
  const text = (t) =>
    all("span,button,div")
      .filter((el) => el.innerText.trim() === t)
      .at(-1);
  const wait = async (op, label) => {
    for (let i = 0; i < 75; i++) {
      let val = op();
      if (val) return val;
      await sleep(100);
    }
    throw Error("timeout " + label);
  };
  const mouse = (type, x, y) =>
    input("dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  const move = async (el, dx) => {
    const r = el.getBoundingClientRect();
    let x = r.left + (dx ?? r.width / 2),
      y = r.top + r.height / 2;
    await mouse("mouseMoved", x, y);
    await sleep(125);
    return [x, y];
  };
  async function click(op, label, dx) {
    let el = await wait(op, label);
    await sleep(180);
    const pane = el.closest(".cm-scroller");
    if (pane) {
      for (let i = 0; i < 5; i++) {
        el = await wait(op, label);
        const area = pane.getBoundingClientRect();
        const row = el.getBoundingClientRect();
        const center = row.top + row.height / 2;
        if (center > area.top + 5 && center < area.bottom - 5) break;
        await input("dispatchMouseEvent", {
          type: "mouseWheel",
          x: area.left + area.width / 2,
          y: area.top + area.height / 2,
          deltaX: 0,
          deltaY: Math.round(center - area.top - area.height / 2),
        });
        await sleep(350);
      }
    }
    const [x, y] = await move(el, dx);
    const hit = document.elementFromPoint(x, y);
    if (!hit || (pane && !el.contains(hit)))
      throw Error("target not visible " + label);
    const n = trusted;
    if (label === "line12" || label === "gutter7") {
      await stage(
        "target " + label + " " + [x, y, window.innerWidth, window.innerHeight] +
          " hit=" + hit?.tagName + "." + String(hit?.className).slice(0, 55) +
          " row=" + (lines().indexOf(hit?.closest(".cm-line")) + 1),
      );
    }
    await mouse("mousePressed", x, y);
    await mouse("mouseReleased", x, y);
    await sleep(245);
    if (n === trusted) throw Error("no trusted pointer " + label);
    await stage("trusted click " + label);
  }
  async function clickTrack(master, label) {
    const input = await wait(() => master()?.disabled === false && master(), label);
    const old = input.checked;
    const track = input.closest("label")?.querySelector(".ink-switch-track");
    if (!track) throw Error("missing code intelligence switch track");
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !track.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      throw Error("hidden code intelligence switch track");
    let centered = false;
    track.addEventListener("pointerdown", (event) => {
      const bounds = track.getBoundingClientRect();
      centered = event.isTrusted &&
        Math.abs(event.clientX - bounds.left - bounds.width / 2) <= 1 &&
        Math.abs(event.clientY - bounds.top - bounds.height / 2) <= 1;
    }, { capture: true, once: true });
    await click(() => track, label);
    if (!centered) throw Error("switch center missed");
    await wait(() => master()?.checked === !old && !master().disabled, "switch updated");
    const version = navigator.userAgent.match(/(?:Edg|Chrome)\/[\d.]+/g);
    if (!version) throw Error("missing WebView2 engine version");
    await stage("switch track " + rect.width + "x" + rect.height + " dpr=" +
      devicePixelRatio + " checked=" + !old + " engine=" + version.join(" "));
  }
  const press = async (key, code, vk, modifiers = 0) => {
    for (const type of ["rawKeyDown", "keyUp"])
      await input("dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers,
      });
    await sleep(230);
  };
  const button = (t) => click(() => btn(t), t);
  const file = (t) => click(() => text(t), t);
  const lines = () => all(".cm-content .cm-line");
  const insert = (text) => input("insertText", { text });
  try {
    if (mode.startsWith("reopen-")) {
      const enabled = mode === "reopen-on";
      const master = () => document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
      await wait(() => btn("设置") && text("fixture"), "restored synthetic workspace");
      await move(await wait(() => text("fixture"), "restored project"));
      await button("浏览项目文件");
      await file("Same.java");
      const arrow = () => all('[data-code-gutter-line="3"] button.code-relation')[0];
      await wait(() => lines().some(el => el.textContent.trim() === "void middle();"), "source after restart");
      await button("设置");
      await file("代码智能");
      await wait(() => master() && !master().disabled && master().checked === enabled, "persisted toggle");
      await stage(mode + " restored setting");
      await wait(() => document.body.innerText.includes("当前工作区已授权") === enabled, "project authorization after opening");
      await shot(9);
      await button("关闭设置");
      if (enabled) {
        await click(arrow, "restored arrow");
        await wait(() => lines().some(el => el.textContent.trim() === "public void middle() {}"), "implementation after restart");
        await button("设置");
        await file("代码智能");
        await clickTrack(master, "disable before restart");
        await wait(() => !master().checked && !master().disabled && !document.body.innerText.includes("当前工作区已授权"), "disabled");
      } else {
        const declaration = () => lines().find(el => el.textContent.trim() === "void middle();");
        const gutter = () => all(".cm-lineNumbers [data-annotation-line='3']")[0];
        await wait(() => declaration()?.isContentEditable && gutter(), "editable source after disabled restart");
        await click(gutter, "disabled restart row three");
        await insert("Q");
        await wait(() => lines().some(el => el.textContent === "Q    void middle();"), "disabled restart input");
        await press("z", "KeyZ", 90, 2);
        await wait(() => declaration() && btn("保存文件")?.disabled, "disabled restart undo");
        await sleep(900);
        if (!gutter() || !declaration()?.isContentEditable || arrow())
          throw Error("unexpected source or arrow while disabled");
      }
      await shot(10);
      await stage(mode + " passed trusted=" + trusted, true);
      return;
    }
    await wait(() => all("input").length >= 2, "identity");
    if (Math.abs(devicePixelRatio - 1) > 0.01)
      throw Error("wrong scale");
    await shot(1);
    for (const [i, value] of ["离线测试", "100001"].entries()) {
      await click(() => all("input")[i], "manual " + i);
      await insert(value);
    }
    await button("登录");
    await sleep(1100);
    await shot(2);
    await button("添加项目");
    await button("添加文件夹");
    await button("创建项目");
    await sleep(650);
    await shot(3);


    await button("设置");
    await file("编辑器");
    await sleep(500);
    await shot(12);
    const toggle = () =>
      document.querySelector('input[aria-label="本地自动保存"]');
    await wait(toggle, "autosave");
    if (toggle().checked)
      await click(() => toggle().closest("label"), "autosave off");
    if (toggle().checked) throw Error("autosave still on");
    await shot(13);
    await file("代码智能");
    await sleep(800);
    await shot(15);
    const master = () =>
      document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    if (mode.startsWith("editor-")) {
      await wait(() => master() && !master().disabled, "fresh switch");
      if (master().checked) throw Error("expected code intelligence off in fresh profile");
      await clickTrack(master, "code on");
    }
    await sleep(1400);
    await shot(16);
    await stage(
      "code checked " +
        master().checked +
        " authorized=" +
        document.body.innerText.includes("当前工作区已授权"),
    );
    const on = true;
    if (
      master().checked !== on ||
      document.body.innerText.includes("当前工作区已授权") !== on
    )
      throw Error("authorization not ready");
    await button("关闭设置");
    await move(await wait(() => text("fixture"), "project"));
    await button("浏览项目文件");
    await stage("public panel open");
    const content = '.cm-content .cm-line';
    const row = (fragment) => all(content).find(el => el.innerText.includes(fragment));
    for (let i = 0; i < 2; i++) {
      for (const type of ["rawKeyDown", "keyUp"]) {
        await input("dispatchKeyEvent", {
          type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16,
          modifiers: type === "keyUp" ? 0 : 8,
        });
      }
      await sleep(65);
    }
    const dialog = '[role="dialog"][aria-label="全局搜索"] ';
    const field = () => all(dialog + 'input[aria-label="全局搜索"]')[0];
    await wait(() => field() && document.activeElement === field(), "double shift");
    await click(() => all(dialog + "button").find(b => b.innerText.trim() === "文件"), "files");
    await wait(() => document.activeElement === field(), "files focus");
    const vue=mode==="editor-on";
    await insert(vue?"views/system/user/index.vue":"turn_changes.rs");
    const hit=()=>all(dialog+'[role="option"]').find(el=>vue?el.textContent.includes("index.vue")&&el.textContent.replaceAll("\\","/").includes("system/user"):el.textContent.includes("turn_changes.rs"));
    await sleep(1300);
    await stage("files "+all(dialog+'[role="option"]').slice(0,4).map(el=>el.textContent).join("|").slice(0,155));
    await click(hit,"file result");
    if(field()) await press("Enter","Enter",13);
    await wait(()=>lines().length,"editor");
    await click(()=>lines()[1],"editor");
    const go=async(line,col)=>{
      await press("g","KeyG",71,2);
      await wait(()=>document.activeElement.matches(".cm-goto-line input"),"go");
      await press("a","KeyA",65,2);
      await insert(line+":"+col);
      await press("Enter","Enter",13);
      await wait(()=>document.activeElement.matches(".cm-content"),"focus");
    };
    if(vue) {
      await go(248,0);
      const call=await wait(()=>row("listUser("),"listUser call");
      await stage("vue line "+call.innerText);
      await go(248,call.textContent.indexOf("listUser(")+3);
      await shot(7);
      await press("b","KeyB",66,2);
      await wait(()=>row("export function listUser(query)"),"user.js definition");
      await shot(9);
      await stage("Vue direct passed trusted="+trusted,true);
      return;
    }
    // Keep a real, unrelated dirty edit across both accepted completions.
    const warm=window.I1.warm;
    if(warm!=="clean"){
    await go(2,0);
    await insert("/* dirty-control */ ");
    await wait(()=>row("/* dirty-control */ mod journal;"),"dirty control");
    await stage("Rust unrelated dirty edit held");
    }
    const late=[];
    let sample=0;
    // This observer never sends input. The existing waits and 7500 ms gate remain independent.
    const editor=(await runtime.ready).documents.editor;
    const snapshot=file=>editor.snapshot(root.replace(/[\\/]$/,"")+"/src/"+file);
    const source=()=>snapshot("turn_changes.rs");
    const destination=()=>snapshot("session_layout.rs");
    const version=d=>d && d.docId+"/"+d.bufferVersion;
    const option=key=>all('.aaw-assistance [role="option"]').find(
      el=>el.firstElementChild?.textContent===key && el.textContent.includes("SessionIdentity::#field::"+key));
    const viewOf=el=>el && EditorView.findFromDOM(el.closest(".cm-editor") || el);
    const hittable=(el,x,y)=>el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
      !el.closest('[inert],[aria-disabled="true"],:disabled') && el.contains(document.elementFromPoint(x,y));
    function observe(kind,key,line,original) {
      const completion=kind==="completion", prior=source();
      const text=completion?original.replace("owner."+key,"owner."):original;
      const targetLine=key==="project"?29:30;
      const expected=key==="project"?"pub project: String,":"pub session_id: Option<String>,";
      const view=viewOf(document.activeElement);
      if(!prior || !view?.hasFocus || view.state.doc.toString()!==prior.text ||
          view.state.doc.line(line).text!==original || document.visibilityState!=="visible" ||
          (completion && option(key))) throw Error("invalid observation source");
      const event=completion?"beforeinput":"keydown";
      let start, first, frame, result, error;
      const check=()=>{
        const doc=source();
        if(!doc || doc.docId!==prior.docId ||
            doc.bufferVersion!==prior.bufferVersion+Number(completion) || doc.conflict) return;
        if(completion) {
          const el=option(key);
          if(!el || !view.hasFocus || view.state.doc.line(line).text!==text ||
              view.state.doc.toString()!==doc.text || !el.onclick) return;
          const r=el.getBoundingClientRect();
          if(r.width && r.height && hittable(el,r.left+r.width/2,r.top+r.height/2)) return [el,doc];
        } else {
          const dest=destination();
          if(!dest || dest.conflict || dest.savedVersion!==dest.bufferVersion) return;
          const el=lines().find(x=>x.textContent.trim()===expected);
          const cm=viewOf(el);
          if(!cm || !cm.contentDOM.isContentEditable || cm.state.doc.toString()!==dest.text || cm.state.doc.lines<targetLine) return;
          const l=cm.state.doc.line(targetLine);
          if(l.text.trim()!==expected || cm.state.doc.lineAt(cm.state.selection.main.head).number!==targetLine) return;
          const r=cm.coordsAtPos(l.from+l.text.indexOf(key)+1);
          if(r && hittable(el,r.left,(r.top+r.bottom)/2)) return [el,dest];
        }
      };
      const tick=()=>{
        try {
          if(performance.now()-start>30000 || document.visibilityState!=="visible") throw Error("frame deadline or hidden");
          const hit=check(), now=performance.now();
          if(hit && first?.el===hit[0] && first.id===version(hit[1])) {
            result={first:first.at-start,confirmed:now-start,version:hit[1].bufferVersion};
            return;
          }
          first=hit && {el:hit[0],id:version(hit[1]),at:now};
          frame=window.requestAnimationFrame(tick);
        } catch(e) { error=e; }
      };
      pendingClock=e=>{
        if(e.type!==event || !e.isTrusted || !view.contentDOM.contains(e.target)) return;
        if(completion ? e.data!=="." : !(e.ctrlKey && e.code==="KeyB" && !e.repeat)) return;
        if(start!==undefined || version(source())!==version(prior) || !(e.timeStamp>0 && e.timeStamp<=performance.now()+1)) {
          error=Error("invalid event clock"); return;
        }
        start=e.timeStamp;
        trace={start,items:[],marks:[]};
        frame=window.requestAnimationFrame(tick);
      };
      return async()=>{
        try {
          if(start===undefined) throw Error("missing trusted "+event);
          while(!result && !error) await new Promise(resolve=>window.requestAnimationFrame(resolve));
          if(error) {
            for(const mark of trace.marks) await stage("MISSED MARK "+JSON.stringify(mark));
            for(const c of trace.items) await stage("MISSED IPC "+JSON.stringify(c));
            await stage("MISSED visibility "+document.visibilityState);
            throw error;
          }
          const calls=trace.items.filter(c=>c.sent<=result.confirmed);
          if(calls.length>=96) throw Error("IPC trace overflow");
          const marks=trace.marks;
          trace=undefined;
          if(kind==="definition") for(let i=0;i<marks.length;i+=5) await stage("display-step "+JSON.stringify({sample,key,i,marks:marks.slice(i,i+5)}));
          await stage("event-frame "+JSON.stringify({sample,kind,key,event,base:prior.bufferVersion,...result}));
          for(const call of calls) await stage("ipc-frame "+JSON.stringify({sample,kind,key,...call}));
          if(result.confirmed>7500) late.push("event-frame "+kind+" "+key);
        } finally {
          pendingClock=undefined;
          window.cancelAnimationFrame(frame);
        }
      };
    }

    async function timed(test,label) {
      const start=performance.now();
      for(let i=0;i<300;i++){
        if(test()) {
          const ms=Math.round(performance.now()-start);
          await stage("timing "+label+" "+ms);
          if(ms>7500)late.push(label);
          return;
        }
        await sleep(100);
      }
      throw Error("no result after 30s "+label);
    }
    const rounds=warm?5:1;
    const originalSource=source().text;
    if(originalSource.includes("/* dirty-control */")!==(warm!=="clean"))throw Error("wrong control");
    for(sample=0;sample<rounds;sample++)
    for(const [line,key,target] of [[1005,"project","pub project: String"],[949,"session_id","pub session_id: Option<String>"]]){
      await go(line,0);
      const original=(await wait(()=>row("owner."+key),"owner")).textContent;
      const start=original.indexOf("owner."+key)+5;
      await go(line,start);
      for(let i=0;i<=key.length;i++) for (const type of ["rawKeyDown","keyUp"]) await input("dispatchKeyEvent",{type,key:"ArrowRight",code:"ArrowRight",windowsVirtualKeyCode:39,modifiers:8});
      await wait(()=>window.getSelection().toString()==="."+key,"field selection");
      const completionFrame=observe("completion",key,line,original);
      const startMs=performance.now();
      await insert(".");
      await wait(()=>row(key==="session_id"?"owner..as_deref()":"&owner.)"),"dot and suffix");
      const options=()=>all('.aaw-assistance [role="option"]');
      await timed(()=>options().some(el=>el.textContent.includes(key)),"completion "+key);
      await stage("completion ms "+Math.round(performance.now()-startMs));
      await completionFrame();
      await stage("dot "+line+" "+start+" "+options().map(x=>x.innerText).join("|").replace(/[\r\n]/g," ").slice(0,105));
      await click(()=>option(key),key);
      await wait(()=>lines().some(x=>x.textContent===original),"restored");
      await go(line,start+2);
      const definitionFrame=observe("definition",key,line,original);
      await press("b","KeyB",66,2);
      await timed(()=>row(target),"definition "+key);
      await definitionFrame();
      await stage("field definition "+key);
      if(source().text!==originalSource) throw Error("source not restored");
      if(!sample) await shot(key==="project"?9:8);
      if(key==="project" || sample+1<rounds) {
        await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"history back");
        await wait(()=>row("owner."+key),"returned");
      }
    }
    await stage("Rust journeys complete late="+late.join(","));
    // New request after both measured journeys, then interrupt via ordinary editor undo.
    await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"history back cancellation");
    await wait(()=>row("owner.session_id.as_deref()"),"cancel source");
    await go(949,0);
    const before=(await wait(()=>row("owner.session_id.as_deref()"),"cancel field")).textContent;
    await go(949,before.indexOf("owner.session_id")+5);
    for(let i=0;i<11;i++) for(const type of ["rawKeyDown","keyUp"])
      await input("dispatchKeyEvent",{type,key:"ArrowRight",code:"ArrowRight",windowsVirtualKeyCode:39,modifiers:8});
    await wait(()=>window.getSelection().toString()===".session_id","cancel selection");
    await stage("cancel probe start");
    await insert(".");
    await wait(()=>row("owner..as_deref()"),"cancel dot");
    await sleep(65);
    const t=performance.now();
    for(const type of ["rawKeyDown","keyUp"]) await input("dispatchKeyEvent",{type,key:"z",code:"KeyZ",windowsVirtualKeyCode:90,modifiers:2});
    await wait(()=>lines().some(x=>x.textContent===before),"cancel restored");
    await stage("cancel undo UI ms "+Math.round(performance.now()-t));
    await sleep(1700);
    if(!lines().some(x=>x.textContent===before)||all('.aaw-assistance [role="option"]').length) throw Error("stale suggestions after undo");
    await stage("cancel probe end");
    if(late.length)throw Error("exceeded 7500ms "+late.join(","));
    await stage("Rust fields passed trusted="+trusted,true);
  } catch (e) {
    await shot(19).catch(() => {});
    await stage(
      "FAIL " +
        String(e).slice(0, 52) +
        " buttons=" +
        all("button")
          .map((x) => x.ariaLabel || x.title || x.innerText)
          .join("|")
          .slice(0, 72),
      false,
    );
  }
}
