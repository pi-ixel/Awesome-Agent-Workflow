const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { availableParallelism } = require("node:os");
const { setTimeout: wait } = require("node:timers/promises");
const { expect } = require("@playwright/test");

async function verifyPanelMotion({
  main,
  browser,
  editor,
  project,
  desktopPid,
}) {
  await main.setViewportSize({ width: 1716, height: 890 });
  await main
    .getByRole("separator", { name: "调整右栏宽度" })
    .evaluate((node, key) => {
      const width = node
        .closest("[data-panel-dragging]")
        .getBoundingClientRect().width;
      globalThis.optimizationFixture.workbench.panels
        .getState()
        .resize(key, 1000 / width);
    }, project);
  await expect(editor.locator("#canvas .sheet")).toBeVisible();
  await editor
    .locator(".layout[data-pptx-drawers]")
    .evaluate(async (layout) => {
      const check = (ok, message) => {
        if (!ok) throw new Error(message);
      };
      const canvas = layout.querySelector(".center");
      const size = () => canvas.clientWidth;
      const toggle = (id) => document.getElementById(id);
      const paint = () =>
        new Promise((resolve) => requestAnimationFrame(resolve));
      const settle = async (node) => {
        await node.getAnimations()[0]?.finished;
        await paint();
      };
      for (const [id, button, direction] of [
        ["slideList", "toggleThumbnails", -1],
        ["inspector", "footerInspector", 1],
      ]) {
        const panel = toggle(id);
        const trigger = toggle(button);
        if (panel.hidden) {
          trigger.click();
          await settle(panel);
        }
        const before = size();
        trigger.click();
        const exiting = panel.getAnimations()[0];
        check(
          exiting?.effect.getTiming().duration === 180,
          id + " exit duration",
        );
        const end = exiting.effect.getKeyframes()[1].translate;
        check(
          Math.sign(parseFloat(end)) === direction,
          id + " exits through its own edge",
        );
        exiting.currentTime = 70;
        const halfway = panel.getBoundingClientRect().left;
        check(
          size() === before && panel.inert && !panel.hidden,
          id + " keeps canvas fixed",
        );
        trigger.click();
        panel.getAnimations()[0].currentTime = 0;
        check(
          Math.abs(panel.getBoundingClientRect().left - halfway) < 1,
          id + " reversal jumps",
        );
        await settle(panel);
        check(
          size() === before && !panel.inert,
          id + " reversed close leaves layout intact",
        );
        trigger.click();
        await settle(panel);
        check(panel.hidden && size() > before, id + " settles closed");
        const expanded = size();
        trigger.click();
        check(
          !panel.hidden && size() === expanded,
          id + " entering leaves canvas fixed",
        );
        await settle(panel);
        check(size() === before, id + " settles open");
      }

      const marker = (group) =>
        document.querySelector(group + " .inspector-selection-marker");
      for (const [selector, section, group] of [
        ['[data-inspector-kind="text"]', "inspectorText", ".inspector-tabs"],
        ['[data-inspector-kind="shape"]', "inspectorPaint", ".inspector-tabs"],
        [
          '[data-inspector-panel="effects"]',
          "inspectorEffects",
          ".inspector-categories",
        ],
        [
          '[data-inspector-panel="frame"]',
          "inspectorFrame",
          ".inspector-categories",
        ],
      ]) {
        await paint();
        document.querySelector(selector).click();
        check(
          !toggle(section).hidden,
          section + " switches content immediately",
        );
        check(
          marker(group).getAnimations()[0]?.effect.getTiming().duration === 140,
          section + " animates the selection marker",
        );
        await settle(marker(group));
      }
    });

  const exercise = () =>
    editor.locator("#canvas").evaluate(async () => {
      const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
      for (let round = 0; round < 8; round += 1) {
        for (const selector of [
          "#toggleThumbnails",
          "#footerInspector",
          "#toggleThumbnails",
          "#footerInspector",
          '[data-inspector-kind="text"]',
          '[data-inspector-kind="shape"]',
          '[data-inspector-panel="effects"]',
          '[data-inspector-panel="frame"]',
        ]) {
          document.querySelector(selector).click();
          await pause();
        }
      }
    });

  await main
    .getByRole("separator", { name: "调整右栏宽度" })
    .evaluate((node, key) => {
      const width = node
        .closest("[data-panel-dragging]")
        .getBoundingClientRect().width;
      globalThis.optimizationFixture.workbench.panels
        .getState()
        .resize(key, 570 / width);
    }, project);
  await expect
    .poll(() => editor.locator("#canvas").evaluate(() => innerWidth))
    .toBeLessThan(631);
  await editor.locator(".layout").evaluate(async (layout) => {
    const panel = document.getElementById("inspector");
    const trigger = document.getElementById("footerInspector");
    const canvas = layout.querySelector(".center");
    const height = canvas.clientHeight;
    if (panel.offsetHeight < layout.clientHeight * 0.3) {
      throw new Error("窄栏属性面板没有占据预留空间");
    }
    trigger.click();
    if (canvas.clientHeight !== height)
      throw new Error("窄栏收起时画布提前改变高度");
    await panel.getAnimations()[0].finished;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (!panel.hidden || canvas.clientHeight <= height)
      throw new Error("窄栏收起后画布没有获得预留空间");
  });

  await main.emulateMedia({ reducedMotion: "reduce" });
  await editor.locator(".layout").evaluate((layout) => {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      throw new Error("编辑器未继承减少动态效果设置");
    }
    for (const [id, selector] of [
      ["slideList", "#toggleThumbnails"],
      ["inspector", "#footerInspector"],
    ]) {
      const panel = document.getElementById(id);
      const hidden = panel.hidden;
      document.querySelector(selector).click();
      if (panel.hidden === hidden || panel.getAnimations().length) {
        throw new Error(id + " did not switch immediately");
      }
      document.querySelector(selector).click();
    }
    for (const selector of [
      '[data-inspector-kind="text"]',
      '[data-inspector-kind="shape"]',
      '[data-inspector-panel="effects"]',
    ]) {
      document.querySelector(selector).click();
      if (
        [...layout.querySelectorAll(".inspector-selection-marker")].some(
          (marker) => marker.getAnimations().length,
        )
      ) {
        throw new Error("selection marker animated with reduced motion");
      }
    }
  });
  await main.emulateMedia({ reducedMotion: "no-preference" });
  await main
    .getByRole("separator", { name: "调整右栏宽度" })
    .evaluate((node, key) => {
      const width = node
        .closest("[data-panel-dragging]")
        .getBoundingClientRect().width;
      globalThis.optimizationFixture.workbench.panels
        .getState()
        .resize(key, 1000 / width);
    }, project);
  await editor.locator("#footerInspector").click();
  await expect(editor.locator("#inspector")).toBeVisible();
  await verifyCpu(browser, desktopPid, "PPTX 编辑器", exercise, {
    inclusive: true,
  });
}

async function verifyCpu(
  browser,
  desktopPid,
  label,
  exercise,
  { inclusive = false, page } = {},
) {
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const powershell = (script) =>
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", windowsHide: true },
    );
  const tree = JSON.parse(
    powershell(
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
    ),
  );
  const pids = new Set([desktopPid, ...processInfo.map(({ id }) => id)]);
  let previousSize;
  do {
    previousSize = pids.size;
    for (const { ProcessId, ParentProcessId } of tree) {
      if (pids.has(ParentProcessId)) pids.add(ProcessId);
    }
  } while (pids.size !== previousSize);

  const snapshot = () => {
    const [time, cpu] = powershell(`
      $time = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $cpu = 0
      foreach ($processId in ${[...pids].join(",")}) {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) { $cpu += $process.TotalProcessorTime.TotalMilliseconds }
      }
      "$time|$cpu"`)
      .trim()
      .split("|")
      .map(Number);
    return { time, cpu };
  };
  const averageCpu = (start, end) =>
    ((end.cpu - start.cpu) * 100) /
    ((end.time - start.time) * availableParallelism());
  const idleStart = snapshot();
  await wait(8000);
  const idleEnd = snapshot();
  let controlCpu;
  if (page) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const controlStart = snapshot();
    await exercise();
    controlCpu = averageCpu(controlStart, snapshot());
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  const activeStart = snapshot();
  await exercise();
  const activeEnd = snapshot();
  const idleCpu = averageCpu(idleStart, idleEnd);
  const activeCpu = averageCpu(activeStart, activeEnd);
  assert.ok(
    Number.isFinite(idleCpu) && Number.isFinite(activeCpu) && activeCpu > 0,
  );
  const incrementalCpu = activeCpu - (controlCpu ?? idleCpu);
  console.log(
    JSON.stringify({
      label,
      processes: pids.size,
      idleCpu,
      activeCpu,
      controlCpu,
      incrementalCpu,
    }),
  );
  assert.ok(
    inclusive ? incrementalCpu <= 1 : incrementalCpu < 1,
    label + "动效增加的 CPU 超过门槛",
  );
}

async function verifyWorkbenchSelection({
  main,
  browser,
  editor,
  desktopPid,
  origin,
  filename,
}) {
  await expect(editor.locator("#canvas .sheet")).toBeVisible();
  const tabs = main.getByRole("tablist", { name: "内容标签" });
  const files = tabs.locator('[data-side-pane-tab-id="files"]');
  const presentationId = await tabs
    .getByRole("tab", { name: filename })
    .getAttribute("data-side-pane-tab-id");
  const presentation = tabs.locator(
    `[data-side-pane-tab-id=${JSON.stringify(presentationId)}]`,
  );
  await main.emulateMedia({ reducedMotion: "no-preference" });
  await checkMotion(presentation, files, "left");
  await verifyCpu(
    browser,
    desktopPid,
    "右侧内容标签",
    () => switchRepeatedly(presentation, files),
    { page: main },
  );
  await main.goto(origin + "/tests/visual/treeMotionFixture.html?sessions");
  await main.getByRole("button", { name: /发布准备，2 个会话/ }).click();
  const first = main.getByRole("button", { name: /整理部署手册/ }).first();
  const second = main.getByRole("button", { name: /设计方案/ }).first();
  await checkMotion(first, second, "top");
  await verifyCpu(
    browser,
    desktopPid,
    "左侧会话",
    () => switchRepeatedly(second, first),
    { page: main },
  );
  await main.emulateMedia({ reducedMotion: "reduce" });
  await first.click();
  await expect(main.locator(".selection-slide")).toBeHidden();
}

async function checkMotion(from, to, axis) {
  await from.evaluate((node) => node.click());
  await expect(to).toBeVisible();
  await to.evaluate(async (node, axis) => {
    node.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const target = node.closest("[data-selection-key]");
    const host = target.closest(".isolate:has(> .selection-slide)");
    const marker = host.querySelector(".selection-slide");
    const animation = marker.getAnimations()[0];
    if (!animation) throw new Error("选中底色没有滑动");
    const keyframes = animation.effect.getKeyframes();
    const translation = new DOMMatrix(keyframes[0].transform);
    if (!(axis === "left" ? translation.m41 : translation.m42)) {
      throw new Error("选中底色移动方向错误");
    }
    await animation.finished;
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const settled = getComputedStyle(target).backgroundColor;
    if (settled === "rgba(0, 0, 0, 0)" || target.getAnimations().some(
      (motion) => motion.transitionProperty === "background-color",
    )) {
      throw new Error("选中底色在交接时仍处于渐变或透明状态");
    }
    if (!marker.hidden || target.hasAttribute("data-selection-sliding")) {
      throw new Error("选中底色未正确归位");
    }
  }, axis);
}

async function switchRepeatedly(first, second) {
  const other = await second.elementHandle();
  await first.evaluate(async (button, otherButton) => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 250));
    for (let i = 0; i < 24; i += 1) {
      button.click();
      await pause();
      otherButton.click();
      await pause();
    }
  }, other);
  await other.dispose();
}

async function verifyRibbonMotion(main, editor) {
  await main.emulateMedia({ reducedMotion: "no-preference" });
  await expect(editor.locator("#canvas .sheet")).toBeVisible();
  const ribbon = editor.locator(".toolbar-tabs");
  await expect(ribbon.locator(".inspector-selection-marker")).toHaveCSS(
    "width",
    "1px",
  );
  await ribbon.evaluate(async (tabs) => {
    const marker = tabs.firstElementChild;
    for (const kind of ["insertTools", "viewTools", "startTools"]) {
      const target = tabs.querySelector(`[data-tools="${kind}"]`);
      target.click();
      const animation = marker.getAnimations()[0];
      if (
        animation?.effect.getTiming().duration !== 140 ||
        !document.getElementById(kind).hasAttribute("data-current-tool-group")
      ) {
        throw new Error("功能区下划线应滑动，工具区应立即切换");
      }
      await animation.finished;
    }
  });
  await main.emulateMedia({ reducedMotion: "reduce" });
  await ribbon.getByRole("button", { name: "开始" }).press("ArrowRight");
  await expect(ribbon.getByRole("button", { name: "插入" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  assert.equal(
    await ribbon
      .locator(".inspector-selection-marker")
      .evaluate((marker) => marker.getAnimations().length),
    0,
  );
}

module.exports = {
  verifyPanelMotion,
  verifyRibbonMotion,
  verifyWorkbenchSelection,
};
