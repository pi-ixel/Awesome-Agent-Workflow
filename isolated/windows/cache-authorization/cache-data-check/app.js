import { indexProgress } from "../../src/shared/indexProgress.ts";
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
  const phases=[];
  indexProgress.subscribe(()=>{
    const p=indexProgress.read()?.data;
    if(!p)return;
    const sample={mode,catalogEpoch:p.catalogEpoch,mapperCandidates:p.mapperCandidates,databaseBytes:p.databaseBytes,phase:p.phase,planned:p.planned,analyzed:p.analyzed,indexed:p.indexed,elapsedMs:p.elapsedMs};
    phases.push(sample);
    void stage("CACHE progress "+JSON.stringify(sample));
  });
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
    const scope=()=>document.body.innerText.includes("当前工作区已授权");
    const persisted=!["cold","off","again"].includes(mode);
    const on=mode!=="off";
    const indexStatus=()=>document.querySelector('[role="status"][aria-label="本地索引状态"]');
    await wait(()=>master()?.disabled===false && !options.read().busy && (!persisted || options.read().status?.supported), "verified native status");
    if(master().checked!==persisted || document.querySelector('[aria-label="在本机保存索引"]') ||
       document.body.innerText.includes("仅用内存")) throw Error("old disk control or preference mismatch");
    await stage("CACHE initial "+mode+" master="+master().checked);
    const scrollTo=async(op,label)=>{
      let track=await wait(op,label);
      let box=track.parentElement;
      while(box && !(box.scrollHeight>box.clientHeight+2 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box=box.parentElement;
      for(let attempt=0;attempt<7;attempt++){
        track=await wait(op,label);
        const r=track.getBoundingClientRect();
        if(track.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))return;
        if(!box || attempt===6)throw Error("hidden settings "+label);
        const b=box.getBoundingClientRect();
        await input("dispatchMouseEvent",{type:"mouseWheel",x:b.left+b.width/2,y:b.top+b.height/2,deltaX:0,deltaY:Math.round(r.top-b.top-b.height/2)});
        await sleep(350);
      }
    };
    const switchTrack=async(label)=>{
      await scrollTo(()=>master()?.closest("label")?.querySelector(".ink-switch-track"),label);
      await clickTrack(master,label);
    };
    await traceState("before-master");
    if(on&&!persisted)await switchTrack("enable master");
    await wait(()=>scope()===on && master().checked===on && !options.read().busy,"scope and master")
      .catch(async e=>{await traceState("timeout");throw e;});
    const status=async(label)=>{
      const active=master()?.checked??on;
      if(active && !await options.run("status"))throw Error("no native status");
      const detail=active?options.read().status:await invoke("code_navigation",{input:{op:"settings",action:"status"}});
      const {allowed,supported,loaded,files,parses,stats,used,quotaFailed,persistent,storageError,mask,indexPath}=detail;
      if(!supported || quotaFailed || storageError || typeof persistent!=="boolean")throw Error("native storage failure");
      const hasPath=!!indexPath;
      await stage("CACHE counters "+JSON.stringify({mode,label,allowed,supported,loaded,files,parses,stats,used,quotaFailed,persistent,hasPath,mask}));
      return detail;
    };
    const phase=()=>document.querySelector("[role=status][aria-label='后台索引进度']");
    if(on){
      const waitStart=performance.now();
      while(performance.now()-waitStart<70000){
        const progress=indexProgress.read();
        if(progress?.issue)throw Error("progress fetch failed");
        if(progress?.data && !["indexing","scanning"].includes(progress.data.phase))break;
        await sleep(120);
      }
      const p=indexProgress.read()?.data;
      if(!p || p.phase!=="partial" || p.error || !Number.isSafeInteger(p.planned) || !p.planned ||
         p.indexed!==p.planned || p.analyzed!==p.planned || !Number.isSafeInteger(p.elapsedMs) || p.elapsedMs<0)
        throw Error("incomplete real background indexing "+(p?.phase??"none"));
      if(!Number.isSafeInteger(p.mapperCandidates)||p.mapperCandidates<1||!Number.isSafeInteger(p.databaseBytes)||!p.databaseBytes)throw Error("missing XML or byte detail");
      const label="索引覆盖不完整 · 另有 "+p.mapperCandidates+" 个 XML 候选按需查询 · 已分析 "+p.analyzed+"/"+p.planned+" 份，可复用 "+p.indexed+" 份 · "+(p.elapsedMs/1000).toFixed(1)+" 秒 · 索引库 "+(p.databaseBytes/1e6).toFixed(2)+" MB";
      await wait(()=>phase()?.textContent===label,"correct completed background counts");
      await scrollTo(phase,"progress");
      const g=(await runtime.ready).documents.navigationScope.getSnapshot();
      if(!g?.id||pathKey(g.root)!==pathKey(root))throw Error("wrong progress project");
      const direct=await invoke("code_navigation",{input:{op:"indexStatus",root:g.root,session:g.id}});
      if(["phase","planned","analyzed","indexed","mapperCandidates","databaseBytes"].some(k=>p[k]!==direct[k]))throw Error("UI/host disagreement");
      if(document.querySelector(".cm-editor"))throw Error("source opened prematurely");
      await stage("CACHE background partial "+JSON.stringify({mode,planned:p.planned,analyzed:p.analyzed,indexed:p.indexed,elapsedMs:p.elapsedMs,samples:phases.length}));
      await shot(15);
    } else if(indexProgress.read() || phase())throw Error("unexpected background task while off");
    if(mode==="watch"){
      const g=(await runtime.ready).documents.navigationScope.getSnapshot();
      if(!g?.id || pathKey(g.root)!==pathKey(root))throw Error("missing watch grant");
      for(const count of [267,266]){
        const offset=phases.length;
        await stage("CACHE watcher request "+count);
        await wait(()=>phases.slice(offset).some(p=>p.phase==="invalidated"),"watcher event "+count);
        const q=await wait(()=>{
          const v=indexProgress.read()?.data;
          return v?.phase==="partial" && v.planned===count && v;
        },"updated inventory "+count);
        const report=await invoke("code_navigation",{input:{op:"indexStatus",root:g.root,session:g.id}});
        if(q.analyzed!==count || q.indexed!==count || q.mapperCandidates!==20 || !q.databaseBytes ||
           !["phase","planned","indexed","analyzed","mapperCandidates","databaseBytes"].every(k=>q[k]===report[k]))throw Error("watch progress mismatch");
        await wait(()=>phase()?.textContent.includes("已分析 "+count+"/"+count+" 份，可复用 "+count+" 份"),"updated progress UI");
        await stage("CACHE watcher confirmed "+count+" bytes="+q.databaseBytes);
      }
    }
    const initial=await status("initial");
    if(initial.mask!==(on?15:0) || (!on && (initial.allowed||initial.loaded||initial.persistent)) || (!initial.allowed || initial.persistent || initial.loaded)) throw Error("wrong native permissions");
    if(on)await wait(()=>indexStatus()?.textContent.includes("已启用"),"automatic index status");
    await traceState("verified");
    await stage("CACHE authorized "+mode+" workspace="+scope()+" disk="+initial.allowed);
    await shot(16);
    await button("关闭设置");
    if(mode!=="front"){
      if(document.querySelector(".cm-editor"))throw Error("unexpected editor");
      await shot(9);
      await stage("CACHE no file opened");
      return stage("CACHE phase "+mode+" passed trusted="+trusted,true);
    }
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

    const sourceLine=52;
    const targetLine=127;
    const target=dest.slice(0,dest.lastIndexOf("/"))+"/impl/SysUserServiceImpl.java";
    const arrow=()=>all('[data-code-gutter-line="'+sourceLine+'"] button.code-relation').find(el=>el.ariaLabel?.startsWith("转到实现 "));
    await until(24000);
    await mark("steady");
    const steady=await status("steady");
    check(visible(dest,sourceLine,"selectUserById(Long userId);"),"wrong declaration");
    check(!!arrow()===on,"wrong arrow availability");
    check(steady.allowed===on && steady.persistent===on && !steady.quotaFailed && steady.supported,"unexpected ledger status");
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
    const stable=async(label)=>{
      for(let i=0;i<220;i++){
        const state=indexProgress.read();
        if(state?.issue || state?.data?.phase==="failed")throw Error("failed progress "+label);
        if(state?.data?.phase==="partial"){
          const p=state.data;
          check(p.planned===266 && p.mapperCandidates>0 && p.databaseBytes>0,"invalid background snapshot");
          return p;
        }
        await sleep(100);
      }
      throw Error("background did not resume "+label);
    };
    const baseline=await stable("catalog");
    const metrics=["phase","catalogEpoch","planned","mapperCandidates","analyzed","indexed","elapsedMs","databaseBytes"];
    check(baseline.catalogEpoch>0 && baseline.indexed===266 && baseline.mapperCandidates===20,"invalid catalog");
    await stage("CACHE drafts begin");
    const recover=async(label,previous)=>{
      // Observe across the 750 ms rescan debounce. No trigger, retry or fabricated progress.
      await sleep(1100);
      const direct=await invoke("code_navigation",{input:{op:"indexStatus",root:g.root,session:g.id}});
      const data=indexProgress.read()?.data;
      const trail=phases.slice(previous);
      await stage("CACHE unchanged "+label+" "+JSON.stringify({phase:direct.phase,catalogEpoch:direct.catalogEpoch,analyzed:direct.analyzed,indexed:direct.indexed,elapsedMs:direct.elapsedMs,databaseBytes:direct.databaseBytes,notifications:trail.length}));
      check(data && [direct,data,...trail].every(v=>metrics.every(k=>v[k]===baseline[k])),"saved catalog changed during "+label);
    };
    const g=documents.navigationScope.getSnapshot();
    check(g?.id && pathKey(g.root)===pathKey(root),"no active grant");
    const original=cm().state.doc.toString(), row52=cm().state.doc.line(sourceLine);
    const sel=()=>cm().state.selection.main;
    const where=()=>({line:cm().state.doc.lineAt(sel().head).number,col:sel().head-row52.from,width:row52.length,
        focused:cm().hasFocus,empty:sel().empty,wrap:cm().lineWrapping,model:snap(dest)?.text===cm().state.doc.toString()});
    const marker=row52.text.indexOf("selectUserById(Long userId);");
    check(marker>=0 && snap(dest).text===original,"wrong declaration/model");
    const end=row52.from+marker+"selectUserById(".length;
    const targetBox=cm().coordsAtPos(end,1);
    check(targetBox,"no parameter geometry");
    const tx=Math.round(targetBox.left),ty=Math.floor((targetBox.top+targetBox.bottom)/2);
    const validClick=()=>cm().contentDOM.contains(document.elementFromPoint(tx,ty))&&cm().posAtCoords({x:tx,y:ty})===end;
    check(validClick(),"parameter point not visible");
    let down=false;
    cm().contentDOM.addEventListener("pointerdown",ev=>{
      down=ev.isTrusted&&Math.abs(ev.clientX-tx)<=1&&Math.abs(ev.clientY-ty)<=1;
    },{capture:true,once:true});
    await mouse("mouseMoved",tx,ty);
    await sleep(100);
    check(validClick(),"parameter moved");
    await mouse("mousePressed",tx,ty);
    await mouse("mouseReleased",tx,ty);
    await sleep(240);
    await stage("CACHE pointer "+JSON.stringify({tx,ty,target:end-row52.from,trusted:down,...where()}));
    check(down&&cm().hasFocus&&sel().empty&&sel().head===end,"wrong parameter caret");
    await stable("before-edit");
    for(let iteration=1;iteration<=2;iteration++){
    const previous=phases.length;
    let trustedEdit=false;
    cm().contentDOM.addEventListener("beforeinput",ev=>{trustedEdit=ev.isTrusted && ev.data===" ";},{capture:true,once:true});
    check(cm().hasFocus && sel().empty && sel().head===end,"moved before edit");
    await insert(" ");
    const edited=original.slice(0,end)+" "+original.slice(end);
    await wait(()=>trustedEdit && cm().state.doc.toString()===edited && snap(dest).text===edited,"trusted local insertion");
    await stage("CACHE typed "+JSON.stringify({trustedEdit,target:end-row52.from+1,...where()}));
    check(cm().hasFocus && sel().empty && sel().head===end+1,"wrong actual input point");
    await recover("typed",previous);
    await status("typed-"+iteration);
    check(snap(dest).text===edited,"draft disappeared");
    const beforeUndo=phases.length, keyCount=record.length;
    await press("z","KeyZ",90,2);
    await wait(()=>record.slice(keyCount).some(e=>e.code==="KeyZ"&&e.mask===2)&&cm().state.doc.toString()===original&&snap(dest).text===original,"trusted exact undo");
    await stage("CACHE undone "+JSON.stringify(where()));
    await recover("undo",beforeUndo);
    await status("undo-"+iteration);
    await wait(()=>arrow()&&visible(dest,sourceLine,"selectUserById(Long userId);"),"restored implementation");
    }
    const beforeReplay=await status("post-calibration");
    await stage("CACHE calibration before replay "+JSON.stringify({persistent:beforeReplay.persistent,loaded:beforeReplay.loaded,used:beforeReplay.used}));
    const replayStart=performance.now();
    await stage("CACHE replay begin");
    let trustedReplay=false;
    const buttonTarget=arrow();
    buttonTarget.addEventListener("click",e=>{trustedReplay=e.isTrusted;},{capture:true,once:true});
    await click(()=>buttonTarget,"implementation after calibration");
    check(trustedReplay,"missing trusted arrow click");
    await stage("CACHE replay trusted");
    await wait(()=>at(target,targetLine,"selectUserById(Long userId)")&&row("return userMapper.selectUserById(userId);"),"correct warm destination after calibration");
    const targetMs=Math.round(performance.now()-replayStart);
    await stage("CACHE replay L52 -> L127 automationMs="+targetMs);
    await sleep(1100);
    await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"post-calibration history");
    await wait(()=>visible(dest,sourceLine,"selectUserById(Long userId);")&&arrow(),"calibration back at declaration");
    const hot=await status("replayed");
    check(hot.persistent && hot.loaded===1 && hot.used>0 && hot.parses[0]===0 && hot.stats[0]>0 && !hot.stats[1] && !hot.stats[2],"missing hot domain after navigation");
    const closable=()=>all('[data-side-pane-tab-id] button[aria-label^="关闭 "]').length;
    const released=new Set();
    const initialDocs=[dest,target].filter(p=>snap(p));
    check(initialDocs.includes(dest),"missing active editor");
    const registered=documents.navigationScope.getSnapshot();
    check(registered?.id && pathKey(registered.root)===pathKey(root),"missing grant before close");
    const watchStart=performance.now();
    const unsubscribe=documents.editor.subscribeDraft((path,doc)=>{
      if(!doc && initialDocs.some(p=>pathKey(path)===pathKey(root+"/"+p)))released.add(pathKey(path));
    });
    const sampleDomain=async(closed)=>{
      const start=performance.now();
      let streak=0,last="";
      do {
        const live=documents.navigationScope.getSnapshot();
        check(live?.id===registered.id && live.current(),"project changed before settings");
        const s=await invoke("code_navigation",{input:{op:"settings",action:"status",session:live.id}});
        check(s.allowed && s.mask===15 && !s.storageError && !s.quotaFailed,"unexpected scope before settings");
        const tabs=closable();
        const details={tabs,held:initialDocs.length,released:released.size,loaded:s.loaded,used:s.used,persistent:s.persistent};
        if(JSON.stringify(details)!==last){
          last=JSON.stringify(details);
          await stage("CACHE lifetime "+JSON.stringify({...details,elapsedMs:Math.round(performance.now()-watchStart)}));
        }
        const ok=closed ? !tabs && !snap(dest)&&!snap(target)&&released.size===initialDocs.length&&!cm()&&s.loaded===0&&s.used===0&&!s.persistent :
          !!tabs&&!!point()&&!!snap(dest)&&s.loaded===1&&s.persistent&&s.used>0;
        if(!closed && !ok)throw Error("retained domain unexpectedly absent");
        streak=ok?streak+1:0;
        if(streak>=(closed?4:18)){
          if(closed)unsubscribe();
          return;
        }
        await sleep(140);
      }while(performance.now()-start<9500);
      throw Error("missing stable document release before settings");
    };
    await sampleDomain(false);
    const openStatus=await status("pre-close");
    check(openStatus.persistent&&openStatus.loaded,"missing active domain before close");
    if(!on)check(!arrow() && !all(".code-relation").length,"unexpected arrow");
    for(let i=0;i<4;i++){
      const closer=()=>all('[data-side-pane-tab-id][aria-selected="true"] button[aria-label^="关闭 "]')[0];
      if(!closer())break;
      await click(closer,"close clean tab");
    }
    check(!document.querySelector(".cm-content[aria-label='文件源码']"),"active tab remains");
    await sampleDomain(true);
    await stable("released");
    const beforeSettings=await status("before-settings");
    check(!beforeSettings.loaded && !beforeSettings.persistent && beforeSettings.allowed,"expected released domain before settings");
    await button("设置");await file("代码智能");
    await wait(()=>master()?.checked && !master().disabled && !options.read().busy && options.read().status,"settings after close");
    const afterSettings=await status("settings-open");
    check(!afterSettings.loaded&&!afterSettings.persistent&&afterSettings.allowed,"settings changed released domain");
    await wait(()=>indexStatus()?.textContent==="已启用 · 索引覆盖不完整"&&document.querySelector('[aria-label="索引位置"]')?.textContent===afterSettings.indexPath,"closed view settings");
    const last=await stable("closed");
    await stage("CACHE final bytes "+last.databaseBytes);
    await button("关闭设置");
    if(btn("关闭右栏")) await button("关闭右栏");
    await sleep(900);
    await stage("CACHE phase "+mode+" passed trusted="+trusted,true);
  } catch(e) {
    await shot(19).catch(()=>{});
    await stage("FAIL "+String(e).replace(/[\r\n]+/g," ").slice(0,110),false);
  }
}
