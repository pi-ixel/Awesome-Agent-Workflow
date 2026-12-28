/* global document, window, devicePixelRatio */
import { desktopManagedStorage } from "../../src/plugins/host/storage/storage.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";

import { pathKey } from "../../src/shared/panelPaths.ts";
import { navigationPreference as pref } from "../../src/shared/navigationPreference.ts";
import { codeOptions as options } from "../../src/shared/codeOptions.ts";
import { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
export async function run(mode, root, stage, sleep) {
  desktopManagedStorage.available = () => false;
  dialogHost.pickDirectory = () => Promise.resolve(root);
  await stage("shell starting");
    const record=[];
    window.addEventListener('keydown', ev=>{
      if(ev.isTrusted)record.push({code:ev.code,mask:2*ev.ctrlKey+8*ev.shiftKey+Number(ev.altKey),time:ev.timeStamp});
    },true);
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
  const panelActive=()=>{
    const key=pathKey(root+"/ruoyi-system");
    const rows=all('[role="treeitem"][data-file-tree-key]').filter(el=>el.dataset.fileTreeKey===key);
    if(rows.length!==1)return false;
    const row=rows[0], rect=row.getBoundingClientRect();
    const at=document.elementFromPoint(rect.left+rect.width/2, rect.top+rect.height/2);
    return !row.closest("[inert],[hidden]") && !!at && row.contains(at) &&
      row.checkVisibility({ checkOpacity:true, checkVisibilityCSS:true }) &&
      row.getAttribute("aria-expanded")!==null;
  };
  async function openProject() {
    const project=await wait(()=>text("fixture"),"paired project name");
    let hover=null, clicked=false;
    const capture=event=>{ if(event.isTrusted)hover=[event.clientX,event.clientY]; };
    window.addEventListener("pointermove",capture,true);
    try {
      const [x,y]=await move(project);
      if(!hover || Math.abs(x-hover[0])>1 || Math.abs(y-hover[1])>1)throw Error("untrusted project hover");
    } finally { window.removeEventListener("pointermove",capture,true); }
    const browse=await wait(()=>btn("浏览项目文件"),"project browse");
    browse.addEventListener("pointerdown",event=>{clicked=event.isTrusted;},{capture:true,once:true});
    await click(()=>browse,"浏览项目文件");
    if(!clicked)throw Error("untrusted project activation");
    await wait(panelActive,"selected visible project root and directory");
    await stage("CACHE selected "+mode+" hover=true browse=true visibleRoot=true");
  }
  async function traceState(where) {
    const {documents}=await runtime.ready;
    const grant=documents.navigationScope?.getSnapshot();
    const same=!!grant && pathKey(grant.root)===pathKey(root);
    const s=options.read();
    await stage("CACHE state "+mode+" "+where+" pref="+pref.read()+" scope="+pref.scope()+
      " root="+(same?"same":grant?"other":"absent")+" allowed="+String(s.status?.allowed)+
      " busy="+s.busy+" error="+!!s.error);
    if(grant&&!same)throw Error("wrong project binding");
  }
  try {

    if (mode==="cold") {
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

    } else {
      await wait(() => btn("设置") && text("fixture"),"restored project");
      await traceState("before-select");
      await openProject();
      await traceState("selected");
      await button("设置");
    }
    await file("代码智能");
    const master=()=>document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    const cache=()=>document.querySelector('input[aria-label="在本机保存索引"]');
    const scope=()=>document.body.innerText.includes("当前工作区已授权");
    const persisted=["warm","equal","one","revoke"].includes(mode);
    const on=mode!=="off";
    const durable=on && mode!=="memory";
    await wait(()=>!master()?.disabled && cache() && options.read().status?.supported, "verified native status");
    if (master().checked!==persisted || cache().checked || options.read().status.allowed) throw Error("prior permission or preference mismatch");
    await stage("CACHE initial "+mode+" master="+master().checked+" disk="+cache().checked);
    const switchTrack=async(op,label,choice)=>{
      const track=await wait(()=>op()?.closest("label")?.querySelector(".ink-switch-track"),"track "+label);
      let box=track.parentElement;
      while(box && !(box.scrollHeight>box.clientHeight+2 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box=box.parentElement;
      for(let attempt=0;attempt<7;attempt++){
        const r=track.getBoundingClientRect();
        if(track.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))break;
        if(!box || attempt===6)throw Error("hidden settings "+label);
        const b=box.getBoundingClientRect();
        await input("dispatchMouseEvent",{type:"mouseWheel",x:b.left+b.width/2,y:b.top+b.height/2,deltaX:0,deltaY:Math.round(r.top-b.top-b.height/2)});
        await sleep(350);
      }
      if(choice)await stage("CACHE consent "+choice);
      await clickTrack(op,label);
    };
    await traceState("before-consent");
    await stage("CACHE require master only; reject all secondary prompts");
    await switchTrack(master,"enable navigation");
    await traceState("after-consent");
    if(cache())throw Error("separate storage consent is still exposed");
    await wait(()=>scope()===on && master().checked===on && cache().checked===durable &&
      options.read().status?.allowed===durable && !options.read().busy,"scope and storage").catch(async e=>{await traceState("timeout");throw e;});
    await traceState("verified");
    await stage("CACHE authorized "+mode+" workspace="+scope()+" disk="+cache().checked);
    await shot(16);
    const status=async(label)=>{
      if(!await options.run("status"))throw Error("no native status");
      const {allowed,supported,loaded,files,parses,stats,used,quotaFailed}=options.read().status;
      await stage("CACHE counters "+JSON.stringify({mode,label,allowed,supported,loaded,files,parses,stats,used,quotaFailed}));
      return options.read().status;
    };
    await button("关闭设置");
    if (mode==="cold") await openProject();
    else await wait(panelActive,"still on paired project panel");
    const started = performance.now();
    const mark = async (label) => stage("measure " + label + " " + Math.round(performance.now()-started));
    const until = async (ms) => {
      const left = ms - (performance.now() - started);
      if (left < 0) throw Error("missed matched action deadline " + ms);
      await sleep(left);
    };
    await mark("panel");

    const {documents}=await runtime.ready;
    const check=(ok,why)=>{if(!ok)throw Error(why)};
    const snap=path=>documents.editor.snapshot(root.replace(/[\\/]$/,"")+"/"+path);
    const cm=()=> {
      const el=all(".cm-content[aria-label='文件源码']").find(n=>!n.closest("[hidden],[inert]"));
      return el && EditorView.findFromDOM(el);
    };
    const visible=(path,line,part)=>{
      const e=cm(), doc=snap(path);
      if(!doc || doc.conflict || !e || !e.contentDOM.isContentEditable ||
         doc.text!==e.state.doc.toString() || e.state.doc.lines<line) return false;
      const loc=e.state.doc.line(line);
      const i=loc.text.indexOf(part);
      if(i<0) return false;
      const box=e.coordsAtPos(loc.from+i+1);
      const next=e.coordsAtPos(loc.from+i+2);
      return box && next && e.contentDOM.contains(document.elementFromPoint((box.left+next.left)/2,(box.top+box.bottom)/2));
    };
    const at=(path,line,part)=>{
      if(!visible(path,line,part))return;
      const {doc,selection}=cm().state;
      const loc=doc.lineAt(selection.main.from);
      return loc.number===line && selection.main.from-loc.from+1;
    };
    const row = (fragment) => lines().find(el => el.innerText.includes(fragment));
    const dest="ruoyi-system/src/main/java/com/ruoyi/system/service/ISysUserService.java";
    const rel=(el)=>(el.dataset.hint||"").replaceAll("\\","/").replace(/^\.\//,"").replace(/\/$/,"");
    const treeItem = (target) => all('[role="treeitem"]').find(el => {
      const path=rel(el);
      return target==="folders" ? (path && dest.startsWith(path+"/") && el.getAttribute("aria-expanded")==="false") : path===(target.includes("/")?target:dest);
    });
    const treeClick = async (target) => {
      for (let i=0;i<16;i++) {
        const el=treeItem(target);
        const tree=all('[role="treeitem"]')[0];
        if (!tree) {await sleep(120); continue;}
        let container=tree.parentElement;
        while(container && container.scrollHeight<=container.clientHeight+2) container=container.parentElement;
        const bounds = (container || tree.parentElement).getBoundingClientRect();
        if (el) {
          const r=el.getBoundingClientRect();
          const hit=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
          if (hit && el.contains(hit)) {
            const label=el.innerText.trim().split("\n")[0].trim();
            await click(() => treeItem(target), "tree "+label);
            return label;
          }
        }
        if(i>2 && container) {
          const y=el && el.getBoundingClientRect().top<bounds.top ? -1 : 1;
          await input("dispatchMouseEvent",{type:"mouseWheel",x:bounds.left+bounds.width/2,
            y:bounds.top+bounds.height/2,deltaX:0,deltaY:y*145});
        }
        await sleep(200);
      }
      await stage("tree miss "+target+" "+all('[role="treeitem"]').map(el=>rel(el)+" "+el.ariaExpanded).join("|").replace(/[\r\n]+/g," ").slice(0,300));
      throw Error("tree missing "+target);
    };
    await until(3500);
    for(let i=0;i<10;i++) {
      await sleep(150);
      if(treeItem("file")) break;
      if(!treeItem("folders") && all('[role="treeitem"]').some(el=>rel(el).endsWith("/system/service") && el.getAttribute("aria-expanded")==="true")) break;
      await treeClick("folders");
    }
    await until(11500);
    await mark("cold");
    await treeClick("ISysUserService.java");
    await wait(() => row("public interface ISysUserService"), "source editor");
    await stage("public source loaded");
    await mark('source-loaded');
    const pane = () => all(".cm-scroller[data-code-scroll]")[0];
    const point = () => row("selectUserById(Long userId);");
    for (let k=0;k<16;k++) {
      const el = point();
      const p = pane().getBoundingClientRect();
      const offset = el ? el.getBoundingClientRect().top - p.top - p.height/2 : p.height*0.7;
      if (el && Math.abs(offset) <= p.height*0.34) break;
      await input("dispatchMouseEvent",{type:"mouseWheel",x:p.left+p.width*0.6,y:p.top+p.height*0.5,deltaX:0,deltaY:Math.round(offset)});
      await sleep(430);
    }
    await wait(point,"selectUserById declaration");

    const sourceLine=["one","revoke","off","memory","again"].includes(mode)?53:52;
    const targetLine=["cold","warm"].includes(mode)?127:128;
    const target=dest.slice(0,dest.lastIndexOf("/"))+"/impl/SysUserServiceImpl.java";
    const arrow=()=>all('[data-code-gutter-line="'+sourceLine+'"] button.code-relation').find(el=>el.ariaLabel?.startsWith("转到实现 "));
    await until(24000);
    await mark("steady");
    const steady=await status("steady");
    check(visible(dest,sourceLine,"selectUserById(Long userId);"),"wrong declaration");
    check(!!arrow()===on,"wrong arrow availability");
    check(steady.allowed===durable && !steady.quotaFailed && steady.supported,"unexpected ledger status");
    await until(30000);
    await mark("navigation-start");
    if(on){
      await click(arrow,"public implementation arrow");
      await wait(()=>at(target,targetLine,"selectUserById(Long userId)") && row("return userMapper.selectUserById(userId);"),"correct implementation");
      await mark("implementation");
      await stage("CACHE navigation "+mode+" L"+sourceLine+" -> L"+targetLine);
      await sleep(1100);
      await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"history back");
      await wait(()=>visible(dest,sourceLine,"selectUserById(Long userId);")&&arrow(),"back at declaration");
    }
    await until(38000);
    await mark("settled");
    await status("settled");
    await shot(9);
    if(mode==="revoke" || mode==="memory"){
      await button("设置");await file("代码智能");
      await wait(()=>master()?.checked && !master().disabled && options.read().status?.allowed===durable,"scope before revoke");
      if(mode==="revoke"){
        await switchTrack(cache,"revoke storage");
        await wait(()=>options.read().status?.allowed===false && !cache().checked && master().checked,"cache revoked");
        await status("revoked");
      }
      await switchTrack(master,"disable master");
      await wait(()=>!master().checked && !scope() && !options.read().busy,"permission gone");
      await button("关闭设置");
      await wait(()=>point() && !arrow(),"no arrow");
      await mark("disabled");
      await status("disabled");
    }
    if(!on)check(!arrow() && !all(".code-relation").length,"unexpected arrow");
    for(let i=0;i<4;i++){
      const closer=()=>all('[data-side-pane-tab-id][aria-selected="true"] button[aria-label^="关闭 "]')[0];
      if(!closer())break;
      await click(closer,"close clean tab");
    }
    if(btn("关闭右栏")) await button("关闭右栏");
    await sleep(900);
    await stage("CACHE phase "+mode+" passed trusted="+trusted,true);
  } catch(e) {
    await shot(19).catch(()=>{});
    await stage("FAIL "+String(e).replace(/[\r\n]+/g," ").slice(0,110),false);
  }
}
