const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { availableParallelism } = require("node:os");
const { setTimeout: wait } = require("node:timers/promises");
const { expect } = require("@playwright/test");

async function verifyPaneResize({ main, browser, iframe, editor, project, desktopPid, pane, withFeed }) {
  await main.setViewportSize({ width: 1716, height: 890 });
  const slides = pane === "presentation";
  const leftDrag = pane === "left";
  const divider = main.getByRole("separator", { name: leftDrag ? "调整左栏宽度" : "调整右栏宽度" });
  const conversation = main.locator("[data-workbench-conversation]");
  await expect(divider).toBeVisible();
  await conversation.evaluate((node, { project, pixels }) => {
    const width = node.parentElement.getBoundingClientRect().width;
    globalThis.optimizationFixture.workbench.panels.getState().resize(project, pixels / width);
  }, { project, pixels: leftDrag ? 530 : 1000 });
  const canvas = slides ? editor.locator("#canvas .sheet") :
    main.locator(leftDrag ? "#workbench-sidebar" : '[data-edge-drawer="right"]');
  await expect(canvas).toBeVisible();
  const source = slides && await iframe.getAttribute("src");
  if (slides && await editor.locator("#inspector").isHidden()) {
    await editor.locator('button[data-tools="viewTools"]').click();
    await editor.locator("#toggleInspector").click();
    await editor.locator('button[data-tools="startTools"]').click();
  }
  if (slides) await expect(editor.locator("#inspector")).toBeVisible();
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
    $ids = @(${ids.join(",")})
    while ($true) {
      # 使用同一份进程快照，避免逐个 Refresh 在高负载下反复枚举系统进程。
      $values = foreach ($process in [Diagnostics.Process]::GetProcesses()) {
        try {
          if ($process.Id -notin $ids) { continue }
          "$($process.Id),$($process.TotalProcessorTime.TotalMilliseconds),$($process.PrivateMemorySize64)"
        } catch {} finally { $process.Dispose() }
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
        const sample = { minWidth: Infinity, maxWidth: 0, frames: [], active: true, widths: new Set(), heights: new Set() };
        sample.text = new ResizeObserver(([entry]) => {
          sample.widths.add(entry.contentRect.width);
          sample.heights.add(entry.contentRect.height);
        });
        // 多轮对话的首条回复可能在屏幕外。检查用户正在看的回复，不能用离屏占位高度代替换行。
        const viewport = pane.querySelector("[data-session-messages]")?.getBoundingClientRect();
        const message = Array.from(pane.querySelectorAll('[data-item-kind="assistant"]')).reverse().find(node => {
          const box = node.getBoundingClientRect();
          return viewport && box.bottom > viewport.top && box.top < viewport.bottom;
        });
        if (message) sample.text.observe(message);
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
      await canvas.evaluate((node, slides) => {
        const sample = { frames: [], active: true, minWidth: Infinity, maxWidth: 0 };
        window.dragPerf = sample;
        sample.observer = new ResizeObserver(([entry]) => {
          // 编辑器根元素与真实面板同宽，直接测量视口行程。
          const { width } = entry.contentRect;
          sample.minWidth = Math.min(sample.minWidth, width);
          sample.maxWidth = Math.max(sample.maxWidth, width);
        });
        sample.observer.observe(slides ? document.documentElement : node);
        const tick = (time) => {
          sample.frames.push(performance.timeOrigin + time);
          if (sample.active) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, slides);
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
        sample.text.disconnect();
        return { widthTravel: sample.maxWidth - sample.minWidth, frames: sample.frames, widths: sample.widths.size, heights: sample.heights.size };
      });
      await conversationTravel.dispose();
      const { frames, minWidth, maxWidth } = await canvas.evaluate(() => {
        const sample = window.dragPerf;
        sample.active = false;
        sample.observer.disconnect();
        return { frames: sample.frames, minWidth: sample.minWidth, maxWidth: sample.maxWidth };
      });
      const widthTravel = maxWidth - minWidth;
      // 旧版普通右栏仅移动参考线，也要先输出资源读数，再判定交互失败。
      const live = widthTravel >= 380 && Math.abs(left.widthTravel - widthTravel) <= 14 &&
        (!withFeed || (left.widths >= 10 && left.heights >= 2));
      ranges.push({ start, end, frames, widthTravel, left, live });
      await wait(300);
    }
    // 保留回落曲线，不把轮次间尚未回收的分配当作新基线，也不触发强制 GC。
    await wait(2700);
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
    const after = between(ranges.at(-1).end + 2400, Date.now());
    assert.ok(after.length >= 3, "松手后内存采样不足");
    if (slides) assert.equal(await iframe.getAttribute("src"), source);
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
      afterPrivateDeltaMiB: mib(median(after.map((sample) => sum(sample, 2))) - idleBytes),
      rounds: ranges.map(({ start, end, frames, widthTravel, left, live }) => {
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
          live, messageWidths: left.widths, messageHeights: left.heights,
          widthTravel,
          leftWidthTravel: left.widthTravel,
          leftPane,
          rightPane,
          cpuDeltaPoints,
          peakPrivateDeltaMiB,
          peakPrivateMiB: mib(sum(peak, 2)),
          endPrivateDeltaMiB: mib(sum(points.at(-1), 2) - idleBytes),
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
