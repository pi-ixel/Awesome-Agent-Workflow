/* global document, window, devicePixelRatio */
import { rebindCarets } from "./rebind.js";
import { verifyConflict } from "./conflict.js";
import { verifyToggle } from "./toggle.js";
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
  dialogHost.pickDirectory = () => Promise.resolve(root);
  await stage("shell starting");
  const counts = [];
  let rejectOnce = false;
  Context.prototype.provide = function (name, service) {
    if (mode === "composer" && name === "host") {
      Reflect.deleteProperty(Context.prototype, "provide");
      const read = service.files.editorExclusions;
      service.files.editorExclusions = async (...args) => {
        if (rejectOnce) {
          rejectOnce = false;
          await stage("rejected once");
          return [
            { file: ".aiignore", directory: "", content: "SysUserMapper.java" },
          ];
        }
        return read(...args);
      };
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
    return this.reflect.provide(name, service);
  };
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
    if (Math.abs(devicePixelRatio - (mode === "editor-on" ? 1.25 : 1)) > 0.01)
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

    if (mode === "composer") {
      await click(
        () =>
          all("button")
            .filter(
              (b) =>
                b.innerText.trim() === "新建会话" || b.ariaLabel === "新建会话",
            )
            .at(-1),
        "new session",
      );
      await sleep(900);
      await shot(4);
      await move(await wait(() => text("fixture"), "project"));
      await button("浏览项目文件");
      await file("SysUserMapper.java");
      await wait(() => lines().length >= 4, "editor");
      await sleep(700);
      await shot(5);
      const entry = () => all('[aria-label="消息输入框"]')[0];
      const select = async (n) => {
        await click(() => lines()[n - 1], "line" + n, 32);
        const line = lines()[n - 1];
        const wanted = line.textContent.trim();
        const rect = line.getBoundingClientRect();
        const x = rect.left + 1;
        const y = rect.top + 5;
        await mouse("mouseMoved", x, y);
        await mouse("mousePressed", x, y);
        for (let i = 1; i <= 12; i++) {
          await input("dispatchMouseEvent", {
            type: "mouseMoved",
            x: x + ((rect.width - 3) * i) / 12,
            y: y + ((rect.height - 10) * i) / 12,
            button: "left",
            buttons: 1,
          });
        }
        await mouse("mouseReleased", rect.right - 2, rect.bottom - 5);
        await wait(
          () => document.getSelection()?.toString().trim() === wanted,
          "complete wrapped selection",
        );
        await wait(() => btn("移除本次编辑器引用"), "context");
      };
      const send = async (msg, reply) => {
        await click(entry, "composer");
        await insert(msg);
        await sleep(230);
        await button("发送");
        await sleep(1100);
        if (document.body.innerText.includes("会话连接失败"))
          await stage(
            "failure " +
              (
                document.querySelector("summary")?.parentElement?.textContent ||
                ""
              ).slice(0, 125),
          );
        await wait(() => text(reply), "reply " + reply);
        await wait(
          () => !btn("移除本次编辑器引用") && !entry().value,
          "cleared",
        );
        await stage("accepted " + reply);
      };
      await select(3);
      await shot(6);
      await send("解释这个方法", "FIRST");
      await shot(7);
      await sleep(600);
      const r = text("FIRST").getBoundingClientRect(),
        x = r.left + 1,
        y = r.top + r.height / 2;
      await mouse("mouseMoved", x, y);
      await mouse("mousePressed", x, y);
      for (let i = 1; i <= 10; i++)
        await input("dispatchMouseEvent", {
          type: "mouseMoved",
          x: x + 5.8 * i,
          y,
          button: "left",
          buttons: 1,
        });
      await mouse("mouseReleased", x + 58, y);
      await button("引用到输入框");
      await button("添加到会话");
      await wait(() => btn("去掉这条引用"), "manual chip");
      await shot(8);
      await send("引用回复", "PLAIN");
      await wait(() => !btn("去掉这条引用"), "manual removed");
      await shot(9);
      await stage("manual quote cleared");
      await select(4);
      await click(entry, "composer");
      await insert("重试");
      await sleep(250);
      rejectOnce = true;
      await button("发送");
      await wait(
        () => document.body.innerText.includes("当前代码引用已不可用"),
        "reject",
      );
      if (!btn("移除本次编辑器引用") || entry().value !== "重试")
        throw Error("rejection lost draft");
      await shot(10);
      await stage("reject retained");

      await click(entry, "retry composer");
      await button("发送");
      await wait(() => text("NEXT"), "retry");
      await wait(
        () => !btn("移除本次编辑器引用") && !entry().value,
        "cleared retry",
      );
      if (JSON.stringify(counts) !== "[1,0,1]")
        throw Error("wrong counts " + counts);
      await shot(11);
      await stage("composer passed counts=1,0,1", true);
      return;
    }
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
    await insert("ISysUserService.java");
    const hit = () => all(dialog + '[role="option"]').find(el => el.textContent.includes("ISysUserService.java"));
    await wait(hit, "ISysUserService result");
    await click(hit, "service file");
    if (field()) await press("Enter","Enter",13);
    await wait(() => row("public interface ISysUserService"), "source editor");
    await stage("public source loaded");
    await shot(7);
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
    for (let n=0;n<400&&!arrow();n++) await sleep(100);
    await shot(8);
    if (!arrow()) throw Error("no implementation arrow");
    await stage("public implementation arrow present");
    await click(arrow,"public implementation arrow");
    await wait(() => row("selectUserById(Long userId)") && row("return userMapper.selectUserById(userId);"),"implementation");
    await shot(9);
    await stage("public Java real editor 52 to 127 passed trusted="+trusted,true);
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
