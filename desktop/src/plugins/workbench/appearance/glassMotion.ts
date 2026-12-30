// 只取分区和各自独立对齐的内容，不遍历消息、代码行或文件树。
const regions = [
  ".workspace-sidebar",
  ".workspace-header > [data-tauri-drag-region] > div",
  ".workspace-page",
  "[data-workspace-terminal]",
  // 不对完整视图的祖先做变换，避免改变浮窗的固定定位参照。
  '[data-workbench-conversation]:not(:has(> [data-side-pane-full-view-host]:not([data-side-pane-full-view-host="normal"])))',
  ".conversation-scroll",
  ".session-status-mini",
  ".session-status-panel",
  "[data-composer-dock]",
  '[data-edge-drawer="right"]:not([data-edge-drawer-sliding])',
  ".workspace-panel-body",
  "[data-side-pane-content-slot]",
  ".launcher-content",
  ".launcher-content h2",
  ".settings-navigation",
  ".settings-navigation > [role=tablist]",
].join(",");

const duration = 360;
const easing = "cubic-bezier(.22,.72,.18,1)";

// 信息流和输入框共用宽度上限。大窗口中栏边会移动，居中的文字可能几乎不动。
type Position = { x: number; y: number; bottom?: boolean };

function position(node: HTMLElement, before?: Position): Position | null {
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  if (node.matches(".conversation-scroll")) {
    const column = node
      .querySelector(".conversation-turns")
      ?.getBoundingClientRect();
    const bottom =
      before?.bottom ??
      (node.scrollTop > 0 &&
        node.scrollHeight - node.clientHeight - node.scrollTop <= 1);
    return {
      x: column?.left ?? rect.left,
      y: bottom ? rect.bottom : rect.top,
      bottom,
    };
  }
  if (node.matches("[data-composer-dock]")) {
    const card = node.querySelector(".composer-card")?.getBoundingClientRect();
    // 底部留白归属会切换，位移以可见卡片为准。
    return { x: card?.left ?? rect.left, y: card?.bottom ?? rect.bottom };
  }
  return { x: rect.left, y: rect.top };
}

/** 只在切换时各读一次起止布局，动画期间不再调整栏宽或缩放文字。 */
export function createGlassMotion(root: HTMLElement) {
  const win = root.ownerDocument.defaultView;
  const preference = win?.matchMedia?.(
    "(prefers-reduced-motion: no-preference) and (prefers-reduced-transparency: no-preference) and (forced-colors: none)",
  );
  const running: Animation[] = [];
  const pausedSurfaces: Animation[] = [];
  let hasPaintedGlass = root.classList.contains("theme-glass");
  let firstPaint: PerformanceObserver | undefined;
  let pendingFrame: number | undefined;
  let timer: number | undefined;

  // 保留 CSS 自己的反向过渡。取消 CSS 动画会先跳到上一轮的终点。
  function releaseSurfaces() {
    for (const animation of pausedSurfaces) {
      if (animation.playState === "paused") animation.play();
    }
    pausedSurfaces.length = 0;
  }

  function stopWaiting() {
    firstPaint?.disconnect();
    firstPaint = undefined;
    if (pendingFrame !== undefined) win?.cancelAnimationFrame(pendingFrame);
    pendingFrame = undefined;
    win?.clearTimeout(timer);
    timer = undefined;
  }

  function cancel() {
    win?.removeEventListener("resize", cancel);
    root.ownerDocument.removeEventListener("visibilitychange", cancel);
    preference?.removeEventListener?.("change", cancel);
    stopWaiting();
    releaseSurfaces();
    for (const animation of running) animation.cancel();
    running.length = 0;
    root.removeAttribute("data-glass-moving");
  }

  function move(apply: () => void) {
    if (
      !win ||
      !preference?.matches ||
      root.ownerDocument.hidden ||
      typeof root.animate !== "function" ||
      !win.CSS?.supports("backdrop-filter", "blur(1px)")
    ) {
      cancel();
      apply();
      return;
    }

    // 连续反向时先读取屏幕上的中间位置，再撤销上一次平移。
    const startedAt = win.performance.now();
    const starts = new Map<HTMLElement, Position>();
    for (const node of root.querySelectorAll<HTMLElement>(regions)) {
      const point = position(node);
      if (point) starts.set(node, point);
    }
    cancel();
    root.setAttribute("data-glass-moving", "");
    apply();

    // 子区域只补偿相对于父区域的位移。例如右栏上沿上移，标签仍在窗控下方。
    const shifts = new Map<HTMLElement, { x: number; y: number }>();
    for (const [node, before] of starts) {
      const after = position(node, before);
      if (!after) continue;
      shifts.set(node, { x: before.x - after.x, y: before.y - after.y });
    }
    for (const [node, shift] of shifts) {
      let parent = node.parentElement;
      while (parent && !shifts.has(parent)) parent = parent.parentElement;
      const inherited = parent && shifts.get(parent);
      const x = shift.x - (inherited?.x ?? 0);
      const y = shift.y - (inherited?.y ?? 0);
      if (!x && !y) continue;
      running.push(
        node.animate(
          { translate: [`${x}px ${y}px`, "0px 0px"] },
          { duration, easing },
        ),
      );
    }
    win.addEventListener("resize", cancel);
    root.ownerDocument.addEventListener("visibilitychange", cancel);
    preference.addEventListener?.("change", cancel);

    const leader = running[0];
    if (!leader) {
      timer = win.setTimeout(cancel, duration + 50);
      return;
    }
    // 以真实播放结束为准，避免慢帧或反向切换时旧的计时器截断新动效。
    const done = () => {
      if (running[0] === leader) cancel();
    };
    void leader.finished.then(done, done);
    if (hasPaintedGlass || !root.classList.contains("theme-glass")) return;

    // 第一次绘制磨砂和高光时，WebView2 的 GPU 可能占用整个动画时长。
    // 在起点合成首帧，等绘制提交后才启动同一批位移和材质，不影响后续开关。
    for (const animation of root.getAnimations({ subtree: true })) {
      const effect = animation.effect;
      if (
        animation instanceof win.CSSTransition &&
        effect instanceof win.KeyframeEffect &&
        effect.getTiming().duration === duration &&
        effect.target?.closest(
          '[data-workbench-shell], [data-modal-layer="settings"]',
        ) &&
        /^(opacity|translate|border-.*-radius|background-color)$/.test(
          animation.transitionProperty,
        )
      )
        pausedSurfaces.push(animation);
    }
    for (const animation of [...running, ...pausedSurfaces]) {
      animation.pause();
      animation.currentTime = 1;
    }
    const play = () => {
      if (running[0] !== leader || hasPaintedGlass) return;
      stopWaiting();
      hasPaintedGlass = true;
      releaseSurfaces();
      for (const animation of running) {
        if (animation.playState === "paused") animation.play();
      }
    };
    // 冷启动时 rAF 可能在 GPU 完成首屏前就触发。Event Timing 在本次操作
    // 对应的画面呈现后才送达，忽略前一次点击迟到的记录。
    const timing = { type: "event", durationThreshold: 16 };
    if (
      win.PerformanceObserver?.supportedEntryTypes.includes(timing.type) &&
      win.navigator.userActivation?.isActive &&
      win.performance.now() - startedAt >= timing.durationThreshold
    ) {
      firstPaint = new win.PerformanceObserver((entries) => {
        if (
          entries.getEntries().some((entry) => {
            const event = entry as PerformanceEventTiming;
            return (
              event.processingStart <= startedAt &&
              event.processingEnd >= startedAt
            );
          })
        )
          play();
      });
      firstPaint.observe(timing);
      // 非输入事件触发的设置变更可能没有计时记录。
      timer = win.setTimeout(() => {
        pendingFrame = win.requestAnimationFrame(play);
      }, duration);
    } else {
      pendingFrame = win.requestAnimationFrame(play);
    }
  }

  return { move, cancel };
}
