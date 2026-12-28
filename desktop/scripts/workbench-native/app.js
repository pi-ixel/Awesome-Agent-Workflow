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
    await wait(()=>all("input").length>=2,"identity");
    for(const [i,value] of ["离线测试","100001"].entries()){
      await click(()=>all("input")[i],"manual "+i);await insert(value);
    }
    await button("登录");await sleep(1100);
    const add=async place=>{
      pick=place;
      await button("添加项目");await button("添加文件夹");await button("创建项目");await sleep(850);
    };
    const master=()=>document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    const authorize=async()=>{
      await button("设置");await file("编辑器");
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
      await move(await wait(()=>text(name),"project "+name));
      await button("浏览项目文件");await sleep(600);
      await click(tree,"tree focus");
    };
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const escape=async()=>{
      await press("Escape","Escape",27);await wait(()=>!field(),"cancel");
    };
    const search=async (tab,q,expected,bad,act)=>{
      if(!field()){
        await pressDoubleShift(input,sleep);
        await wait(()=>field()&&document.activeElement===field(),"global search");
      }
      await click(()=>all(dialog+"button").find(x=>x.innerText.trim()===tab&&!x.disabled),"tab "+tab);
      await wait(()=>document.activeElement===field(),"focused search");
      await press("a","KeyA",65,2);
      await press("Backspace","Backspace",8);
      await wait(()=>field().value===""&&!hits().some(x=>x.textContent.includes(expected)),"reset "+q);
      let start;
      field().addEventListener("beforeinput",e=>{if(e.isTrusted&&e.data===q)start=performance.now()},{once:true});
      await insert(q);
      if(!start)throw Error("untrusted "+q);
      if(act==="cancel"){
        await escape();await stage("cancelled "+q);return;
      }
      const until=start+12000;
      let hit,t;
      while(performance.now()<until){
        await frame();
        const rows=hits();
        if(rows.some(x=>x.textContent.includes(bad)))throw Error("foreign "+q);
        hit=rows.find(x=>x.textContent.includes(expected)&&x.getAttribute("aria-selected")==="true");
        if(hit&&hit.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})){
          const r=hit.getBoundingClientRect();
          if(hit.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))){t=performance.now();break;}
        }
      }
      await stage("HIT "+tab+" "+q+" us="+(t?Math.round((t-start)*1000):"MISS")+" rows="+hits().slice(0,2).map(x=>x.textContent).join("|").slice(0,160));
      if(!t){await escape();return false}
      if(act==="open"){
        await press("Enter","Enter",13);
        await wait(()=>!field()&&editor()?.state.doc.toString().includes(q.split(".")[0]),"jump "+q);
        const view=editor();
        const row=view.state.doc.lineAt(view.state.selection.main.head);
        await stage("JUMP "+tab+" "+q+" line="+row.number+" "+row.text.slice(0,110));
        if(tab==="符号"&&!row.text.includes(q))throw Error("wrong symbol position");
      }else await escape();
      return true;
    };
    let passed=true;
    for(const [place,name,symbol,ext,bad] of [[root,"fixture","ISysUserService",".java","GlobalSearch.tsx"],[other,"twin","GlobalSearch",".tsx","ISysUserService"]]){
      await add(place);await authorize();await browse(name);
      for(let i=0;i<3;i++){
        for(const [tab,q,expected] of [["文件",symbol+ext,symbol+ext],["符号",symbol,symbol+ext]]){
          if(!await search(tab,q,expected,bad,i===0?"open":"close"))passed=false;
        }
      }
      await search("符号",symbol.slice(0,5),symbol+ext,bad,"cancel");
      await sleep(600);
      if(field())throw Error("reappeared");
      await stage("closed search "+name);
    }
    await shot(9);
    if(!passed)throw Error("search misses");
    await stage(mode+" twin complete",true);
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
