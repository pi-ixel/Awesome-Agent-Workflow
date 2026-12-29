/* global document, window, devicePixelRatio */
import { desktopManagedStorage } from "../../src/plugins/host/storage/storage.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";

import { invoke } from "@tauri-apps/api/core";
export async function run(mode, root, stage, sleep) {
  desktopManagedStorage.available = () => false;
  dialogHost.pickDirectory = () => Promise.resolve(root);
  await stage("shell starting");
  startDesktopRuntime(undefined, installDesktopWorkbench, {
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
      await click(()=>all('#settings-tab-editor[role="tab"]')[0], "代码智能");
      await wait(() => master() && !master().disabled && master().checked === enabled, "persisted toggle");
      await stage(mode + " restored setting");
      await wait(() => document.body.innerText.includes("当前工作区已授权") === enabled, "project authorization after opening");
      await shot(9);
      await button("关闭设置");
      if (enabled) {
        await click(arrow, "restored arrow");
        await wait(() => lines().some(el => el.textContent.trim() === "public void middle() {}"), "implementation after restart");
        await button("设置");
        await click(()=>all('#settings-tab-editor[role="tab"]')[0], "代码智能");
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
    await click(()=>all('#settings-tab-editor[role="tab"]')[0], "代码智能");
    await sleep(500);
    await shot(12);
    const toggle = () =>
      document.querySelector('input[aria-label="本地自动保存"]');
    await wait(toggle, "autosave");
    if (toggle().checked)
      await click(() => toggle().closest("label"), "autosave off");
    if (toggle().checked) throw Error("autosave still on");
    await shot(13);
    await click(()=>all('#settings-tab-editor[role="tab"]')[0], "代码智能");
    await sleep(800);
    await shot(15);
    const master = () =>
      document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    if (mode === "editor-on") {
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
    const on = mode === "editor-on";
    if (
      master().checked !== on ||
      document.body.innerText.includes("当前工作区已授权") !== on
    )
      throw Error("authorization not ready");
    await button("关闭设置");
    await move(await wait(() => text("fixture"), "project"));
    await button("浏览项目文件");
    const started = performance.now();
    const mark = async (label) => stage("measure " + label + " " + Math.round(performance.now()-started));
    const until = async (ms) => {
      const left = ms - (performance.now() - started);
      if (left < 0) throw Error("missed matched action deadline " + ms);
      await sleep(left);
    };
    await mark("panel");
    if (mode === "composer") {
      await until(93000);
      await shot(9);
      await stage("empty panel baseline passed trusted=" + trusted,true);
      return;
    }
    const dest="ruoyi-system/src/main/java/com/ruoyi/system/service/ISysUserService.java";
    const tabs=()=>Array.from(document.querySelectorAll('[role="tab"][data-side-pane-tab-id]'));
    const active=()=>tabs().find(tab=>tab.getAttribute("aria-selected")==="true");
    const group=dest.slice(0,dest.lastIndexOf("/"));
    const names="Config Dept DictData DictType Logininfor Menu NoticeRead Notice OperLog Post Role UserOnline User".split(" ");
    const paths=names.map(n=>group+"/ISys"+n+"Service.java").concat(names.slice(0,7).map(n=>group+"/impl/Sys"+n+"ServiceImpl.java"));
    const kept=new Set();
    for (const [idx,path] of [dest].entries()){
      await until(11500+idx*3400);
      const name=path.split("/").pop();
      for (let i=0;i<2;i++) {
        for(const type of ["rawKeyDown","keyUp"]) await input("dispatchKeyEvent",{type,key:"Shift",code:"ShiftLeft",windowsVirtualKeyCode:16,modifiers:type==="keyUp"?0:8});
        await sleep(65);
      }
      const global='[role="dialog"][aria-label="全局搜索"] ';
      const field=()=>all(global+'input[aria-label="全局搜索"]')[0];
      await wait(()=>field()&&document.activeElement===field(),"global focus");
      await click(()=>all(global+"button").find(b=>b.innerText.trim()==="文件"),"files");
      await wait(()=>document.activeElement===field(),"focus files");
      if(field().value) await press("a","KeyA",65,2);
      let elapsed;
      const observer=new MutationObserver(()=>{
        if(all(global+'[role="option"][aria-selected="true"]').some(el=>el.textContent.includes(name))){
          elapsed=Math.ceil(performance.now()-begin);
          observer.disconnect();
        }
      });
      observer.observe(field().closest('[role="dialog"]'),{childList:true,subtree:true,characterData:true,attributes:true});
      const begin=performance.now();
      await insert(name);
      await wait(()=>all(global+'[role="option"][aria-selected="true"]').some(el=>el.textContent.includes(name)),"selected "+name);
      await press("Enter","Enter",13);
      await wait(()=>!field()&&active()&&[active().textContent,active().dataset.hint,active().dataset.sidePaneTabId].some(t=>t?.includes(name))&&lines().length>2,"active "+name);
    }
    const key=async(key,code,vk,modifiers=0)=>{
      for(const type of ["rawKeyDown","keyUp"])await input("dispatchKeyEvent",{type,key,code,windowsVirtualKeyCode:vk,modifiers});
    };
    const editor=()=>all(".cm-content").find(el=>el.isContentEditable);
    await click(()=>lines().find(el=>el.textContent.includes("package ")),"source focus");
    await key("Home","Home",36,2);
    for(let i=0;i<51;i++)await key("ArrowDown","ArrowDown",40);
    const token="selectUserById";
    const declaration=()=>lines().find(el=>el.textContent.includes(token+"("));
    await sleep(750);
    await click(declaration,"method row",24);
    function caretDelta(){
      const row=declaration(), caret=document.getSelection();
      if(!row?.contains(caret.anchorNode))return null;
      const prefix=document.createRange();
      prefix.selectNodeContents(row);prefix.setEnd(caret.anchorNode,caret.anchorOffset);
      return prefix.toString().length-row.textContent.indexOf(token);
    }
    const position=async()=>{
      for(let step=0;step<65;step++){
        const d=caretDelta();
        if(d!==null && d>=3 && d<token.length-2)return;
        if(d===null)await click(declaration,"reposition",24);
        else if(d<3)await key("ArrowRight","ArrowRight",39);
        else await key("ArrowLeft","ArrowLeft",37);
        await sleep(40);
      }
      throw Error("caret delta "+caretDelta());
    };
    await position();
    await stage("verified method relative column "+caretDelta());
    const focused=()=>editor()?.contains(document.activeElement)&&declaration()?.contains(document.getSelection().anchorNode);
    const rows=()=>all(".candidate-popup [data-candidate] button[aria-description]");
    const valid=()=>{
      const results=rows();
      return results.length===3 && results.some(b=>b.getAttribute("aria-description").endsWith("SysUserController.java")) &&
        results.every(b=>b.querySelector(".route-file")?.textContent.match(/^[1-9][0-9]*$/) && b.getAttribute("aria-description").endsWith(".java"));
    };
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    let failures=0;
    for(let i=0;i<=20;i++){
      await wait(focused,"source caret");await position();
      if(all(".candidate-popup").length)throw Error("stale popup");
      const start=performance.now();
      await key("F7","F7",118,1);
      while(!valid()&&performance.now()-start<8000)await frame();
      await frame();await frame();
      if(!valid()){
        await stage("refs error "+rows().length+" "+rows().map(b=>b.getAttribute("aria-description").split(/[\\/]/).pop()).join(",").slice(0,110));
        throw Error("invalid references "+rows().length);
      }
      const elapsed=Math.ceil(performance.now()-start);
      await stage("measure refs-"+i+" "+elapsed);
      await key("Escape","Escape",27);
      await wait(()=>!all(".candidate-popup").length,"close popup");
      await sleep(450);
      const restored=!!focused()&&caretDelta()>=0&&caretDelta()<token.length;
      const target=document.activeElement;
      const scope=target?.matches('aside[data-shortcut-scope="editor"]')?"aside":editor()?.contains(target)?"editor":"other";
      await stage("measure focus-"+scope+"-"+i+" "+Number(restored));
      if(!restored){
        failures++;
        await click(declaration,"next independent sample",24);
        await position();
      }
      await sleep(200);
    }
    await shot(9);
    if (!failures) {
      const original=declaration().textContent;
      const col=original.indexOf(token)+caretDelta();
      const expected=original.slice(0,col)+"Q"+original.slice(col);
      await insert("Q");
      await wait(()=>lines().some(el=>el.textContent===expected),"type after Escape");
      await press("z","KeyZ",90,2);
      await wait(()=>declaration()?.textContent===original && btn("保存文件")?.disabled,"undo after Escape");
      await stage("measure typed-undone 1");
    }
    await stage("measure focus-failures "+failures);
    await sleep(350);
    if(failures)throw Error("Esc did not restore source "+failures+"/21");
    await stage("references passed trusted="+trusted,true);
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
