import { indexProgress as qIndex } from "../../src/shared/indexProgress.ts";
/* global document, window, devicePixelRatio */
import { dragQuote } from "./drag-quote.js";
import { rebindCarets } from "./rebind.js";
import { verifyConflict } from "./conflict.js";
import { verifyToggle } from "./toggle.js";
import { doubleShift as pressDoubleShift, verifyTreeSearch } from "./tree-search.js";
import { checkFix } from "./fix.js";
import { checkArrowCenter } from "./center.js";
import { Context } from "cordis";
import { createComposerAgent } from "../../tests/visual/editorFakeAgent.ts";
import { desktopManagedStorage } from "../../src/plugins/host/storage/storage.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";

import { invoke } from "@tauri-apps/api/core";
export async function run(mode, root, stage, sleep) {
  desktopManagedStorage.available = () => false;
  const other=window.I1.twin;
  let pick=root;
  dialogHost.pickDirectory=()=>Promise.resolve(pick);
  let fsPort;
  const seen=new Map();
  await stage("shell starting");
  const counts = [];
  let rejectOnce = false;
  Context.prototype.provide = function (name, service) {

    if (name==="host") {
      Reflect.deleteProperty(Context.prototype,"provide");
      if(root.includes("workbench-gate-quote")){
      Object.assign(service, {
        trace: undefined,
        agentTools: undefined,
        sessionRecords: undefined,
        turnChanges: undefined,
        isNative: () => false,
        openDevelopmentAcpTransport: () => {
          void stage("in-memory transport");
          return Promise.resolve(createComposerAgent((n) => counts.push(n)));
        },
      });
    }
      fsPort=service.files;
      const read=fsPort.recovery.read;
      fsPort.recovery.read=async (workspace,path)=>{
        if(path.endsWith("Twin.java")){
          const key=path.replaceAll("\\","/").includes("/twin/")?"bravo":"alpha";
          seen.set(key,[workspace,path]);
        }
        return read(workspace,path);
      };
    }
    return this.reflect.provide(name, service);
  };
  // The workbench consumes handled shortcuts with stopImmediatePropagation.
  // Observe them first, without preventing or redispatching the event.
  let observeSearch;
  const observe = (event) => observeSearch?.(event);
  if (mode === "editor-on") {
    window.addEventListener("keydown", observe, true);
    window.addEventListener("keyup", observe, true);
  }
  startDesktopRuntime(undefined, installDesktopWorkbench, {
    createHostBackend() {
      const h = createDemoHost();
      h.addDir(root);h.addDir(other);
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
    const pane = el.closest(".cm-scroller") ??
      el.closest("#settings-panel-shortcuts")?.closest(".overflow-auto");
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
    if (label === "关闭查找")
      await stage("find close x=" + x + " dock=" + el.closest("[data-file-find]")?.clientWidth +
        " hit=" + hit?.tagName + " owned=" + el.contains(hit));
    if (!hit || ((pane || label === "保存文件" || label === "关闭查找") && !el.contains(hit)))
      throw Error("target not visible " + label);
    const n = trusted;
    if (label === "line12" || label === "gutter7") {
      await stage(
        "target " + label + " " + [x, y, window.innerWidth, window.innerHeight] +
          " hit=" + hit?.tagName + "." + String(hit?.className).slice(0, 55) +
          " row=" + (hit?.closest(".cm-line")?.dataset.fileLine ?? "-"),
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
  // CM virtualizes rows outside the viewport, so DOM order is not file order.
  const { EditorView } = await import("@codemirror/view");
  const editor = () => lines()[0] && EditorView.findFromDOM(lines()[0]);
  const fileRow = n => {
    const view = editor();
    if (view) return lines().find(el => view.state.doc.lineAt(view.posAtDOM(el)).number === n);
  };
  const insert = (text) => input("insertText", { text });
  try {
    if(root.includes("workbench-gate-draft")){
    const pickAction=async(name,label)=>{
      const rows=()=>all('[class~="group/project-row"]');
      const path=r=>r.querySelector('[aria-expanded][data-hint]')?.dataset.hint?.replaceAll("\\","/").split("/").pop();
      await stage("ROWS "+name+" "+JSON.stringify(rows().map(r=>[path(r),r.innerText.slice(0,30)])));
      const row=()=>rows().find(r=>path(r)===name||r.innerText.trim().split("\n")[0]===name);
      await move(await wait(row,"project "+name),26);
      const action=()=>row()?.querySelector('button[aria-label="'+label+'"]');
      await click(action,label+" "+name);
      await sleep(700);
    };
    const restored = mode === "reopen-off";
    const src = () => editor()?.state.doc.toString() || "";
    const dirty = () => all('[data-hint="修改尚未写入磁盘"]').length > 0;
    const base = label => "public class Twin {\n    String key = \""+label+"\";\n}\n";
    const draft = label => "//"+label+"草稿🙂\n"+base(label);
    const ref = () => btn("移除本次编辑器引用");
    const browse = async (label,expected) => {
      const name = label === "alpha" ? "fixture" : "twin";
      await pickAction(name,"浏览项目文件");
      await sleep(600);
      await click(()=>all('[role="treeitem"][data-file-tree-key]').find(e=>e.textContent.includes("Twin.java")),"tree Twin");
      await sleep(550);
      await stage("OPEN "+label+" "+JSON.stringify(src().slice(0,100))+" dirty="+dirty()+" ref="+!!ref());
      await wait(()=>src()===expected,"content "+label);
    };
    const read = async (label,present=true) => {
      for(let i=0;i<40;i++){
        const args=seen.get(label);
        if(args) {
          const record=await fsPort.recovery.read(...args);
          if(!present&&!record)return;
          if(record){
            const v=JSON.parse(record.payload);
            if(present&&v.text===draft(label)&&v.base===base(label).replaceAll("\n","\r\n")&&v.bufferVersion>v.savedVersion){
              await stage("DRAFT "+label+" saved="+v.savedVersion+" buffer="+v.bufferVersion);return v;
            }
          }
        }
        await sleep(100);
      }
      throw Error("missing record "+label+" "+[...seen.keys()]);
    };
    const edit = async label=>{
      await click(()=>fileRow(2),"line two",22);
      await press("Home","Home",36,2);
      let ok=false;
      editor().contentDOM.addEventListener("beforeinput",e=>{ok=e.isTrusted},{capture:true,once:true});
      await insert("//"+label+"草稿🙂\n");
      await wait(()=>ok&&src()===draft(label)&&dirty(),"edit "+label);
      await read(label);
      await shot(label==="alpha"?6:7);
    };
    const add=async (place)=>{
      pick=place;
      if(place===root)await button("添加项目");
      else {
        await button("新建会话或添加项目");
        await click(()=>all('[role="tab"],button').find(e=>e.innerText.trim()==="新建项目"),"new project tab");
      }
      await button("添加文件夹");
      await button("创建项目");
      await sleep(800);
    };
    const closeCancel=async label=>{
      await button("关闭 文件");
      await wait(()=>btn("放弃修改"),"dirty close "+label);
      await button("取消");
      await wait(()=>src()===draft(label)&&dirty(),"cancel close "+label);
      await stage("CANCEL preserved "+label);
    };
    if(!restored){
      await wait(()=>all("input").length>=2,"identity");
      for(const [i,value] of ["离线测试","100001"].entries()){
        await click(()=>all("input")[i],"manual "+i);await insert(value);
      }
      await button("登录");await sleep(1100);
      await add(root);
      await button("设置");await click(()=>all('#settings-tab-editor[role="tab"]')[0],"代码智能");
      const toggle=()=>document.querySelector('input[aria-label="本地自动保存"]');
      await wait(toggle,"autosave");
      if(toggle().checked)await click(()=>toggle().closest("label"),"manual save");
      if(toggle().checked)throw Error("manual save not active");
      await button("关闭设置");
      await browse("alpha",base("alpha"));
      await edit("alpha");
      await closeCancel("alpha");
      await add(other);
      await browse("bravo",base("bravo"));
      await edit("bravo");
      await closeCancel("bravo");
      await read("alpha");await read("bravo");
      await stage("both records verified before exit");
    }else{
      await wait(()=>text("fixture")&&text("twin"),"two restored projects");
      await browse("bravo",draft("bravo"));
      await read("bravo");
      await wait(()=>dirty()&&!btn("保存文件")?.disabled,"dirty B");
      await button("保存文件");
      await wait(()=>src()===draft("bravo")&&btn("保存文件")?.disabled,"saved B");
      await read("bravo",false);
      await stage("bravo saved");
      await browse("alpha",draft("alpha"));
      await read("alpha");
      await closeCancel("alpha");
      await click(()=>fileRow(2),"line two",22);
      await press("Home","Home",36,2);
      await insert("temporary");
      await wait(()=>src()==="temporary"+draft("alpha"),"undo source");
      await press("z","KeyZ",90,2);
      await wait(()=>src()===draft("alpha")&&dirty(),"undo to restored A");
      await button("保存文件");
      await wait(()=>src()===draft("alpha")&&btn("保存文件")?.disabled,"saved A");
      await read("alpha",false);
      await stage("alpha saved after undo");
    }
    await shot(9);
    await stage(mode+" twin complete",true);
    return;}
    if(root.includes("workbench-gate-quote")){
    const restored = mode === "reopen-off";
    const src = () => editor()?.state.doc.toString() || "";
    const dirty = () => all('[data-hint="修改尚未写入磁盘"]').length > 0;
    const base = label => "public class Twin {\n    String key = \""+label+"\";\n}\n";
    const draft = label => "//"+label+"草稿🙂\n"+base(label);
    const ref = () => btn("移除本次编辑器引用");
    const pickAction=async(name,label)=>{
      const rows=()=>all('[class~="group/project-row"]');
      const path=r=>r.querySelector('[aria-expanded][data-hint]')?.dataset.hint?.replaceAll("\\","/").split("/").pop();
      await stage("ROWS "+name+" "+JSON.stringify(rows().map(r=>[path(r),r.innerText.slice(0,30)])));
      const row=()=>rows().find(r=>path(r)===name||r.innerText.trim().split("\n")[0]===name);
      await move(await wait(row,"project "+name),26);
      const action=()=>row()?.querySelector('button[aria-label="'+label+'"]');
      await click(action,label+" "+name);
      await sleep(700);
    };
    const browse = async (label,expected) => {
      const name = label === "alpha" ? "fixture" : "twin";
      await pickAction(name,"浏览项目文件");
      await sleep(600);
      await click(()=>all('[role="treeitem"][data-file-tree-key]').find(e=>e.textContent.includes("Twin.java")),"tree Twin");
      await sleep(550);
      await stage("OPEN "+label+" "+JSON.stringify(src().slice(0,100))+" dirty="+dirty()+" ref="+!!ref());
      await wait(()=>src()===expected,"content "+label);
    };
    const read = async (label,present=true) => {
      for(let i=0;i<40;i++){
        const args=seen.get(label);
        if(args) {
          const record=await fsPort.recovery.read(...args);
          if(!present&&!record)return;
          if(record){
            const v=JSON.parse(record.payload);
            if(present&&v.text===draft(label)&&v.base===base(label).replaceAll("\n","\r\n")&&v.bufferVersion>v.savedVersion){
              await stage("DRAFT "+label+" saved="+v.savedVersion+" buffer="+v.bufferVersion);return v;
            }
          }
        }
        await sleep(100);
      }
      throw Error("missing record "+label+" "+[...seen.keys()]);
    };
    const edit = async label=>{
      await click(()=>fileRow(2),"line two",22);
      await press("Home","Home",36,2);
      let ok=false;
      editor().contentDOM.addEventListener("beforeinput",e=>{ok=e.isTrusted},{capture:true,once:true});
      await insert("//"+label+"草稿🙂\n");
      await wait(()=>ok&&src()===draft(label)&&dirty(),"edit "+label);
      await read(label);
      await shot(label==="alpha"?6:7);
    };
    const add=async (place)=>{
      pick=place;
      if(place===root)await button("添加项目");
      else {
        await button("新建会话或添加项目");
        await click(()=>all('[role="tab"],button').find(e=>e.innerText.trim()==="新建项目"),"new project tab");
      }
      await button("添加文件夹");
      await button("创建项目");
      await sleep(800);
    };
    const closeCancel=async label=>{
      await button("关闭 文件");
      await wait(()=>btn("放弃修改"),"dirty close "+label);
      await button("取消");
      await wait(()=>src()===draft(label)&&dirty(),"cancel close "+label);
      await stage("CANCEL preserved "+label);
    };

    await wait(()=>all("input").length>=2,"identity");
    for(const [i,value] of ["离线测试","100001"].entries()){
      await click(()=>all("input")[i],"manual "+i);await insert(value);
    }
    await button("登录");await sleep(1100);
    const entry=()=>all('[aria-label="消息输入框"]')[0];
    const pickLine=async label=>{
      await click(()=>fileRow(2),"second line",34);
      await press("Home","Home",36);
      await press("End","End",35,8);
      const selected=()=>document.getSelection()?.toString().trim();
      await stage("selected "+selected());
      await wait(()=>selected()==='String key = "'+label+'";',"selection "+label);
      if(ref())throw Error("implicit ref");
      await press("Enter","Enter",13,2);
      await wait(ref,"ref "+label);
    };
    const send=async (prompt,reply)=>{
      await click(entry,"offline input");await insert(prompt);
      await button("发送");await sleep(1050);
      await stage("ACK "+reply+" got="+JSON.stringify(counts)+" err="+!!text("INVALID"));
      await wait(()=>text(reply)&&!ref()&&!entry()?.value,"payload "+reply);
    };
    for(const [name,place,label] of [["fixture",root,"alpha"],["twin",other,"bravo"]]){
      await add(place);
      await pickAction(name,"新建会话");
      await wait(entry,"entry "+label);
      if(ref()||entry().value)throw Error("crossed input");
      await browse(label,base(label));
      if(document.getSelection()?.toString().includes(label==="alpha"?"bravo":"alpha")||ref())throw Error("crossed selection");
      await pickLine(label);
      await send("解释"+label,"MATCH_"+label);
      await send("普通"+label,"PLAIN");
      await stage("QUOTE exact and clear "+label);
    }
    if(counts.join()!=="1,0,1,0")throw Error("bad counts "+counts);
    await shot(9);
    await stage(mode+" twin complete",true);
    return;}
    if(root.includes("workbench-gate-search")){
    const pickAction=async(name,label)=>{
      const rows=()=>all('[class~="group/project-row"]');
      const path=r=>r.querySelector('[aria-expanded][data-hint]')?.dataset.hint?.replaceAll("\\","/").split("/").pop();
      await stage("ROWS "+name+" "+JSON.stringify(rows().map(r=>[path(r),r.innerText.slice(0,30)])));
      const row=()=>rows().find(r=>path(r)===name||r.innerText.trim().split("\n")[0]===name);
      await move(await wait(row,"project "+name),26);
      const action=()=>row()?.querySelector('button[aria-label="'+label+'"]');
      await click(action,label+" "+name);
      await sleep(700);
    };
    await wait(()=>all("input").length>=2,"identity");
    for(const [i,value] of ["离线测试","100001"].entries()){
      await click(()=>all("input")[i],"manual "+i);await insert(value);
    }
    await button("登录");await sleep(1100);
    const add=async place=>{
      pick=place;
      if(place===root)await button("添加项目");
      else {
        await button("新建会话或添加项目");
        await click(()=>all('[role="tab"],button').find(e=>e.innerText.trim()==="新建项目"),"new project tab");
      }await button("添加文件夹");await button("创建项目");await sleep(850);
    };
    const master=()=>document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    const authorize=async()=>{
      await button("设置");await click(()=>all('#settings-tab-editor[role="tab"]')[0],"代码智能");
      await wait(()=>master()&&!master().disabled,"master");
      if(!master().checked)await clickTrack(master,"enable navigation");
      await wait(()=>master().checked&&document.body.innerText.includes("当前工作区已授权"),"authorized");
      await button("关闭设置");await sleep(550);
    };
    const dialog='[role="dialog"][aria-label="全局搜索"] ';
    const field=()=>all(dialog+'input[aria-label="全局搜索"]')[0];
    const hits=()=>all(dialog+'[role="option"]:not(:disabled)');
    const tree=()=>all('input[aria-label="搜索文件"]')[0];
    const browse=async name=>{
      await pickAction(name,"浏览项目文件");await sleep(600);
      await click(tree,"tree focus");
    };
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const escape=async()=>{
      await press("Escape","Escape",27);await wait(()=>!field(),"cancel");
    };


    const arm=root.split("workbench-gate-search-")[1].split(/[\\/]/)[0];
    const tick=()=>performance.now(),idx=()=>qIndex.read()?.data,phase=()=>idx()?.phase||"unknown";
    const key=async(key,code,windowsVirtualKeyCode,modifiers=0)=>{for(const type of ["rawKeyDown","keyUp"])await input("dispatchKeyEvent",{type,key,code,windowsVirtualKeyCode,modifiers})};
    const isText=arm==="text";
    const box=()=>isText?all('[aria-label="搜索内容"]')[0]:field();
    const options=()=>isText?all('[aria-label="匹配行"] [role="option"]'):hits();
    const open=async()=>{
      if(isText)await key("f","KeyF",70,10);else await pressDoubleShift(input,sleep);
      await wait(()=>box()&&document.activeElement===box(),"open "+arm);
      if(!isText)await click(()=>all(dialog+"button").find(x=>x.innerText.trim()===(arm==="file"?"文件":"符号")&&!x.disabled),"tab "+arm);
      await wait(()=>document.activeElement===box(),"focus");
    };
    const clear=async()=>{
      if(box().value){await key("a","KeyA",65,2);await key("Backspace","Backspace",8)}
      for(let i=0;i<60;i++){await frame();if(!box().value&&!(isText?window.__text:window.__screen)?.query)return}
      throw Error("clear")
    };
    const close=async()=>{await key("Escape","Escape",27);await wait(()=>!box(),"closed");};
    const norm=x=>x.replaceAll("\\","/").toLowerCase();
    let passed=true;
    for(const [place,name,symbol,ext,phrase,tag] of [[root,"fixture","ISysUserService",".java","public interface ISysUserService","alpha"],[other,"twin","GlobalSearch",".tsx","export function GlobalSearch(","bravo"]]){
      await add(place);await authorize();await browse(name);
      await stage("BEGIN "+name+" "+JSON.stringify(idx()));
      let q=isText?phrase:arm==="file"?symbol+ext:symbol;
      const expected=symbol+ext;
      await open();
      for(let n=0;n<=(arm==='symbol'?200:100);n++){
        if(n===1){
          const until=tick()+25000;while(tick()<until&&phase()!=="ready"&& !["failed","partial"].includes(phase()))await sleep(200);
          await stage("INDEX "+name+" "+JSON.stringify(idx()));
        }
        if(n>100)q=n%2?symbol.toLowerCase():symbol;
        await clear();
        if(options().some(e=>e.textContent.includes(expected))){
          await insert("zzq106nomatch");await wait(()=>!options().some(e=>e.textContent.includes(expected)),"recent");await key("a","KeyA",65,2);
        }
        window.__steps=[];window.__last=null;
        let t,ph,first,final,count,status,hit;
        box().addEventListener("beforeinput",e=>{if(e.isTrusted&&e.data===q){t=tick();ph=phase()}},{once:true});
        await insert(q);if(!t)throw Error("untrusted");
        while(tick()-t<20000){
          await frame();
          const snap=isText?window.__text:window.__screen;
          if(snap?.query!==q)continue;
          const rows=options();
          hit=rows.find(x=>x.getAttribute("aria-selected")==="true"&&(isText?x.title:x.textContent).includes(expected));
          if(hit&&!first){
            const r=hit.getBoundingClientRect();
            if(hit.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&hit.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))first=tick();
          }
          const done=isText?snap.done:arm==="symbol"?window.__last?.query===q&&!snap.pending&&window.__last.n>=snap.n:!snap.pending&&snap.n>0;
          if(first&&done){
            final=tick();count=rows.length;
            status=isText?!snap.partial&&!snap.more:arm==="symbol"?snap.complete&&(!snap.total||snap.total===snap.n):!snap.notice;
            if(snap.paths.some(x=>!norm(x).startsWith(norm(place)+"/")))throw Error("foreign "+snap.paths[0]+" vs "+place);
            break;
          }
        }
        const us=v=>v?Math.round((v-t)*1000):null;
        await stage("Q11 "+JSON.stringify([name,arm,n,ph,phase(),us(first),us(final),count,status,window.__steps.slice(0,4).map(([k,a,b,c,shared])=>[k,us(a),us(b),c,shared]),us(window.__last?.t),n===0?"first":n<=100?"repeat":"changed",q,window.__screen?.complete,window.__screen?.total]));
        if(!final){const snap=isText?window.__text:window.__screen;await stage("MISS "+JSON.stringify([snap?.query,snap?.n,snap?.paths?.[0],options()[0]?.title,options()[0]?.textContent?.slice(0,75),window.__last]).slice(0,400));passed=false;break}
      }
      await clear();await insert(q.slice(0,5));await close();await sleep(600);if(box())throw Error("stale");
      await stage("CANCEL "+name);
      if(arm==="file"){
        await open();await clear();await insert("Twin.java");
        const el=await wait(()=>hits().find(e=>e.textContent.includes("Twin.java")),"same name");
        const path=window.__screen.paths[hits().indexOf(el)];
        if(norm(path)!==norm(place+"/Twin.java"))throw Error("wrong target "+path);
        seen.clear();const [x,y]=await move(el);
        for(const clickCount of [1,2])for(const type of ["mousePressed","mouseReleased"])await input("dispatchMouseEvent",{type,x,y,button:"left",buttons:type==="mousePressed"?1:0,clickCount});
        await wait(()=>!box()&&editor()?.state.doc.toString().includes('"'+tag+'"'),"exact "+tag);
        if(norm(seen.get(tag)?.[1]||"")!==norm(path))throw Error("read path "+seen.get(tag)?.[1]);
        await stage("PATH "+path+" "+tag);
      }
    }
    await shot(9);
    if(!passed)throw Error("search misses");
    await stage(mode+" twin complete",true);
    return;}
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
