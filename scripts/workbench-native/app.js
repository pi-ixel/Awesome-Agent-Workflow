/* global document, window, devicePixelRatio */
import { dragQuote } from "./drag-quote.js";
import { rebindCarets } from "./rebind.js";
import { verifyConflict } from "./conflict.js";
import { interceptSave, verifyInFlight } from "./save-flight.js";
import { focusSameStart, openCodeSettings, verifyToggle } from "./toggle.js";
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
  dialogHost.pickDirectory = () => Promise.resolve(root);
  await stage("shell starting");
  const counts = [];
  let rejectOnce = false;
  let saveGate;
  Context.prototype.provide = function (name, service) {
    if (mode === "composer" && name === "host") {
      Reflect.deleteProperty(Context.prototype, "provide");
      saveGate = interceptSave(service.files);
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
      h.addDir(root);
      h.scriptCommand("icode", ["--version"], {
        code: 0,
        stdout: "1.0.0",
        stderr: "",
      });
      return h;
    },
    appearanceRoot: document.documentElement,
    suppressNativeContextMenu: true,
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
    const deadline = window.performance.now() + 7500;
    do {
      const val = op();
      if (val) return val;
      await sleep(32);
    } while (window.performance.now() < deadline);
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
  const paint = () => new Promise(resolve =>
    window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
  );
  // Keep real input and wait for a settled position instead of delaying every gesture.
  const stableTarget = async (op, label) => {
    let prior;
    return wait(() => {
      const el = op();
      const box = el?.getBoundingClientRect();
      if (!box?.width || !box.height) {
        prior = undefined;
        return false;
      }
      if (prior && ["x", "y", "width", "height"].every(key => box[key] === prior[key]))
        return el;
      prior = box;
      return false;
    }, label);
  };
  const move = async (el, dx, clicking = false) => {
    const r = el.getBoundingClientRect();
    let x = r.left + (dx ?? r.width / 2),
      y = r.top + r.height / 2;
    await mouse("mouseMoved", x, y);
    if (clicking) await paint();
    else await sleep(125);
    return [x, y];
  };
  async function click(op, label, dx) {
    let el = await stableTarget(op, label);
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
    const [x, y] = await move(el, dx, true);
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
    await paint();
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
    // Search callers already verify focus, presentation and dismissal after dispatch.
    if (code === "Escape" || (code === "KeyF" && modifiers === 10)) await paint();
    else await sleep(230);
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
    if (mode.startsWith("reopen-")) {
      const enabled = mode === "reopen-on";
      const master = () => document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
      await wait(() => btn("设置") && text("fixture"), "restored synthetic workspace");
      await move(await wait(() => text("fixture"), "restored project"));
      await button("浏览项目文件");
      await file("Same.java");
      // 重启恢复阅读位置后，第 3 行有可能在 CodeMirror 的可视范围之外。
      const source = await wait(() => {
        const view = editor();
        const doc = view?.state.doc;
        return doc?.lines >= 3 && doc.line(2).text === "public interface Same {" && view;
      }, "Same.java loaded after restart");
      const restoredLine = source.state.doc.lineAt(source.state.selection.main.head).number;
      await stage(mode + " restored Same.java line=" + restoredLine);
      await focusSameStart({ click, lines, press });
      const arrow = () => all('[data-code-gutter-line="3"] button.code-relation')[0];
      await wait(() => lines().some(el => el.textContent.trim() === "void middle();"), "source after restart");
      await button("设置");
      await openCodeSettings({ all, click, wait });
      await wait(() => master() && !master().disabled && master().checked === enabled, "persisted toggle");
      await stage(mode + " restored setting");
      await wait(() => document.body.innerText.includes("当前工作区已授权") === enabled, "project authorization after opening");
      await shot(9);
      await button("关闭设置");
      if (enabled) {
        await click(arrow, "restored arrow");
        await wait(() => lines().some(el => el.textContent.trim() === "public void middle() {}"), "implementation after restart");
        // Keep the existing search, paging and focus checks in editor-on.
        // This separate process has a fresh search box and its own frame 11.
        const dialog = '[role="dialog"][aria-label="项目内容搜索"] ';
        const field = () => all(dialog + 'textarea[aria-label="搜索内容"]')[0];
        const query = "public interface Same {\n    void middle();";
        await press("F", "KeyF", 70, 10);
        await wait(() => field() && document.activeElement === field(), "multiline search focus");
        let trustedInput = false;
        field().addEventListener("input", (e) => { trustedInput = e.isTrusted; }, { once: true });
        await insert(query);
        await wait(() => trustedInput && field()?.value === query, "trusted multiline input");
        await wait(() => all(dialog + '[role="option"][aria-selected="true"]')
          .some(el => el.title === "Same.java:2:1"), "multiline match");
        await wait(() => all(dialog + '[aria-label="代码预览"] mark')
          .map(el => el.textContent).join("\n") === query, "multiline preview");
        const box = field().getBoundingClientRect();
        let right = box.right;
        for (const label of ["清空搜索内容", "区分大小写", "全字匹配", "正则表达式"]) {
          const control = all(dialog + 'button[aria-label="' + label + '"]')[0];
          const rect = control.getBoundingClientRect();
          if (rect.left < right - 0.5 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1 ||
              rect.width <= 0 || rect.right > window.innerWidth || control.dataset.hint !== label)
            throw Error("multiline search layout " + label);
          right = rect.right;
        }
        await shot(11);
        const currentEditor = editor;
        const prior = currentEditor();
        const matches = (editor) => {
          const range = editor?.state.selection.main;
          return !!range && editor.state.sliceDoc(range.from, range.to) === query;
        };
        const proof = () => {
          const selection = document.getSelection();
          const current = currentEditor();
          return {
            closed: !field(), changed: current !== prior, previous: matches(prior),
            model: matches(current), focused: !!current?.hasFocus,
            exact: selection?.toString() === query,
            anchor: lines().some(el => el.contains(selection?.anchorNode)),
            head: lines().some(el => el.contains(selection?.focusNode)),
          };
        };
        await press("Enter", "Enter", 13);
        try {
          await wait(() => {
            const state = proof();
            return state.closed && state.model && state.exact && state.anchor && state.head;
          }, "multiline editor selection");
        } finally {
          await stage("multiline endpoints " + JSON.stringify(proof()));
        }
        await stage("multiline project search input preview and full selection passed");

        // Each WebView2 input stays under the existing command budget.
        // Verify the actual search field and preview on both sides of 2 KiB.
        await press("F", "KeyF", 70, 10);
        await wait(() => field() && document.activeElement === field(), "long literal focus");
        await press("a", "KeyA", 65, 2);
        const half = "界".repeat(341);
        const at = half + half + "ab";
        const after = at + "c";
        const boundary = (value, count) => {
          const hits = all(dialog + '[role="option"]');
          return field()?.value === value && hits.length === count && hits.every((row, i) =>
            row.title === "TextBoundary.java:" + (i + 1) + ":3" &&
            row.querySelector('[aria-label="仅显示匹配前缀"]'));
        };
        const highlight = () => all(dialog + '[aria-label="代码预览"] mark')[0]?.textContent;
        await insert(half);
        await insert(half + "ab");
        await wait(() => boundary(at, 2) && highlight() === at, "2048 UTF-8 bytes two matches");
        await insert("c");
        await wait(() => boundary(after, 1) && /^界+…界+abc$/.test(highlight()), "2049 UTF-8 bytes one match");
        await shot(12);
        await press("Enter", "Enter", 13);
        await wait(() => {
          const editor = currentEditor();
          const range = editor?.state.selection.main;
          return !field() && range?.from === 2 && editor.state.sliceDoc(range.from, range.to) === after &&
            document.getSelection()?.toString() === after;
        }, "long literal full selection");
        await stage("project search UTF-8 2048=2 and 2049=1 complete selection passed");
        await button("设置");
        await openCodeSettings({ all, click, wait });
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
      await wait(() => fileRow(3) && fileRow(4), "editor");
      await sleep(700);
      await shot(5);
      const entry = () => all('[aria-label="消息输入框"]')[0];
      const annotationVisible = () =>
        !!btn("批注") || !!btn("添加批注") ||
        all('[role="menuitem"]').some(el =>
          [el.ariaLabel, el.innerText.trim()].some(label => label === "批注" || label === "添加批注"),
        );
      const action = () => all('[data-menu-item="quote"]')[0];
      const rightClick = async (point, disabled) => {
        let trustedContext = false;
        document.addEventListener("contextmenu", event => {
          trustedContext = event.isTrusted && event.button === 2;
        }, { capture: true, once: true });
        for (const type of ["mousePressed", "mouseReleased"]) {
          await input("dispatchMouseEvent", {
            ...point, type, button: "right", buttons: type === "mousePressed" ? 2 : 0, clickCount: 1,
          });
        }
        const item = await wait(action, "quote menu");
        if (!trustedContext || item.disabled !== disabled || item.innerText.trim() !== "引用到聊天")
          throw Error("invalid editor quote availability");
      };
      const initial = fileRow(3).getBoundingClientRect();
      await rightClick({ x: initial.left + 32, y: initial.top + 5 }, true);
      const view = editor();
      if (!view.state.selection.main.empty || view.state.doc.lineAt(view.state.selection.main.head).number !== 3)
        throw Error("right click without selection did not place caret");
      await press("Escape", "Escape", 27);
      await wait(() => !action(), "dismiss unselected context menu");
      await stage("trusted unselected editor context menu");
      const select = async (n, quote = true) => {
        await click(() => fileRow(n), "line" + n, 32);
        const line = fileRow(n);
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
        await sleep(250);
        if (btn("移除本次编辑器引用") || !btn("批注") || action()) throw Error("expected only floating annotation on selection");
        if (!quote) return;
        const run = [...document.getSelection().getRangeAt(0).getClientRects()]
          .find(r => r.width > 8 && r.height > 0);
        if (!run) throw Error("no selection rect for quote");
        const point = { x: run.left + run.width / 2, y: run.top + run.height / 2 };
        await rightClick(point, false);
        await click(action, "explicit quote menu");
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
      await click(() => fileRow(3), "focus editor for quote check", 32);
      await press("f", "KeyF", 70, 2);
      const query = () => all('input[aria-label="搜索当前文件"]')[0];
      await wait(() => query() && document.activeElement === query(), "find with composer");
      await insert("findFirst");
      await wait(() => all(".cm-searchMatch-selected").length, "generated hit");
      await sleep(250);
      if (!entry() || entry().value || btn("移除本次编辑器引用") || annotationVisible())
        throw Error("implicit action from find hit");
      await select(3);
      await wait(() => query() && btn("移除本次编辑器引用"), "explicit quote while finding");
      await button("关闭查找");
      await stage("after close query=" + !!query() + " quoted=" + !!btn("移除本次编辑器引用"));
      await wait(() => !query() && btn("移除本次编辑器引用"), "quote retained after closing find");
      await stage("find hit and drag silent until explicit quote");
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
      const chip = () => !!btn("移除本次编辑器引用");
      const plain = async (msg) => {
        await click(entry, "plain composer");
        await insert(msg);
        await sleep(250);
        if (chip() || entry().value !== msg) throw Error("unexpected reference before plain send");
        const previous = text("PLAIN");
        const before = counts.length;
        await button("发送");
        await wait(() => counts.length === before + 1, "plain request");
        if (counts[before] !== 0) throw Error("plain payload included editor context");
        await wait(() => text("PLAIN") && text("PLAIN") !== previous, "new plain reply");
        await wait(() => btn("发送") && !entry().value, "plain reply complete");
        await sleep(600);
        return chip();
      };
      await select(3);
      await button("移除本次编辑器引用");
      const revived = await plain("你好");
      await stage("removed selection revived=" + revived);
      await shot(12);

      // A click moves the caret. It is not a request to attach source.
      await click(() => fileRow(4), "cursor only", 25);
      await click(entry, "blur source");
      await sleep(500);
      const cursor = chip();
      await stage("cursor only chip=" + cursor);
      if (cursor || revived) throw Error("stale reference after plain reply or caret");
      if (await plain("再见")) throw Error("caret appeared after reply");
      await file("Other.java");
      await wait(() => lines().some(el => el.textContent.includes("class Other")), "fresh view");
      await click(entry, "composer after remount");
      await sleep(700);
      if (chip()) throw Error("reference appeared on passive mount");
      if (JSON.stringify(counts) !== "[1,0,1,0,0]") throw Error("wrong final counts " + counts);
      await shot(13);
      await file("SysUserServiceImpl.java");
      await wait(() => fileRow(3)?.textContent.trim() === "import java.util.ArrayList;", "RuoYi source");
      await select(3, false);
      await dragQuote({ entry, mouse, input, sleep, wait, chip });
      await send("解释拖入的代码", "DROPPED");
      if (await plain("继续")) throw Error("dragged reference revived");
      if (counts.join() !== "1,0,1,0,0,1,0") throw Error("wrong drag counts " + counts);
      await verifyInFlight(saveGate, { all, btn, button, click, editor, file, insert, lines, press, shot, sleep, stage, wait });
      await stage("composer passed counts=1,0,1,0,0,1,0 trusted RuoYi drop", true);
      return;
    }
    await button("设置");
    await openCodeSettings({ all, click, wait });
    await sleep(500);
    await shot(12);
    const toggle = () =>
      document.querySelector('input[aria-label="本地自动保存"]');
    await wait(toggle, "autosave");
    if (toggle().checked)
      await click(() => toggle().closest("label"), "autosave off");
    if (toggle().checked) throw Error("autosave still on");
    await shot(13);
    await openCodeSettings({ all, click, wait });
    await sleep(800);
    await shot(15);
    const master = () =>
      document.querySelector('input[aria-label="本地代码导航与全文搜索"]');
    if (mode === "editor-on") {
      await wait(() => master() && !master().disabled, "fresh switch");
      if (master().checked) throw Error("expected code intelligence off in fresh profile");
      // Frame 15 marks the start of the off-state sampling window.
      await sleep(1000);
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
    let finishSearchSamples;
    const on = mode === "editor-on";
    if (
      master().checked !== on ||
      document.body.innerText.includes("当前工作区已授权") !== on
    )
      throw Error("authorization not ready");
    await button("关闭设置");
    if (on) {
      await wait(() => !document.querySelector('[aria-modal="true"]'), "settings dismissed before search");
      const keys = [];
      const observe = (event) => keys.push(event);
      window.addEventListener("keydown", observe, true);
      try {
        await pressDoubleShift(input, sleep);
        if (document.querySelector('[role="dialog"][aria-label="全局搜索"]'))
          throw Error("double Shift opened without files");
        await press("F", "KeyF", 70, 10);
        if (keys.map(event => event.code).join() !== "ShiftLeft,ShiftLeft,KeyF" ||
          keys.some(event => !event.isTrusted || event.defaultPrevented) ||
          document.querySelector('[role="dialog"][aria-label="项目内容搜索"]'))
          throw Error("search shortcuts captured without files");
      } finally {
        window.removeEventListener("keydown", observe, true);
      }
      await stage("no project search before opening files");
    }
    await move(await wait(() => text("fixture"), "project"));
    await button("浏览项目文件");
    await verifyTreeSearch({ on, all, click, input, press, sleep, stage, wait });
    const project = () => document.querySelector('[role="dialog"][aria-label="项目内容搜索"] textarea[aria-label="搜索内容"]');
    const local = () => document.querySelector('input[placeholder="搜索当前文件"], .cm-search input');
    const globalField = () => document.querySelector('[role="dialog"][aria-label="全局搜索"] input[aria-label="全局搜索"]');
    let sample = 0, globalSample = 0;
    const measure = async (field, startEvent, trigger, label) => {
      if (project() || globalField() || !document.activeElement?.matches(".cm-content"))
        throw Error(label + " must start in editor");
      const ready = () => {
        const el = field();
        if (!el || el !== document.activeElement || el.disabled || el.readOnly ||
            el.matches('[aria-disabled="true"], [inert] *') || local()) return false;
        const box = el.getBoundingClientRect();
        return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          box.width > 0 && box.height > 0 &&
          document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === el;
      };
      let elapsed;
      const start = (e) => {
        if (!e.isTrusted || e.isComposing || e.repeat ||
            !e.target?.matches(".cm-content") || !startEvent(e)) return;
        observeSearch = undefined;
        const at = e.timeStamp;
        // Allow a paint between two consecutive valid, focused frames.
        let previous = false;
        const frame = () => {
          const visible = ready();
          const ms = window.performance.now() - at;
          if (visible && previous) elapsed = ms;
          else if (ms < 5000) {
            previous = visible;
            window.requestAnimationFrame(frame);
          }
        };
        window.requestAnimationFrame(frame);
      };
      observeSearch = start;
      try {
        await trigger();
        if (observeSearch) throw Error("missing trusted " + label + " input");
        await wait(() => elapsed !== undefined && ready(), "painted focused " + label);
      } finally {
        observeSearch = undefined;
      }
      return elapsed;
    };
    const projectKey = async (key = "F") => {
      const elapsed = await measure(project,
        e => e.type === "keydown" && e.ctrlKey && e.shiftKey && e.code === "KeyF",
        () => press(key, "KeyF", 70, 10), "project search");
      await stage("ux-project-search " + sample++ + " " + Math.ceil(elapsed * 1000));
    };
    const doubleShift = async () => {
      let releases = 0;
      const elapsed = await measure(globalField,
        e => e.type === "keyup" && e.key === "Shift" && ++releases === 2,
        async () => {
          for (let tap = 0; tap < 2; tap++) {
            for (const type of ["rawKeyDown", "keyUp"])
              await input("dispatchKeyEvent", {
                type, key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16,
                modifiers: type === "keyUp" ? 0 : 8,
              });
            await sleep(65);
          }
        }, "global search");
      if (project()) throw Error("double Shift opened project search");
      await stage("ux-global-search " + globalSample++ + " " + Math.ceil(elapsed * 1000));
    };
    if (on) await checkArrowCenter({ projectKey, doubleShift, button, press, insert, lines, all, btn, click, file, input, shot, sleep, stage, wait });
    await file("SysUserMapper.java");
    await wait(() => fileRow(1) && editor().state.doc.lines >= 13, "editor");
    await sleep(600);
    await shot(4);
    const first = editor().state.doc.line(1).text;
    const before = editor().state.doc.line(12).text;
    await click(() => fileRow(12), "line12", 32);
    const report = async (phase) => {
      const selection = document.getSelection();
      const node = selection?.focusNode;
      const elem = node?.nodeType === 1 ? node : node?.parentElement;
      await stage(
        phase + " row=" + (elem?.closest(".cm-line")?.dataset.fileLine ?? "-") +
          " offset=" + selection?.focusOffset +
          " active=" + String(document.activeElement?.className).slice(0, 65) +
          " editable=" + fileRow(12).isContentEditable +
          " Z=" + (lines().find(line => line.textContent.includes("Z"))?.dataset.fileLine ?? "-"),
      );
    };
    await report("before");
    await insert("Z");
    await sleep(350);
    await report("after");
    if (editor().state.doc.line(1).text !== first || !fileRow(12).innerText.includes("Z"))
      throw Error("wrong caret");
    await shot(5);
    await button("设置");
    await wait(() => btn("关闭设置"), "settings");
    await shot(6);
    await button("关闭设置");
    await file("Other.java");
    await wait(() => fileRow(1)?.innerText.includes("Other"), "other");
    await file("SysUserMapper.java");
    await wait(() => fileRow(12)?.innerText.includes("Z"), "retained");
    await shot(7);
    await click(() => fileRow(12), "refocus", 35);
    await press("z", "KeyZ", 90, 2);
    await wait(() => fileRow(12)?.innerText === before, "undo after switch");
    await shot(10);
    if (on) {
      const focusEditor = async () => {
        await click(() => fileRow(12), "focus editor body for search", 35);
        await wait(() => document.activeElement?.matches(".cm-content"), "focused editor body");
      };
      const openProject = async (key) => {
        await projectKey(key);
        await wait(() => project() && document.activeElement === project(), "project search from editor " + key);
        if (local()) throw Error("project shortcut opened local find");
        await press("Escape", "Escape", 27);
        await wait(() => !project(), "project search closed");
      };
      await focusEditor();
      await openProject("F");
      await focusEditor();
      await insert("中文");
      await wait(() => fileRow(12).innerText.includes("中文"), "text committed");
      await focusEditor();
      await openProject("f");
      await focusEditor();
      await press("z", "KeyZ", 90, 2);
      await wait(() => fileRow(12).innerText === before, "undo after project search");
      await focusEditor();
      await press("f", "KeyF", 70, 2);
      await wait(() => local() && document.activeElement === local(), "local find from editor");
      if (project()) throw Error("local shortcut opened project search");
      await insert("priorQuery");
      await wait(() => local()?.value === "priorQuery", "initial find query");
      await focusEditor();
      await press("Home", "Home", 36);
      // Select through the last physical line, independently of wrapping and zoom.
      await press("End", "End", 35, 10);
      const selected = document.getSelection()?.toString() ?? "";
      await stage("find selected lines " + selected.split("\n").length);
      if (!selected.includes("\n")) throw Error("missing physical multiline selection");
      await press("f", "KeyF", 70, 2);
      await wait(() => local()?.value === "", "clear prior find query");
      await wait(() => document.activeElement === local(), "focus repeat find");
      await wait(() => btn("取消选区限定"), "repeat find scopes the new multiline selection");
      await press("Escape", "Escape", 27);
      await wait(() => !local(), "local find closed");
      // A wrapped line can be taller than the viewport. Hit-test the visible
      // source surface, not a DOM row index or the bounds of a whole line.
      const sourcePoint = () => {
        const content = lines()[0]?.closest(".cm-content");
        if (!content) return;
        const pane = content.closest(".cm-scroller").getBoundingClientRect();
        const rect = content.getBoundingClientRect();
        const x = (Math.max(rect.left, pane.left) + Math.min(rect.right, pane.right)) / 2;
        const y = (pane.top + pane.bottom) / 2;
        const line = document.elementFromPoint(x, y)?.closest(".cm-line");
        if (line && content.contains(line)) return [x, y];
      };
      const hoverSource = async () => {
        const point = await wait(sourcePoint, "visible source at EOF");
        await mouse("mouseMoved", ...point);
        await sleep(125);
        return point;
      };
      const focusVisible = async () => {
        const point = await hoverSource();
        const n = trusted;
        await mouse("mousePressed", ...point);
        await mouse("mouseReleased", ...point);
        await wait(() => trusted > n && document.activeElement?.matches(".cm-content"), "trusted editor focus at EOF");
      };
      await focusVisible();
      await press("f", "KeyF", 70, 2);
      await wait(() => local() && document.activeElement === local(), "focus file find");
      await hoverSource();
      await press("F", "KeyF", 70, 10);
      await wait(() => project() && document.activeElement === project(), "project search from file find");
      await press("Escape", "Escape", 27);
      await wait(() => !project() && local() && document.activeElement === local(), "return to file find");
      await press("Escape", "Escape", 27);
      await wait(() => !local(), "file find closed");
      // Ctrl+Shift+End leaves the viewport at EOF. Restore the first page through
      // the editor before clicking a virtualized gutter row in the next journey.
      await focusVisible();
      await press("Home", "Home", 36, 2);
      await wait(() => all(".cm-lineNumbers [data-annotation-line='1']")[0], "first page after scoped find");
      await stage("trusted focused editor CtrlShiftF upper lower and CtrlF passed");
      finishSearchSamples = async () => {
        while (sample < 21) {
          await focusEditor();
          await openProject("F");
        }
        while (globalSample < 21) {
          await focusEditor();
          await doubleShift();
          await press("Escape", "Escape", 27);
          await wait(() => !document.querySelector('[role="dialog"][aria-label="全局搜索"]'), "global search closed");
        }
        window.removeEventListener("keydown", observe, true);
        window.removeEventListener("keyup", observe, true);
      };
    }
    // Preserve the original first click and dirty-navigation journey above.
    const docText = () => editor().state.doc.toString().split("\n");
    const base = docText();
    const expected = base.map((line, i) => i === 2 || i === 3 ? "Q" + line : line);
    await click(() => all(".cm-lineNumbers [data-annotation-line='3']")[0], "start row three");
    await press("ArrowDown", "ArrowDown", 40, 3);
    await insert("Q");
    await wait(() => JSON.stringify(docText()) === JSON.stringify(expected), "two carets one input");
    await shot(27);
    await press("z", "KeyZ", 90, 2);
    await wait(() => JSON.stringify(docText()) === JSON.stringify(base) &&
      btn("保存文件")?.disabled && !all('[data-hint="修改尚未写入磁盘"]').length, "multi undo clean");
    await shot(28);
    await stage("multi input undo passed " + mode);
    await click(
      () => all(".cm-lineNumbers [data-annotation-line='7']")[0],
      "gutter7",
    );
    // In a narrow editor CM may virtualize row 1 while clicking the row 7 gutter.
    const row7 = () => fileRow(7)?.textContent;
    const original = "    void lineSeven();";
    await wait(() => row7() === original, "original physical row seven");
    await insert("M");
    await wait(() => row7() === "M" + original, "gutter insertion");
    await shot(11);
    await button("关闭 文件");
    await wait(() => btn("放弃修改"), "dirty dialog");
    await shot(8);
    await button("取消");
    await wait(() => row7() === "M" + original, "cancel retained");
    await shot(9);
    const saveTarget = btn("保存文件");
    if (!saveTarget || saveTarget.disabled || !all('[data-hint="修改尚未写入磁盘"]').length)
      throw Error("expected dirty document before save");
    let savedByClick = false;
    saveTarget.addEventListener("click", event => {
      savedByClick = event.isTrusted && event.composedPath().includes(saveTarget);
    }, {capture: true, once: true});
    await button("保存文件");
    if (!savedByClick) throw Error("save button missed");
    await sleep(600);
    if (trusted < 23) throw Error("missing clicks");
    await wait(
      () => btn("保存文件")?.disabled && !all('[data-hint="修改尚未写入磁盘"]').length,
      "saved before navigation",
    );
    if (mode === "editor-off") {
      await stage("editor-off saved before enabling navigation");
      await button("设置");
      await openCodeSettings({ all, click, wait });
      await wait(master, "code switch");
      if (master().checked || document.body.innerText.includes("当前工作区已授权"))
        throw Error("code changed during disabled checks");
      await clickTrack(master, "enable after editor-off");
      await wait(
        () => master()?.checked && document.body.innerText.includes("当前工作区已授权"),
        "authorized at 100%",
      );
      await stage("center code checked true authorized=true");
      await button("关闭设置");
      await checkArrowCenter({
        all, btn, click, file, input, shot, sleep, stage, wait, sameFile: true,
      });
      await checkFix({ all, click, file, lines, press, shot, stage, wait });
      await verifyToggle({ all, button, click, file, insert, lines, master, press, shot, wait, stage });
      await verifyConflict({ all, button, click, file, insert, lines, press, shot, wait, stage });
      await rebindCarets({ all, button, click, insert, lines, press, shot, wait, stage });
    }
    const { checkSelection } = await import("./selection.js");
    await checkSelection({ all, click, file, input, mouse, press, sleep, stage, wait, mode });
    if (on) await finishSearchSamples();
    await stage(mode + " passed trusted=" + trusted, true);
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
