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
  async function click(op, label, dx, beforePress) {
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
    if (beforePress) {
      await beforePress();
      if (!el.contains(document.elementFromPoint(x, y)))
        throw Error("delayed click target moved");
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
    // The isolated host's composer slot is the expanded-tree control in this run.
    const treeOnly = mode === "composer";
    const row = (fragment) => lines().find(el => el.innerText.includes(fragment));
    const dest="ruoyi-system/src/main/java/com/ruoyi/system/service/ISysUserService.java";
    const rel=(el)=>(el.dataset.hint||"").replaceAll("\\","/").replace(/^\.\//,"").replace(/\/$/,"");
    const treeItem = (target) => all('[role="treeitem"]').find(el => {
      const path=rel(el);
      return target==="folders" ? (path && dest.startsWith(path+"/") && el.getAttribute("aria-expanded")==="false") : path===(target.includes("/")?target:dest);
    });
    const treeClick = async (target, stopBeforeClick = false) => {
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
            if (target === "ISysUserService.java") {
              if (rel(el) !== dest || label !== target) throw Error("unexpected service path");
              await stage("visible service file, tree items=" + all('[role="treeitem"]').length);
            }
            if (stopBeforeClick) return label;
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
    const beforeFile = trusted;
    await treeClick("ISysUserService.java", true);
    await mark("expanded");
    const cold = async () => {
      await until(35000);
      if (beforeFile !== trusted || document.querySelector("[data-source-editor]") || lines().length)
        throw Error("premature file opening");
      await mark("cold");
    };
    if (treeOnly) {
      await cold();
      const verifyTree = () => {
        const target = treeItem("file");
        if (!target || rel(target) !== dest || beforeFile !== trusted ||
            document.querySelector("[data-source-editor]") || lines().length)
          throw Error("tree-only control changed or opened a file");
      };
      verifyTree();
      await mark("tree-ready");
      for (const [t,label] of [[47500,"steady"], [62500,"warm"], [71500,"matched-end"]]) {
        await until(t);
        verifyTree();
        await mark(label);
      }
      await sleep(1200); // Optional process-kind lookup runs outside the matched window.
      await shot(9);
      await stage("expanded tree only passed trusted=" + trusted,true);
      return;
    }
    await until(34200);
    await click(() => treeItem("file"), "tree ISysUserService.java", undefined, cold);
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
    const arrow = () => all('[data-code-gutter-line="52"] button.code-relation').find(el=>el.ariaLabel?.startsWith("转到实现 "));
    await until(47500);
    await mark("steady");
    await mark('steady-check');
    if (!!arrow() !== on) throw Error("wrong arrow availability");
    await until(53500);
    const original=point().textContent;
    await click(point, "edit method", 20);
    await insert("Z");
    await wait(()=>lines().some(el=>el.textContent.includes("Z")&&el.textContent.replace("Z","")===original),"method changed");
    await sleep(470);
    await press("z","KeyZ",90,2);
    await wait(()=>point()?.textContent===original,"method restored");
    await mark("edited");
    await until(62500);
    await mark("warm");
    if (!!arrow() !== on) throw Error("wrong warm arrow availability");
    await until(71500);
    await mark("navigation-start");
    const go=async(line)=>{
      await press("g","KeyG",71,2);
      await wait(()=>document.activeElement.matches(".cm-goto-line input"),"go");
      await press("a","KeyA",65,2);
      await insert(String(line));
      await press("Enter","Enter",13);
      await wait(()=>document.activeElement.matches(".cm-content"),"focus");
    };
    if(on) {
      await click(arrow,"public implementation arrow");
    } else {
      const folder=dest.slice(0,dest.lastIndexOf("/"))+"/impl";
      await treeClick(folder);
      await treeClick(folder+"/SysUserServiceImpl.java");
      await wait(()=>lines().length && !point(),"other file open");
      await click(()=>lines()[2],"focus implementation");
      await go(127);
    }
    await wait(() => row("selectUserById(Long userId)") && row("return userMapper.selectUserById(userId);"),"implementation");
    await mark("navigation");
    await until(83500);
    await mark("back-start");
    if(on) await click(()=>all(".code-history button").find(b=>b.ariaLabel==="后退"&&!b.disabled),"history back");
    else {
      await treeClick(dest);
      await wait(()=>lines().length && !row("return userMapper.selectUserById(userId);"),"source again");
      await click(()=>lines().find(el=>el.getBoundingClientRect().top>pane().getBoundingClientRect().top+15),"focus source");
      await go(52);
    }
    await wait(point,"back at declaration");
    await mark("back");
    await until(92500);
    await mark("settings");
    await button("设置");
    await file("代码智能");
    await wait(()=>master() && master().checked===on && !master().disabled,"matched master");
    await until(96500);
    if(on) await clickTrack(master, "disable after navigation");
    await wait(() => !master().checked && !document.body.innerText.includes("当前工作区已授权"), "authorization gone");
    await until(100000);
    await button("关闭设置");
    await wait(()=>point()&&!arrow(),"source remains disabled");
    await mark("disabled");
    await sleep(12500);
    await wait(()=>point()&&!arrow(),"application live");
    await mark("idle-end");
    await sleep(1200);
    await shot(9);
    await stage((on?"public Java real editor 52 to 127 passed trusted=":"same editor off passed trusted=")+trusted,true);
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
