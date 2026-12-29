import { checkAssistance } from "./assist.js";
/* global document, window, requestAnimationFrame, cancelAnimationFrame */
// Use only WebView2 input for interactions. Read the rendered row, not an
// estimated CodeMirror offset, to verify the viewport at fractional scaling.
export async function checkArrowCenter({
  all,
  btn,
  click,
  file,
  input,
  shot,
  sleep,
  stage,
  wait,
  button, press, insert, lines, projectKey, doubleShift,
  sameFile = false,
}) {
  const pane = () => all(".cm-scroller[data-code-scroll]")[0];
  const row = (text) =>
    all(".cm-content .cm-line").find((el) => el.textContent.trim() === text);
  const line = (n) =>
    pane()?.querySelector('.cm-lineNumbers [data-annotation-line="' + n + '"]');
  const rect = (el) => el.getBoundingClientRect();
  const middle = (el) => rect(el).top + rect(el).height / 2;
  const delta = (el) => middle(el) - rect(pane()).top - pane().clientHeight / 2;
  const toggle = () => all('[data-testid="full-view-toggle"]')[0];
  const tree = () => all('[role="tab"][data-side-pane-tab-id="files"]')[0];
  const clean = () => {
    if (
      !btn("保存文件")?.disabled ||
      all('[data-hint="修改尚未写入磁盘"]').length
    )
      throw Error("unexpected dirty navigation file");
  };
  const wheel = async (distance) => {
    const area = rect(pane());
    const x = area.left + area.width * 0.65,
      y = area.top + area.height / 2;
    if (!pane().contains(document.elementFromPoint(x, y)))
      throw Error("blocked scroll");
    await input("dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: Math.round(distance),
    });
    await sleep(350);
  };
  const arrow = (n) =>
    all('[data-code-gutter-line="' + n + '"] button.code-relation').find((b) =>
      b.ariaLabel?.startsWith("转到实现 "),
    );
  const history = async (name) =>
    click(
      () =>
        all(".code-history button").find(
          (b) => b.ariaLabel === name && !b.disabled,
        ),
      name,
    );

  const jump = "public void jump() {}";
  const picked = "public void pick() { /* B */ }";
  const measure = async (target, n, label, symbol, eof = false) => {
    await wait(() => row(target) && line(n), label);
    // Observe the initial layout and the settled layout after marker loading.
    for (const delay of [180, 600]) {
      await sleep(delay);
      const el = row(target);
      if (!el || !line(n)) throw Error("lost " + label);
      const error = delta(el);
      await stage(
        "center " +
          label +
          " line=" +
          n +
          " delta=" +
          error.toFixed(2) +
          " height=" +
          pane().clientHeight +
          " row=" +
          rect(el).height.toFixed(2),
      );
      const tolerance = rect(line(n)).height / 2 + 2;
      if (
        (!eof && Math.abs(error) > tolerance) ||
        Math.abs(middle(line(n)) - middle(el)) > 2
      )
        throw Error("off center " + label + " " + error.toFixed(2));
      if (eof) {
        const body = pane();
        const remaining = body.scrollHeight - body.clientHeight - body.scrollTop;
        const end = line(n + 1);
        if (
          !end || Math.abs(remaining) > 2 || error < tolerance ||
          rect(el).bottom > rect(body).top + body.clientHeight + 2 ||
          rect(end).bottom > rect(body).top + body.clientHeight + 2
        )
          throw Error("unclamped EOF " + remaining.toFixed(2));
        await stage("center EOF remaining=" + remaining.toFixed(2));
      }
      const selection = document.getSelection();
      if (
        !el.contains(selection?.focusNode) ||
        !selection.toString().includes(symbol)
      )
        throw Error("wrong selection " + label);
      clean();
    }
  };

  const originalTree = await wait(tree, "file tree tab");
  if (originalTree.getAttribute("aria-selected") !== "true")
    throw Error("inactive tree");
  const expand = toggle()?.getAttribute("aria-pressed") !== "true";
  if (expand) await click(toggle, "进入完整视图");
  await wait(
    () => toggle()?.getAttribute("aria-pressed") === "true",
    "expanded",
  );
  if (sameFile) {
    await file("Same.java");
    await wait(() => row("void middle();") && line(1) && arrow(3), "same source");
    clean();
    const original = pane();
    const offscreen = (n) => !line(n) || delta(line(n)) > pane().clientHeight / 2;
    if (original.scrollTop > 2 || !offscreen(147))
      throw Error("expected same-file target below viewport");
    await shot(14);
    await click(() => arrow(3), "same arrow");
    await measure("public void middle() {}", 147, "same", "middle");
    await wait(() => row("void tail();") && arrow(150), "EOF source");
    if (pane() !== original || !offscreen(281))
      throw Error("same-file view replaced or EOF already visible");
    await shot(17);
    await click(() => arrow(150), "EOF arrow");
    await measure("public void tail() {}", 281, "EOF", "tail", true);
    if (pane() !== original || tree()?.getAttribute("aria-selected") !== "true")
      throw Error("EOF did not stay in tree preview");
    await shot(18);
    if (expand) await click(toggle, "退出全屏视图");
    await wait(
      () => toggle()?.getAttribute("aria-pressed") === String(!expand),
      "restore same-file panel",
    );
    await stage("center passed same EOF clean");
    return;
  }
  await file("Port.java");
  await wait(() => row("public interface Port {") && line(1), "source top");
  await sleep(450);
  clean();
  if (
    pane().scrollTop > 2 ||
    (line(147) && delta(line(147)) < pane().clientHeight / 2)
  )
    throw Error("origin must start off screen");
  // Deliberately leave the source above center to distinguish history from a fresh jump.
  const h = rect(line(1)).height;
  for (let i = 0; i < 5; i++) {
    const offset = line(147)
      ? delta(line(147))
      : 146 * h - pane().scrollTop - pane().clientHeight / 2;
    const move = offset + pane().clientHeight * 0.18;
    if (line(147) && Math.abs(move) < h) break;
    await wheel(move);
  }
  await wait(
    () => row("void jump();") && arrow(147) && arrow(150),
    "two Java arrows",
  );
  const origin = delta(row("void jump();"));
  if (origin > -h || pane().scrollTop < pane().clientHeight)
    throw Error("source scroll");
  await shot(14);
  const hops = [];
  const onFocus = (event) => hops.push(event.target);
  const sourcePane = pane();
  let frame, destinationPane, paintFailure, firstOffset;
  function observePaint() {
    const current = pane();
    if (current !== sourcePane || destinationPane) {
      const el = row(jump);
      if (!current || !el || !current.contains(el))
        paintFailure ??= "blank or unformatted target";
      else {
        destinationPane ??= current;
        firstOffset ??= delta(el);
        if (current !== destinationPane || Math.abs(delta(el) - firstOffset) > 1)
          paintFailure ??= "target moved after first paint";
      }
    }
    frame = requestAnimationFrame(observePaint);
  }
  document.addEventListener("focusin", onFocus);
  frame = requestAnimationFrame(observePaint);
  try {
    await click(() => arrow(147), "direct arrow");
    await measure(jump, 183, "direct", "jump");
  } finally {
    cancelAnimationFrame(frame);
    document.removeEventListener("focusin", onFocus);
  }
  if (paintFailure || !destinationPane)
    throw Error(paintFailure ?? "destination paint not observed");
  await stage("direct arrow first frame delta=" + firstOffset.toFixed(2));
  const destination = row(jump)?.closest(".cm-content");
  if (!destination || document.activeElement !== destination ||
      hops.includes(destination.closest("aside")))
    throw Error("indirect arrow focus");
  await stage("direct arrow focused code");
  await shot(17);
  await wheel(pane().clientHeight * 0.22);
  const moved = pane().scrollTop;
  const displaced = row(jump) && delta(row(jump));
  if (!(displaced < -h)) throw Error("manual wheel did not move target");
  await sleep(700);
  if (Math.abs(pane().scrollTop - moved) > 2)
    throw Error("manual scroll reset");

  const restored = async (target, expected, label) => {
    await wait(
      () => row(target) && Math.abs(delta(row(target)) - expected) <= h,
      label,
    );
    await sleep(350);
    if (!row(target) || Math.abs(delta(row(target)) - expected) > h)
      throw Error("lost history " + label);
    clean();
    await stage(
      "center history " + label + " delta=" + delta(row(target)).toFixed(2),
    );
  };
  await history("后退");
  await restored("void jump();", origin, "back");
  await history("前进");
  await restored(jump, displaced, "forward");
  await history("后退");
  await restored("void jump();", origin, "return");
  const pick = () => row("void pick();");
  await click(pick, "focus pick declaration", 24);
  await press("End", "End", 35);
  const source = pick().closest(".cm-content");
  const beforeClose = pane().scrollTop;
  await click(() => arrow(150), "multi arrow");
  const choices = () =>
    all('[role="dialog"][aria-label="选择关联声明"] .route-file');
  await wait(() => choices().length === 2, "two implementations");
  const candidate = (n) =>
    choices().find((el) => el.textContent.trim() === String(n) && el.closest('[role="group"]')?.getAttribute("aria-label")?.endsWith("Impl.java"));
  if (!candidate(236) || !candidate(300))
    throw Error("wrong overload candidates");
  await press("Escape", "Escape", 27);
  await wait(() => !choices().length, "dismiss implementation choices");
  if (document.activeElement !== source || Math.abs(pane().scrollTop - beforeClose) > 2)
    throw Error("candidate Escape lost editor focus or viewport");
  await insert("Q");
  await wait(() => row("void pick();Q"), "type at original caret after Escape");
  await press("z", "KeyZ", 90, 2);
  await wait(() => pick() && arrow(150) && btn("保存文件")?.disabled, "undo candidate input");
  clean();
  await stage("candidate Escape typed and undone at original caret");
  await click(() => arrow(150), "reopen multi arrow");
  await wait(() => candidate(236) && candidate(300), "same candidates after undo");
  await shot(18);
  await click(() => candidate(300)?.closest("button"), "second implementation");
  await wait(() => candidate(300)?.closest("button") === document.activeElement, "selected second implementation");
  const previewChoice = () => all('[role="dialog"][aria-label="选择关联声明"] [aria-label="预览候选位置"]')[0];
  await click(previewChoice, "preview selected implementation");
  await wait(() => all('.candidate-body [aria-label="代码预览"] code').some(el =>
    el.textContent.trim() === picked), "only selected implementation preview");
  await click(previewChoice, "collapse implementation preview");
  await click(() => candidate(300)?.closest("button"), "refocus selected implementation");
  await press("Enter", "Enter", 13);
  await measure(picked, 300, "candidate", "pick");
  await shot(20);
  await click(() => row(picked), "focus Impl", 30);
  await press("6", "Digit6", 54, 1);
  await button("检查项目（当前语言）");
  const panel = '[role="dialog"][aria-label="当前文件问题"]';
  const groups = () => all(panel + ' [role="group"]');
  const has = (name) =>
    groups().find((el) => el.getAttribute("aria-label")?.endsWith(name));
  await wait(
    () => has("Caller.java") && has("Peer.java"),
    "both project groups",
  );
  const scope = (name) => all(panel + ' section[aria-label="' + name + '"]')[0];
  const project = scope("项目检查");
  const current = scope("当前文件");
  const projectBottom = project?.getBoundingClientRect().bottom;
  const fileTop = current?.getBoundingClientRect().top;
  await stage("problem scopes project bottom=" + projectBottom + " file top=" + fileTop);
  if (
    !project?.innerText.includes("项目检查") || !current?.innerText.includes("当前文件") ||
    !project.querySelector('input[aria-label="筛选本页项目问题"]') || current.querySelector("input") ||
    !(projectBottom < fileTop) ||
    !project.contains(has("Caller.java")) || !project.contains(has("Peer.java"))
  ) throw Error("problem scopes overlap or filter is outside the project results");
  await click(
    () => all(panel + ' input[aria-label="筛选本页项目问题"]')[0],
    "project filter",
  );
  await insert("peer.java");
  await wait(
    () =>
      groups().length === 1 &&
      has("Peer.java")?.textContent.includes(
        "Expected Boolean, received Integer",
      ),
    "filtered peer",
  );
  await press("ArrowDown", "ArrowDown", 40);
  await wait(
    () => has("Peer.java")?.contains(document.activeElement),
    "focused filtered result",
  );
  await shot(21);
  await press("F4", "F4", 115);
  await wait(
    () =>
      !all(panel).length &&
      lines().some((el) => el.textContent.includes("class Peer")),
    "F4 source",
  );
  await shot(22);
  await stage("Alt+6 project groups filtered F4 Peer passed");
  const peer = () => lines().find(el => el.textContent.includes("class Peer"));
  await click(peer, "focus Peer", 30);
  const editor = await wait(() => peer()?.closest(".cm-content"), "Peer editor");
  await wait(() => document.activeElement === editor, "Peer focus");
  const cancelSearch = async (label) => {
    await press("Escape", "Escape", 27);
    await wait(() => !all('[role="dialog"][aria-label="' + label + '"]').length, label + " closed");
    await wait(() => peer() && document.activeElement === editor, label + " focus restored");
  };
  await doubleShift();
  const global = '[role="dialog"][aria-label="全局搜索"] ';
  const globalInput = () => all(global + 'input[aria-label="全局搜索"]')[0];
  await wait(() => document.activeElement === globalInput(), "double Shift focus");
  await click(() => all(global + "button").find(b => b.innerText.trim() === "文件"), "files tab");
  await wait(() => document.activeElement === globalInput(), "files focus");
  await insert("SysUserMapper");
  const result = () => all(global + '[role="option"]').find(el => el.textContent.includes("SysUserMapper.java"));
  await wait(result, "global file");
  const previewButton = () => all(global + '[aria-label="预览搜索结果"]')[0];
  if (previewButton()?.getAttribute("aria-pressed") !== "true") {
    const dialog = all(global.trim())[0];
    if (dialog.offsetWidth > 560 || !previewButton()?.closest('[role="toolbar"]'))
      throw Error("global search compact layout");
    await click(result, "select without opening");
    await wait(() => result()?.getAttribute("aria-selected") === "true" &&
      document.activeElement === globalInput(), "single click keeps global search open");
    await click(previewButton, "enable preview");
  }
  await click(result, "file preview");
  await wait(() => all(global + '[aria-label="代码预览"] code').some(el => el.textContent.includes("findFirst")), "global preview");
  await shot(23);
  await cancelSearch("全局搜索");
  await projectKey();
  const content = '[role="dialog"][aria-label="项目内容搜索"] ';
  await wait(() => document.activeElement === all(content + 'textarea[aria-label="搜索内容"]')[0], "project search focus");
  const measureHit = async (sample, query, title) => {
    const field = all(content + 'textarea[aria-label="搜索内容"]')[0];
    const hit = () => field === document.activeElement && field.value === query &&
      all(content + '[role="listbox"] [role="option"][aria-selected="true"]').find(
        row => row.title === title && row.querySelector("mark")?.textContent === query,
      );
    if (!field || field !== document.activeElement || field.value === query)
      throw Error("search must start from another focused query");
    let at, previous, elapsed, frame;
    const paint = () => {
      const row = hit();
      if (row && !row.matches(':disabled, [aria-disabled="true"], [inert] *') &&
          row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
        const box = row.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && row.contains(document.elementFromPoint(
          box.left + box.width / 2, box.top + box.height / 2,
        ))) {
          if (previous === row) {
            elapsed = Math.ceil((window.performance.now() - at) * 1000);
            return;
          }
          previous = row;
        } else previous = undefined;
      } else previous = undefined;
      frame = window.requestAnimationFrame(paint);
    };
    const observe = e => {
      if (e.isTrusted && e.target === field && !e.isComposing &&
          document.activeElement === field && field.value === query && at === undefined) {
        at = e.timeStamp;
        frame = window.requestAnimationFrame(paint);
      }
    };
    await insert(query.slice(0, -1));
    if (field.value !== query.slice(0, -1)) throw Error("incomplete search prefix");
    window.addEventListener("input", observe, true);
    try {
      await insert(query.slice(-1));
      if (at === undefined) throw Error("no trusted final search input");
      await wait(() => elapsed && hit() === previous, "visible search result " + title);
    } finally {
      window.removeEventListener("input", observe, true);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    }
    await stage("ux-text-hit " + sample + " " + title + " " + elapsed);
  };
  await measureHit(0, "findFirst", "SysUserMapper.java:3:10");
  await wait(() => all(content + '[role="option"][aria-selected="true"]').some(el => el.title === "SysUserMapper.java:3:10"), "selected match");
  await wait(() => all(content + '[aria-label="代码预览"] mark').some(el => el.textContent === "findFirst"), "project preview");
  await shot(24);
  await cancelSearch("项目内容搜索");
  const searchField = () => all(content + 'textarea[aria-label="搜索内容"]')[0];
  const focused = () => document.activeElement === searchField();
  const matches = () => all(content + '[role="listbox"]')[0];
  const hit = (line) => all(content + '[role="option"]').find(el => el.title === "Paging.java:" + line + ":4");
  const turn = async (label, first) => {
    await click(() => all(content + "button").find(b => b.innerText.trim() === label && !b.disabled), label);
    await wait(() => hit(first)?.getAttribute("aria-selected") === "true", "page first " + first);
  };
  await projectKey();
  await wait(() => focused() && searchField().value === "findFirst", "restore search");
  await press("a", "KeyA", 65, 2);
  await insert("NativePageHit");
  await wait(() => hit(1) && hit(128) && !hit(129), "first 128");
  await turn("下一页", 129);
  await wait(() => hit(256) && !hit(257), "second 128");
  const box = matches().getBoundingClientRect();
  await input("dispatchMouseEvent", {
    type: "mouseWheel", x: box.left + 32, y: box.top + 45, deltaX: 0, deltaY: 540,
  });
  await wait(() => matches().scrollTop > 0, "results scroll");
  await sleep(400);
  const top = matches().scrollTop;
  await shot(25);
  await cancelSearch("项目内容搜索");
  await projectKey();
  await wait(() => focused() && hit(129) && Math.abs(matches().scrollTop - top) < 2, "restore page scroll");
  await turn("下一页", 257);
  await wait(() => hit(260) && !hit(256) && all(content + '[role="option"]').length === 4, "four remaining");
  await shot(26);
  await turn("上一页", 129);
  await cancelSearch("项目内容搜索");
  await stage("project search 128+128+4 wheel restore back passed");
  await projectKey();
  await wait(() => focused() && searchField().value === "NativePageHit", "warm search ready");
  for (let i = 1; i <= 20; i++) {
    await press("a", "KeyA", 65, 2);
    const line = 220 + i;
    await measureHit(i, "NativePageHit " + line, "Paging.java:" + line + ":4");
  }
  await cancelSearch("项目内容搜索");
  await press("Home", "Home", 36);
  await press("End", "End", 35, 8);
  const selection = await wait(() => {
    const text = document.getSelection()?.toString();
    return text?.includes("class Peer") && text;
  }, "explicit Peer selection");
  await projectKey();
  await wait(() => focused() && searchField().value === selection, "project search from editor selection");
  await cancelSearch("项目内容搜索");
  await press("ArrowLeft", "ArrowLeft", 37);
  await stage("double Shift and project search preview focus restored");
  if (tree()?.getAttribute("aria-selected") !== "true") {
    // Typing pins Port.java even after undo. Reveal the file tab before clicking its icon.
    const strip = tree().closest("[data-side-pane-tabs-viewport]");
    if (strip.scrollLeft > 0) {
      const area = rect(strip);
      await input("dispatchMouseEvent", {
        type: "mouseWheel", x: area.left + area.width / 2, y: middle(strip),
        deltaX: -strip.scrollWidth, deltaY: 0,
      });
      await wait(() => strip.scrollLeft < 1, "file tab visible");
    }
    await click(tree, "return file tree", 14);
  }
  await wait(
    () => tree()?.getAttribute("aria-selected") === "true",
    "tree restored",
  );
  await checkAssistance({ all, click, file, input, lines, press, shot, stage, wait });
  if (expand) await click(toggle, "退出全屏视图");
  await wait(
    () => toggle()?.getAttribute("aria-pressed") === String(!expand),
    "restore panel",
  );
  await sleep(450);
  await stage("center passed direct candidate history wheel clean");
}
