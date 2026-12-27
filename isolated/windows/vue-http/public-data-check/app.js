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
    let pendingTrace=null;
    const priorOperations=Object.create(null);
    window.__aawIsolatedDefinitionProbe=(op,listed)=>{
      priorOperations[op]=(priorOperations[op]||0)+1;
      if(op!=="definition" || !pendingTrace)return;
      const turn={listed,send:performance.now()};
      pendingTrace.calls.push(turn);
      return (kind,line,character,last,correct)=>{
        Object.assign(turn,{recv:performance.now(),kind,line,character,last,correct});
      };
    };
    const record=[];
    window.addEventListener('keydown', ev=>{
      if(!ev.isTrusted)return;
      record.push({code:ev.code,mask:2*ev.ctrlKey+8*ev.shiftKey+Number(ev.altKey),time:ev.timeStamp});
      // This listener predates the shortcut registry. A later listener on the
      // same Window cannot observe commands that stop immediate propagation.
      if(pendingTrace && ev.code==="KeyB" && ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.repeat){
        pendingTrace.count++;
        if(pendingTrace.count===1){
          pendingTrace.event=ev.timeStamp;
          pendingTrace.capture=performance.now();
          requestAnimationFrame(pendingTrace.observe);
        }
      }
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
  try {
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
    {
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

    const {documents}=await runtime.ready;
    const source="src/views/system/user/index.vue";
    const api="src/api/system/user.js";
    const controller="backend/ruoyi-admin/src/main/java/com/ruoyi/web/controller/system/SysUserController.java";
    const check=(ok,why)=>{ if(!ok) throw Error(why) };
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
    const txt=()=>cm()?.state.doc.toString();
    const eq=t=>txt()===t && snap(source)?.text===t && !snap(source).conflict;
    const focus=()=>cm()?.hasFocus && cm().contentDOM.contains(document.activeElement);
    async function key(key,code,vk,modifiers=0){
      const n=record.length;
      for (const type of ["rawKeyDown","keyUp"]) await input("dispatchKeyEvent",{
         type,key,code,windowsVirtualKeyCode:vk,modifiers
      });
      const hit=record.slice(n).filter(row=>row.code===code && row.mask===modifiers);
      check(hit.length===1,"trusted key "+code);return hit[0].time;
    }
    const frames=async()=>{for(let i=0;i<2;i++)await new Promise(cb=>requestAnimationFrame(cb))};
    async function open(path){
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

      const name=path.split('/').at(-1);
      const query=path.startsWith("ruoyi-system/")?name:path.startsWith('mall-admin/')?name:path===controller?name:path.slice(4);
      await insert(query);
      const hit=()=>all(dialog+'[role="option"]').find(el=>el.textContent.includes(name)&&el.textContent.replaceAll("\\","/").includes(query) && (!path.startsWith("mall-admin/") || el.textContent.replaceAll("\\","/").includes("mall-admin/")));
      await sleep(1300);
      await click(hit,"file "+name);
      if(field())await press("Enter","Enter",13);
      await wait(()=>cm() && snap(path)?.text===txt() && lines().length>2,"active source");
      await click(()=>lines().find(el=>{
        if(!el.textContent.trim())return false;
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left+10,r.top+r.height/2));
      }),"focus source",10);
      await wait(focus,"source focused");
    }
    const go=async(line,col)=>{
      await press("g","KeyG",71,2);
      await wait(()=>document.activeElement.matches(".cm-goto-line input"),"go");
      await press("a","KeyA",65,2);
      await insert(line+":"+col);
      await press("Enter","Enter",13);
      await wait(()=>document.activeElement.matches(".cm-content"),"focus");
    };

    async function select(line,word){
      const row=cm().state.doc.line(line), column=row.text.indexOf(word);
      check(column!==-1,"missing original span "+word);
      await go(line,column);
      const current=()=>cm().state.selection.main;
      check(focus()&&current().empty&&current().head===row.from+column,"caret mismatch L"+line);
      for(let i=0;i<word.length;i++)await key("ArrowRight","ArrowRight",39,8);
      check(cm().state.sliceDoc(current().from,current().to)===word,"selection mismatch L"+line);
    }
    async function removeImport(){
      const original=txt();
      check(original.split("\n")[191].includes('listUser, resetUserPwd') &&
        original.split("\n")[247].includes('listUser(proxy.addDateRange(queryParams.value, dateRange.value))'),"pinned line signature");
      await select(192,"listUser, ");
      await key("Backspace","Backspace",8);
      const base=original.replace("listUser, resetUserPwd","resetUserPwd");
      await wait(()=>eq(base),"deleted named import only");
      await stage("edited import L192 base="+snap(source).bufferVersion);
      return base;
    }
    const options=()=>all('.aaw-assistance [aria-label="代码补全"] [role="option"]');
    const imported=()=>options().filter(el=>el.firstElementChild?.textContent==="listUser"&&
      /(?:@|\.\.\/\.\.\/\.\.)\/api\/system\/user::listUser/.test(el.textContent));
    const shown=()=>{
      const el=imported()[0];if(!el)return;
      const r=el.getBoundingClientRect();
      return r.width>0&&r.height>0&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&el;
    };
    const single=async()=>{
      const el=await wait(shown,"visible listUser auto import").catch(async error=>{
        await stage("VUE completion unavailable count="+options().length+" listUser="+options().filter(o=>o.firstElementChild?.textContent==="listUser").length+" focus="+Boolean(focus())+" doc="+snap(source)?.bufferVersion);
        throw error;
      });
      check(imported().length===1 && options().filter(i=>i.firstElementChild?.textContent==="listUser").length===1 &&
        !options().some(i=>i.textContent.includes("加载更多补全")),"ambiguous import or incomplete page");
      return el;
    };

    const scenario=root.replaceAll("\\","/").split("/").at(-3);
    const java="ruoyi-system/src/main/java/com/ruoyi/system/mapper/SysUserMapper.java";
    const xml="ruoyi-system/src/main/resources/mapper/system/SysUserMapper.xml";
    const fromJava=scenario.startsWith("java-");
    const paths=Object.fromEntries(["java-key","java-click","xml-key","xml-click"].map(name=>[name,name.startsWith("java-")?java:xml]));
    await stage("VUE start "+scenario+" mode="+mode);
    await open(paths[scenario]??source);
    async function trace(path,line,token,tag){
      const e=cm(), d=snap(path), l=e?.state.doc.lineAt(e.state.selection.main.from);
      const tokenAt=e?.state.doc.lines>=line ? e.state.doc.line(line) : undefined;
      const idx=tokenAt?.text.indexOf(token);
      const pos=idx>=0?tokenAt.from+idx+1:null;
      const r=pos!=null?e.coordsAtPos(pos):null;
      const hit=r?document.elementFromPoint(r.left,(r.top+r.bottom)/2):null;
      const data={line:l?.number,col:l?e.state.selection.main.from-l.from+1:null,
        focus:!!focus(),snapshot:!!d,match:!!d&&e?.state.doc.toString()===d.text,
        token:idx,x:r&&Math.round(r.left),y:r&&Math.round(r.top),
        hit:hit?.tagName,inCM:!!(hit&&e.contentDOM.contains(hit)),
        editors:all(".cm-content[aria-label='文件源码']").length,columns:window.innerWidth};
      await stage("VUE "+tag+" "+JSON.stringify(data));
    }
    async function readyAt(path,line,token,col){
      await go(line,0);
      await wait(()=>lines().some(l=>l.textContent.includes(token)),"visible row "+line);
      await go(line,col);
      await frames();
      await trace(path,line,token,"pre");
      await wait(()=>focus()&&at(path,line,token)===col+1,"source caret verified L"+line);
    }


    if(paths[scenario]){
      const token="selectUserById", from=paths[scenario], to=fromJava?xml:java;
      const line=fromJava?53:129, target=fromJava?129:53;
      const column=fromJava?19:13, dest=fromJava?13:19;
      check(cm().state.doc.line(line).text.indexOf(token)===column,"real source");
      await readyAt(from,line,token,column+3);
      await sleep(400);
      const viewState=()=>{
        const view=cm(),vp=view.scrollDOM.getBoundingClientRect(), row=view.state.doc.line(line);
        const y=view.coordsAtPos(row.from+column+1);
        const top=view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop-view.documentPadding.top).from);
        const topBox=view.coordsAtPos(top.from);
        return {width:view.scrollDOM.clientWidth,wrap:view.lineWrapping,lineHeight:view.defaultLineHeight, charWidth:view.defaultCharacterWidth,left:view.scrollDOM.scrollLeft,topOffset:topBox?topBox.top-vp.top:null,scroll:view.scrollDOM.scrollTop, height:view.scrollDOM.scrollHeight, vp:vp.height, client:view.scrollDOM.clientHeight, offset:y?y.top-vp.top:null, topLine:top.number};
      };
      const originState=viewState(), scroll=originState.scroll;
      await stage("MAPPER origin "+scenario+" "+JSON.stringify(originState));
      const t=performance.now();
      if(scenario.endsWith("key"))await key("b","KeyB",66,2);
      else{
        const buttons=()=>all('[data-code-gutter-line="'+line+'"] button');
        await stage("MAPPER actions "+buttons().map(el=>el.ariaLabel).join("|"));
        const arrow=()=>buttons().find(el=>el.matches("button.code-mapper") && el.ariaLabel===(fromJava?"查找 Mapper ":"查找 Java 声明 ")+token);
        await click(arrow,"Mapper arrow "+line);
      }
      const landed=()=>at(to,target,token)===dest+1;
      const choice=()=>all('.route-popup[role="dialog"] .route-hit button[data-hint]').find(el=>
        el.dataset.hint.replaceAll("\\","/").endsWith("/"+to)&&el.querySelector(".route-file")?.textContent.trim()===to.split("/").at(-1)+" · "+target);
      await wait(()=>landed()||choice(),"Mapper target L"+target);
      if(!landed())await click(choice,"Mapper candidate");
      await wait(()=>landed()&&focus(),"Mapper selection");
      await frames();
      const e=cm(), range=e.state.selection.main;
      check(e.state.sliceDoc(range.from,range.to)===token,"Mapper selected exact identifier");
      const r=e.coordsAtPos(range.from+1), vp=e.scrollDOM.getBoundingClientRect();
      const dy=Math.abs((r.top+r.bottom-vp.top-vp.bottom)/2);
      await stage("MAPPER target "+scenario+" L"+target+" dx="+dest+" centerError="+dy+" observed_ms="+(performance.now()-t).toFixed(1));
      check(dy<=e.defaultLineHeight*1.5,"center drift");
      await shot(9);
      await key("ArrowLeft","ArrowLeft",37,3);
      await wait(()=>focus()&&at(from,line,token)===column+4,"back origin caret");
      await frames();
      const restored=viewState();
      await stage("MAPPER restored "+scenario+" "+JSON.stringify(restored));
      await sleep(350);
      const settled=viewState();
      await stage("MAPPER settled "+scenario+" "+JSON.stringify(settled));
      for(const v of [restored,settled]){
        const dy=v.scroll-scroll;
        await stage("MAPPER measured "+scenario+" scrollDelta="+dy+" heightDelta="+(v.height-originState.height));
        check(v.width===originState.width && v.client===originState.client && v.wrap===originState.wrap,"viewport layout changed");
        check(v.topLine===originState.topLine && v.topOffset!==null && originState.topOffset!==null && Math.abs(v.topOffset-originState.topOffset)<=2,"origin first visible row");
        check(Math.abs(v.left-originState.left)<=2 && (v.height!==originState.height || Math.abs(dy)<=2),"origin scroll with equal document height");
      }
      check(restored.offset!=null && Math.abs(restored.offset-originState.offset)<=2 && Math.abs(settled.offset-originState.offset)<=2,"origin visual offset");
      await stage("Mapper verified "+scenario+" trusted="+trusted,true);
      return;
    }
    if(scenario==="mall"){
      check(mode==="editor-off","mall mode");
      const from=paths.mall, srv="mall-admin/src/main/java/com/macro/mall/service/PmsBrandService.java", impl="mall-admin/src/main/java/com/macro/mall/service/impl/PmsBrandServiceImpl.java";
      const word="listAllBrand";
      const column=cm().state.doc.line(32).text.indexOf(word);
      check(column>=0,"mall exact source");
      await readyAt(from,32,word,column+3);
      const t=await key("b","KeyB",66,2);
      let direct=true;
      const def=()=>at(srv,17,word);
      const choice=()=>all('.route-popup[role="dialog"] .route-hit button[data-hint]').find(el=>
        el.dataset.hint.replaceAll("\\","/").endsWith("/"+srv)&&el.querySelector(".route-file")?.textContent.trim()==="PmsBrandService.java · 17");
      await wait(()=>def()||choice(),"mall service target");
      if(!def()){direct=false;await click(choice,"service L17 candidate");}
      await wait(def,"mall declaration L17");
      const range=cm().state.selection.main;
      check(cm().state.sliceDoc(range.from,range.to)===word,"mall declaration exact selection");
      await stage("MALL Ctrl+B controller L32 -> service L17 direct="+direct+" observed_ms="+(performance.now()-t).toFixed(1));
      const arrow=()=>all('[data-code-gutter-line="17"] button.code-relation').find(el=>el.ariaLabel?.startsWith("转到实现 "));
      await click(arrow,"mall L17 implementation");
      const target=()=>at(impl,31,word);
      const candidate=()=>all('.route-popup[role="dialog"] .route-hit button[data-hint]').find(el=>el.dataset.hint.replaceAll("\\","/").endsWith("/"+impl)&&el.querySelector(".route-file")?.textContent.trim()==="PmsBrandServiceImpl.java · 31");
      await wait(()=>target()||candidate(),"implementation choice");
      if(!target())await click(candidate,"choose implementation");
      await wait(target,"implementation L31");
      await stage("MALL service L17 -> implementation L31 verified");
      await shot(9);
      await stage("Mall verified trusted="+trusted,true);
      return;
    }
    if(mode==="editor-on"){
      const base=await removeImport();
      await select(248,"listUser");
      const original=snap(source);
      const prefix=base.replace("  listUser(proxy.","  listUs(proxy.");
      await insert("listUs");
      await wait(()=>eq(prefix),"prefix and unchanged arguments");
      const caret=snap(source);
      check(caret.bufferVersion===original.bufferVersion+1,"prefix must be one input");
      const choice=await single();
      check(choice.getAttribute("aria-selected")==="true" && focus(),"unique selected completion");
      const moduleName=choice.textContent.match(/(@|\.\.\/\.\.\/\.\.)\/api\/system\/user::listUser/)[1]+"/api/system/user";
      const expected=base.replace('import TreePanel from', "import { listUser } from '"+moduleName+"';\nimport TreePanel from");
      const tab=await key("Tab","Tab",9);
      const accepted=snap(source);
      const restoredArgs=eq(expected);
      const undo=await key("z","KeyZ",90,2);
      const reverted=snap(source);
      const one=eq(prefix);
      const undoHasImport=reverted?.text.includes("import { listUser }");
      const undoHasPrefix=reverted?.text.includes("  listUs(proxy.");
      await stage("VUE undo selected=1 module="+moduleName+" versions="+[caret,accepted,reverted].map(d=>d?.bufferVersion).join("/")+
        " acceptedExact="+restoredArgs+" undoExact="+one+" undoHasImport="+undoHasImport+
        " undoHasPrefix="+undoHasPrefix+" tab_to_undo_ms="+(undo-tab).toFixed(1));
      check(restoredArgs && accepted.bufferVersion===caret.bufferVersion+1,"completion insertion or argument changed");
      check(one && reverted.bufferVersion===accepted.bufferVersion+1,"one undo must revert exactly two edits");
      await key("y","KeyY",89,2);
      await wait(()=>eq(expected),"one redo");
      check(snap(source).bufferVersion===reverted.bufferVersion+1,"redo revision");
      const before=snap(source);
      await key("s","KeyS",83,2);
      await wait(()=>eq(expected)&&snap(source).savedVersion===before.bufferVersion&&!snap(source).saving&&btn("保存文件")?.disabled,"saved exact buffer");
      await stage("VUE save version="+before.bufferVersion);
      const active=()=>all('[data-side-pane-tab-id][aria-selected="true"]')[0];
      const close=()=>active()?.querySelector('button[aria-label^="关闭 "]');
      await click(close,"close saved source");
      await wait(()=>!eq(expected),"tab gone");
      await open(source);
      await wait(()=>eq(expected)&&snap(source).savedVersion===snap(source).bufferVersion,"saved exact reopen");
      const fresh=snap(source).docId!==before.docId;
      await stage("VUE reopen exact=true freshDoc="+fresh);
      await shot(9);
      await stage("Vue atomic save passed trusted="+trusted,true);
      return;
    }


    if(mode==="editor-off"){
      const routeName="GET /system/user/list";
      async function route(from,fromLine,label,to,toLine,token){
        const matches=()=>all('[data-code-gutter-line="'+fromLine+'"] button.code-route')
            .find(el=>el.ariaLabel?.startsWith(label+" ")&&el.ariaLabel.includes(routeName));
        const atTarget=()=>at(to,toLine,token);
        const dialog=()=>all('.route-popup[role="dialog"][aria-label="HTTP 接口"]')[0];
        await stage("VUE route starting "+from.split("/").at(-1)+":"+fromLine+" "+label);
        try {await click(matches,label)} catch(e) {
          await stage("VUE route markers "+all('button.code-route').slice(0,6).map(el=>
            el.closest('[data-code-gutter-line]')?.dataset.codeGutterLine+":"+el.ariaLabel).join("|").slice(0,110));
          throw e;
        }
        await wait(()=>atTarget()||dialog(),"route response");
        let via="direct";
        if(!atTarget()){
          via="chooser";
          const option=()=>[...dialog().querySelectorAll('.route-hit button[data-hint]')].find(el=>
            !el.disabled&&el.dataset.hint.replaceAll("\\","/").endsWith("/"+to)&&
            el.querySelector(".route-file")?.textContent.trim()===to.split("/").at(-1)+" · "+toLine &&
            el.querySelector("code")?.textContent===routeName);
          await click(option,"HTTP exact destination");
        }
        let column;
        try{column=await wait(atTarget,"verified HTTP target line")}
        finally{await trace(to,toLine,token,"route-target")}
        await stage("VUE "+routeName+" "+from.split("/").at(-1)+":"+fromLine+" -> "+to.split("/").at(-1)+":"+toLine+":"+column+" "+via);
      }

      if(["first","second","third"].includes(scenario)){
        const selected=()=>{
          const view=cm();
          if(!view || !view.contentDOM.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) ||
             view.state.doc.lines<5 || !view.state.doc.line(5).text.includes("export function listUser(query)"))return false;
          const range=view.state.selection.main;
          return view.state.sliceDoc(range.from,range.to)==="listUser" && at(api,5,"export function listUser(query)")===17;
        };
        async function measure(round){
          await readyAt(source,248,"listUser(",5);
          await frames();
          const before={...priorOperations};
          const turn={calls:[],count:0};
          check(!selected(),"target already active");
          const observed=new Promise((resolve,reject)=>{
            function see(){
              if(pendingTrace!==turn)return;
              if(performance.now()-turn.capture>8000){reject(Error("target not visible in time"));return}
              if(selected()){
                if(turn.visible!=null){turn.stable=performance.now();resolve();return;}
                turn.visible=performance.now();
              }else delete turn.visible;
              requestAnimationFrame(see);
            }
            turn.observe=see;
            turn.limit=setTimeout(()=>reject(Error(turn.count===0?"missing trusted Ctrl+B at initial capture":"no stable target after trusted Ctrl+B")),8500);
          });
          pendingTrace=turn;
          let event;
          try {
            const trustedKey=key("b","KeyB",66,2).then(t=>{
              check(turn.count===1 && turn.event===t,"missing or duplicate Ctrl+B at initial capture");
              return t;
            });
            [event]=await Promise.all([trustedKey,observed]);
          } finally {
            clearTimeout(turn.limit);
            pendingTrace=null;
          }
          await trace(api,5,"export function listUser(query)","definition-target");
          check(event===turn.event && turn.count===1 && turn.calls.length===1,"expected trusted Ctrl+B and one native definition, received "+turn.count+"/"+turn.calls.length);
          const c=turn.calls[0];
          const n=(value)=>Number(value.toFixed(2));
          const result={scenario,round,eventToCapture:n(turn.capture-event),captureToSend:n(c.send-turn.capture),
            invoke:n(c.recv-c.send),afterInvoke:n(turn.visible-c.recv),visible:n(turn.visible-event),
            stable:n(turn.stable-event),kind:c.kind,native:[c.line,c.character,c.last],listed:c.listed,
            correct:c.correct, priorDefinitions:before.definition||0,priorRelations:before.relations||0,priorEditor:before.editor||0,priorOutline:before.outline||0};
          await stage("WEB_TIMING "+JSON.stringify(result));
          check(result.visible>0 && result.stable>=result.visible && c.kind==="direct" && c.listed && c.correct &&
            c.line===4 && c.character===16 && c.last===24 && selected(),"wrong definition proof");
          if(round==="first")check(result.priorDefinitions===0,"not a first definition in this fresh process");
          else check(result.priorDefinitions===1,"unexpected extra definitions");
        }
        await measure("first");
        await shot(7);
        await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"go back to exact source");
        await wait(()=>visible(source,248,"listUser("),"return to source");
        await click(()=>lines().find(el=>el.textContent.includes("listUser(proxy.")),"focus returned source",20);
        await wait(focus,"source refocused");
        await measure("repeat");
      } else if(scenario==="references"){
        await readyAt(api,5,"export function listUser(query)",19);
        await key("F7","F7",118,1);
        const popup=()=>all('.route-popup[role="dialog"][aria-label="查找引用"]')[0];
        await wait(popup,"references dialog");
        const partial=!!popup().querySelector('[aria-label="部分结果"]');
        const refs=[...popup().querySelectorAll('.route-hit button[data-hint]')];
        const called=refs.find(el=>el.dataset.hint.replaceAll("\\","/").endsWith("/"+source)&&
          el.querySelector(".route-file")?.textContent.trim()==="index.vue · 248");
        await stage("VUE Alt+F7 rows="+refs.length+" index.vue:248="+!!called+" partial="+partial+" options="+[...popup().querySelectorAll('.route-file')].slice(0,6).map(i=>i.innerText).join("|").slice(0,100));
        check(called&&partial,"real partial references");
        await shot(8);
        await click(()=>called,"reference L248");
        try{ await wait(()=>at(source,248,"listUser("),"returned to reference") }
        finally{ await trace(source,248,"listUser(","reference-target") }
      } else if(scenario==="forward"){
        await readyAt(api,7,"/system/user/list",14);
        await route(api,7,"转到后端接口",controller,60,'@GetMapping("/list")');
      } else if(scenario==="reverse"){
        await readyAt(controller,60,'@GetMapping("/list")',7);
        await route(controller,60,"查找前端调用",api,7,"/system/user/list");
      } else throw Error("unexpected navigation scenario");
      await shot(9);
      await stage("Vue verified "+scenario+" trusted="+trusted,true);
      return;
    }

    check(mode==="composer","unknown case");
    const base=await removeImport();
    const grant=documents.navigationScope?.getSnapshot()??documents.codeNavigation;
    check(grant?.current(),"authorized grant");
    const failures=[];
    const auto=i=>i.op==="completion" && i.label==="listUser" && i.imports?.length>0;
    // Secondary read only after the actual interaction. Never send an edit to CM
    // or treat a blank UI as a successful negative without verifying the host.
    async function confirm(position,expected,label){
      const d=snap(source);
      check(d && !d.conflict && eq(d.text) && grant.current() && focus(),"authorization at "+label);
      const request={requestId:crypto.randomUUID(),docId:d.docId,bufferVersion:d.bufferVersion,
        text:d.text,path:d.path,action:{op:"completion",position}};
      const page=await grant.editorCall({op:"editor",path:d.path,request});
      check(page.requestId===request.requestId && page.docId===d.docId && page.bufferVersion===d.bufferVersion &&
        !page.nextCursor && Array.isArray(page.items) && typeof page.complete==="boolean","bad negative receipt "+label);
      const proof=await grant.editorCall({op:"editorConfirm",epoch:page.epoch,path:d.path,id:request.requestId});
      check(proof&&grant.current()&&snap(source).bufferVersion===d.bufferVersion&&eq(d.text),"stale proof "+label);
      const count=page.items.filter(auto).length;
      const observed=imported().length;
      await stage("VUE control "+label+" autoimport_UI="+observed+" secondary_host="+count+
        " expected="+expected+" complete="+page.complete+" confirmed="+proof);
      check(count===expected&&observed===expected,"scope result "+label);
    }
    async function variant(label,inserted,row,col,expected,sibling=""){
      let changed=base;
      if(sibling){
        await go(246,0);
        await insert(sibling);
        changed=base.replace("function getList() {",sibling+"function getList() {");
        await wait(()=>eq(changed),"add adjacent handler");
      }
      await select(sibling?249:248,"listUser");
      await insert(inserted);
      const value=changed.replace("  listUser(proxy.","  "+inserted+"(proxy.");
      await wait(()=>eq(value),"control "+label);
      try {
        await go(row,col);
        check(focus()&&cm().state.selection.main.from===cm().state.doc.line(row).from+col &&
          cm().state.doc.line(row).text.slice(0,col).endsWith("listUs"),"control caret "+label);
        await key("/","Slash",191,1);
        if(expected) await single();
        else {
          const end=performance.now()+1300;
          while(performance.now()<end){
            check(!imported().length,"unexpected visible import "+label);
            await frames();
          }
        }
        await confirm({line:row-1,character:col},expected,label);
      } catch(e) {
        failures.push(label);
        await stage("VUE control fail "+label+" "+String(e).slice(0,80).replace(/[\r\n]/g," "));
      }
      if(options().length)await key("ArrowLeft","ArrowLeft",37);
      await wait(()=>focus()&&!options().length&&eq(value),"control state before undo");
      await key("z","KeyZ",90,2);
      await frames();
      await stage("VUE undo control "+label+" focus="+!!focus()+" exact="+eq(changed)+" version="+snap(source)?.bufferVersion);
      await wait(()=>eq(changed),"control undo "+label);
      if(sibling){
        await key("z","KeyZ",90,2);
        await wait(()=>eq(base),"sibling undo");
      }
    }
    const quote=String.fromCharCode(96), dollar="$";
    const test=(label,prefix,suffix,expected)=>variant(label,prefix+"listUs"+suffix,248,2+prefix.length+6,expected);

    if(scenario==="literal")await test("literal","const text="+quote,"(1)"+quote+"; stub",0);
    else if(scenario==="interpolation")await test("interpolation","const text="+quote+"😀 "+dollar+"{","(1)}"+quote+"; stub",1);
    else if(scenario==="shadow")await variant("shadow","const listUser=1;\n  listUs",249,8,0);
    else if(scenario==="sibling")await variant("sibling","listUs",249,8,1,"function sibling(listUser) { return listUser() }\n");
    else if(scenario==="free-sibling")await variant("free-sibling","listUs",249,8,0,"function sibling() { return listUser() }\n");
    else {
      await select(248,"listUser");
      const prefix=base.replace("  listUser(proxy.","  listUs(proxy.");
      await insert("listUs");
      check(eq(prefix),"prefix entry");
      if(scenario==="cancel"){
        const prior=snap(source).bufferVersion;
        await key("z","KeyZ",90,2);
        await wait(()=>eq(base),"pending completion undo");
        await sleep(2300);
        check(!imported().length&&eq(base),"cancel late import");
        await stage("VUE cancel no late suggestion versions="+prior+"/"+snap(source).bufferVersion);
      } else if(scenario==="stale"){
        const choice=await single();
        await insert("Q");
        const late=prefix.replace("  listUs(proxy.","  listUsQ(proxy.");
        await wait(()=>!choice.isConnected&&eq(late),"stale removal");
        await sleep(1600);
        check(!imported().length&&eq(late),"stale result after edit");
        await stage("VUE stale suggestion gone no edits");
      } else if(scenario==="revoke"){
        const active=await single();
        await button("设置");await file("代码智能");
        await wait(()=>master()?.checked&&!master().disabled,"authorized before revoke");
        await clickTrack(master,"revoke pending source");
        await wait(()=>!master().checked&&!document.body.innerText.includes("当前工作区已授权")&&!grant.current(),"authorization gone");
        await button("关闭设置");
        await wait(()=>!active.isConnected&&eq(prefix),"revoked popup gone");
        await click(()=>lines().find(el=>el.textContent.includes("listUs(proxy.")),"disabled editor",12);
        await go(248,8);
        await key("/","Slash",191,1);
        await sleep(1800);
        check(!grant.current()&&!imported().length&&eq(prefix),"revoked late result");
        await stage("VUE revoked no automatic import after shortcut");
      } else throw Error("unknown control");
    }
    await shot(9);
    check(!failures.length,"control failures "+failures.join(","));
    await stage("Vue verified "+scenario+" trusted="+trusted,true);
  } catch (e) {
    await shot(19).catch(() => {});
    await stage(
      "FAIL " +
        String(e).slice(0, 75).replace(/[\r\n]/g," ") +
        " buttons=" +
        all("button")
          .map((x) => x.ariaLabel || x.title || x.innerText)
          .join("|")
          .slice(0, 72),
      false,
    );
  }
}
