const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { availableParallelism } = require("node:os");
const { setTimeout: wait } = require("node:timers/promises");
const { expect } = require("@playwright/test");

async function verifyPaneResize({ main, browser, iframe, editor, project, desktopPid }) {
  await main.setViewportSize({ width: 1716, height: 890 });
  const divider = main.getByRole("separator", { name: "调整右栏宽度" });
  const conversation = main.locator("[data-workbench-conversation]");
  await expect(divider).toBeVisible();
  await divider.evaluate((node, key) => {
    const width = node.closest("[data-panel-dragging]").getBoundingClientRect().width;
    globalThis.optimizationFixture.workbench.panels.getState().resize(key, 1000 / width);
  }, project);
  const canvas = editor.locator("#canvas .sheet");
  await expect(canvas).toBeVisible();
  const source = await iframe.getAttribute("src");
  if (await editor.locator("#inspector").isHidden()) {
    await editor.locator('button[data-tools="viewTools"]').click();
    await editor.locator("#toggleInspector").click();
    await editor.locator('button[data-tools="startTools"]').click();
  }
  await expect(editor.locator("#inspector")).toBeVisible();
  const cdp = await browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  await cdp.detach();
  const input = await main.context().newCDPSession(main);
  const types = new Map(processInfo.map(({ id, type }) => [id, type]));
  types.set(desktopPid, "desktop");
  const processes = JSON.parse(execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress",
  ], { encoding: "utf8", windowsHide: true }));
  let previousSize;
  do {
    previousSize = types.size;
    for (const { ProcessId, ParentProcessId, Name } of processes) {
      if (!types.has(ProcessId) && types.has(ParentProcessId)) types.set(ProcessId, Name);
    }
  } while (types.size !== previousSize);
  const ids = [...types.keys()];
  const command = `
    $processes = foreach ($processId in ${ids.join(",")}) {
      try { [Diagnostics.Process]::GetProcessById($processId) } catch {}
    }
    while ($true) {
      $values = foreach ($process in $processes) {
        try {
          $process.Refresh()
          "$($process.Id),$($process.TotalProcessorTime.TotalMilliseconds),$($process.PrivateMemorySize64)"
        } catch {}
      }
      [Console]::WriteLine(([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString() + "|" + ($values -join "|")))
      [Threading.Thread]::Sleep(75)
    }`;
  const monitor = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command],
    { windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  const samples = [];
  let remainder = "";
  monitor.stdout.on("data", (chunk) => {
    const lines = (remainder + chunk.toString()).split(/\r?\n/);
    remainder = lines.pop();
    for (const line of lines) {
      const [time, ...entries] = line.split("|");
      samples.push({ time: Number(time), processes: entries.map((entry) => entry.split(",").map(Number)) });
    }
  });
  try {
    await expect.poll(() => samples.length).toBeGreaterThan(2);
    const idleStart = Date.now();
    await wait(2100);
    const idleEnd = Date.now();
    const bounds = await divider.boundingBox();
    assert.ok(bounds);
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    // 直接发送 Chromium 鼠标事件，避免通用拖放驱动每步向所有 frame 注入监听器。
    const move = (position, buttons) => input.send("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: position, y, button: buttons ? "left" : "none", buttons,
      force: buttons ? 0.5 : 0,
    });
    await move(x, 0);
    const ranges = [];
    for (let round = 0; round < 3; round += 1) {
      const conversationTravel = await conversation.evaluateHandle((pane) => {
        const sample = { minWidth: Infinity, maxWidth: 0, frames: [], active: true };
        sample.observer = new ResizeObserver(([entry]) => {
          sample.minWidth = Math.min(sample.minWidth, entry.contentRect.width);
          sample.maxWidth = Math.max(sample.maxWidth, entry.contentRect.width);
        });
        sample.observer.observe(pane);
        const tick = (time) => {
          sample.frames.push(performance.timeOrigin + time);
          if (sample.active) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        return sample;
      });
      await canvas.evaluate(() => {
        const sample = { frames: [], active: true, minWidth: Infinity, maxWidth: 0 };
        window.dragPerf = sample;
        sample.observer = new ResizeObserver(([entry]) => {
          // 外层视口固定时，行程按编辑器已应用的面板宽度记录。
          if (!document.documentElement.style.getPropertyValue("--pane-width")) return;
          const { width } = entry.contentRect;
          sample.minWidth = Math.min(sample.minWidth, width);
          sample.maxWidth = Math.max(sample.maxWidth, width);
        });
        sample.observer.observe(document.documentElement);
        const tick = (time) => {
          sample.frames.push(performance.timeOrigin + time);
          if (sample.active) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await input.send("Input.dispatchMouseEvent", {
        type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, force: 0.5,
      });
      await expect(divider).toHaveAttribute("data-resizing", "true");
      const start = Date.now();
      const moves = [];
      try {
        for (let step = 1; step <= 120; step += 1) {
          const remaining = start + step * (1000 / 60) - Date.now();
          if (remaining > 0) await wait(remaining);
          const dx = (step <= 60 ? step : 120 - step) * 7;
          // 实体鼠标不等待渲染器确认。按时间投递，避免每帧的 CDP 确认拉长行程。
          moves.push(move(x + dx, 1).then(() => null, (error) => error));
        }
      } finally {
        await input.send("Input.dispatchMouseEvent", {
          type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1,
        });
      }
      const end = Date.now();
      const moveError = (await Promise.all(moves)).find(Boolean);
      if (moveError) throw moveError;
      assert.ok(end - start < 2350, "拖动输入未在预定的两秒内完成");
      const left = await conversationTravel.evaluate((sample) => {
        sample.active = false;
        sample.observer.disconnect();
        return { widthTravel: sample.maxWidth - sample.minWidth, frames: sample.frames };
      });
      await conversationTravel.dispose();
      const { frames, minWidth, maxWidth } = await canvas.evaluate(() => {
        const sample = window.dragPerf;
        sample.active = false;
        sample.observer.disconnect();
        return { frames: sample.frames, minWidth: sample.minWidth, maxWidth: sample.maxWidth };
      });
      const widthTravel = maxWidth - minWidth;
      assert.ok(widthTravel >= 380, `分隔线未达到预定的拖动范围：${minWidth}–${maxWidth}px`);
      assert.ok(Math.abs(left.widthTravel - widthTravel) <= 14,
        `拖动时信息流和右栏的实时宽度行程不一致：${left.widthTravel}px / ${widthTravel}px`);
      ranges.push({ start, end, frames, widthTravel, left });
      await wait(300);
    }
    const sum = (sample, index) => sample.processes.reduce((total, row) => total + row[index], 0);
    const between = (start, end) => samples.filter(({ time }) => time >= start && time <= end);
    const cpu = (window) => {
      const first = window[0], last = window.at(-1);
      return 100 * (sum(last, 1) - sum(first, 1)) / (last.time - first.time) / availableParallelism();
    };
    const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
    const mib = (bytes) => bytes / 1048576;
    const idle = between(idleStart, idleEnd);
    assert.ok(idle.length >= 10, "静止基线采样不足");
    const idleCpu = cpu(idle);
    const idleBytes = median(idle.map((sample) => sum(sample, 2)));
    assert.equal(await iframe.getAttribute("src"), source);
    const measureFrames = (frames, start, end) => {
      const during = frames.filter((time) => time > start && time < end);
      const stamps = [start, ...during, end];
      const gaps = stamps.slice(1).map((time, index) => time - stamps[index]);
      return {
        frames: during.length,
        p95Ms: gaps.toSorted((a, b) => a - b)[Math.ceil(gaps.length * 0.95) - 1],
        maxMs: Math.max(...gaps),
        within20Percent: 100 * gaps.filter((gap) => gap <= 20).length / gaps.length,
      };
    };
    return {
      idleCpu,
      idlePrivateMiB: mib(idleBytes),
      rounds: ranges.map(({ start, end, frames, widthTravel, left }) => {
        const points = between(start, end);
        assert.ok(points.length >= 10, `系统资源采样不足：${points.length} 个采样点`);
        const peak = points.reduce((a, b) => sum(a, 2) >= sum(b, 2) ? a : b);
        const memory = (sample, pid) => sample.processes.find((row) => row[0] === pid)?.[2] ?? 0;
        const rightPane = measureFrames(frames, start, end);
        const leftPane = measureFrames(left.frames, start, end);
        const cpuDeltaPoints = cpu(points) - idleCpu;
        const peakPrivateDeltaMiB = Math.max(0, mib(sum(peak, 2) - idleBytes));
        return {
          seconds: (end - start) / 1000,
          widthTravel,
          leftWidthTravel: left.widthTravel,
          leftPane,
          rightPane,
          cpuDeltaPoints,
          peakPrivateDeltaMiB,
          budget: {
            frames: [leftPane, rightPane].every((pane) => pane.within20Percent >= 95 && pane.maxMs < 50),
            cpu: cpuDeltaPoints < 5,
            privateMemory: peakPrivateDeltaMiB <= 10,
          },
          peakByProcess: ids.map((id) => ({
            type: types.get(id),
            deltaMiB: mib(memory(peak, id) - median(idle.map((point) => memory(point, id)))),
          })).sort((a, b) => b.deltaMiB - a.deltaMiB),
        };
      }),
    };
  } finally {
    monitor.kill();
    await input.detach();
  }
}

module.exports = { verifyPaneResize };
