/* global document, window, devicePixelRatio */
import { desktopManagedStorage } from "../../src/plugins/host/storage/storage.ts";
import { startDesktopRuntime } from "../../src/bootstrap/mainRuntime.ts";
import { installDesktopWorkbench } from "../../src/bootstrap/installDesktopWorkbench.ts";
import { createDemoHost } from "../../src/plugins/host/adapters/host.ts";
import { dialogHost } from "../../src/plugins/host/window/dialogs.ts";

import truth from "./truth.json";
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
    const check=(ok,why)=>{ if(!ok) throw Error(why) };
    const grant = await wait(() => {
      const g=documents.navigationScope?.getSnapshot()??documents.codeNavigation;
      return g?.current() && g;
    },"active project grant");
    check(grant.root.replaceAll("\\","/").toLowerCase()===root.replaceAll("\\","/").toLowerCase(),"wrong grant root");
    const content = '[role="dialog"][aria-label="项目内容搜索"] ';
    const field = () => document.querySelector(content+'input[aria-label="搜索内容"]');
    const rows = () => [...document.querySelectorAll(content+'[role="listbox"] [role="option"]')];
    const status = () => document.querySelector(content+'[role="status"]')?.textContent ?? "";
    const control = name => all(content+'button').find(b=>b.innerText.trim()===name);
    const key = async () => {
      const n=record.length;
      await press("F","KeyF",70,10);
      check(record.slice(n).some(r=>r.code==="KeyF"&&r.mask===10),"missing trusted shortcut");
    };
    const open = async () => {
      await key();
      await wait(()=>field()&&document.activeElement===field(),"trusted text focus");
    };
    const close = async () => {
      await press("Escape","Escape",27);
      await wait(()=>!field()&&!rows().length,"closed");
    };
    const query="package com.ruoyi.";
    const count=Object.keys(truth).length;
    await stage("ruoyi query count="+count);
    const valid = row => {
      const mark=row?.querySelector("mark");
      return mark?.textContent===query && Object.hasOwn(truth,row.title) &&
        truth[row.title].includes(mark.textContent);
    };
    await open();
    await click(()=>document.querySelector(content+'input[aria-label="文件类型"]'),"extension");
    await insert("*.java");
    await click(field,"query");
    await wait(()=>status().includes("输入要查找的文本"),"watch ready");
    const measure = async i => {
      const el=field();
      check(grant.current()&&el===document.activeElement,"start focus");
      if(i) await press("a","KeyA",65,2);
      await insert(query.slice(0,-1));
      await wait(()=>el.value===query.slice(0,-1)&&!rows().some(valid),"stale before input");
      let at,frame,previous,us;
      const paint=()=>{
        const row=document.querySelector(content+'[role="listbox"] [role="option"][aria-selected="true"]');
        let ok=false;
        if(document.activeElement===el && el.value===query && valid(row) &&
           !row.matches(':disabled,[aria-disabled="true"],[inert] *') &&
           row.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})){
          const rect=row.getBoundingClientRect();
          ok=rect.width>0 && rect.height>0 && row.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
        }
        if(ok && previous===row){us=Math.ceil((window.performance.now()-at)*1000);return}
        previous=ok?row:null;
        frame=window.requestAnimationFrame(paint);
      };
      const listen=e=>{
        if(e.isTrusted&&e.target===el&&!e.isComposing&&el.value===query&&at===undefined){
          at=e.timeStamp; frame=window.requestAnimationFrame(paint);
        }
      };
      window.addEventListener("input",listen,true);
      try{
        await insert(query.slice(-1));
        check(at!==undefined,"missing trusted terminal input");
        await wait(()=>us && valid(previous)&&previous.isConnected,"correct painted hit "+i);
      } finally{
        window.removeEventListener("input",listen,true);
        if(frame!==undefined) window.cancelAnimationFrame(frame);
      }
      check(grant.current(),"lost grant");
      await stage("ruoyi-hit "+i+" "+us);
    };
    const full = async i => {
      const found=new Set();
      const pages=[];
      while(found.size<count){
        const n=Math.min(count-found.size,128);
        await wait(()=>rows().length===n&&!status().includes("正在搜索")&&control("下一页")&&control("下一页").disabled===(found.size+n===count),"complete page "+pages.length);
        check(!status().includes("部分结果")&&grant.current(),"partial or stale");
        const batch=rows();
        for(const row of batch){
          check(valid(row)&&!found.has(row.title),"invalid or duplicated location");
          found.add(row.title);
        }
        pages.push(n);
        if(found.size===count) break;
        const old=batch[0];
        await click(()=>control("下一页"),"next page");
        await wait(()=>!old.isConnected,"page transition");
      }
      check(found.size===count&&control("上一页")&&!control("上一页").disabled,"tail proof");
      await shot(i===0?8:9);
      await stage("ruoyi-pages "+i+" "+pages.join("+")+" count="+found.size);
      await click(field,"back to query");
    };
    for(let i=0;i<=20;i++){
      await measure(i);
      if(i===0||i===20) await full(i);
    }
    await press("a","KeyA",65,2);
    await insert("import com.ruoyi.");
    await wait(()=>status().includes("正在搜索"),"cancel pending");
    await close();
    await sleep(550);
    check(!field()&&!rows().length&&grant.current(),"late rows after cancel");
    await open();
    await wait(()=>field().value==="import com.ruoyi."&&rows().length>0,"reopen after cancel");
    await close();
    await stage("ruoyi cancel reopen passed");
    await button("设置"); await file("代码智能");
    await wait(()=>master()?.checked&&!master().disabled,"authorized before revoke");
    await clickTrack(master,"revoke");
    await wait(()=>!master().checked&&!document.body.innerText.includes("当前工作区已授权")&&!grant.current(),"revoked");
    await button("关闭设置");
    await key();
    await sleep(600);
    check(!grant.current()&&!field()&&!rows().length,"search on revoked root");
    await stage("ruoyi revoke passed trusted="+trusted,true);
  } catch (e) {
    await stage("ruoyi failure state "+(document.querySelector('[role="dialog"] [role="status"]')?.textContent??"no-status").slice(0,72));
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
