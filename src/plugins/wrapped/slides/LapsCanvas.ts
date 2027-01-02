import type { WrappedWorkdayThread } from "../types.ts";

interface LapPart {
  readonly threadIndex: number;
  readonly lap: number;
  readonly from: number;
  readonly to: number;
}

export interface LapsController {
  setHighlightedThread(index: number | null): void;
  dispose(): void;
}

/**
 * 螺旋 24 小时超频表盘 Canvas 引擎。
 * 内圈深梅色为 24 小时，外圈玫红色为多会话并行超额工时；支持列表悬停与扇区悬停双向高亮。
 */
export function mountLapsCanvas(
  canvas: HTMLCanvasElement,
  threads: readonly WrappedWorkdayThread[],
  options: {
    readonly isReducedMotion: boolean;
    readonly onHoverThread?: (index: number | null) => void;
  },
): LapsController {
  const ctx = canvas.getContext("2d");
  if (!ctx || threads.length === 0) {
    return { setHighlightedThread: () => {}, dispose: () => {} };
  }

  const size = 260;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);

  const parts: LapPart[] = [];
  let cursor = 0;
  threads.forEach((thread, threadIndex) => {
    const end = cursor + Math.max(0.01, thread.hours) / 24;
    while (cursor < end - 1e-6) {
      const lap = Math.floor(cursor + 1e-9);
      const to = Math.min(end, lap + 1);
      parts.push({ threadIndex, lap, from: cursor, to });
      cursor = to;
    }
  });

  const totalLaps = parts[parts.length - 1]?.to ?? 1;
  const ringCount = Math.max(1, Math.ceil(totalLaps));
  const radius = size / 2;
  const hole = radius * 0.44;
  const ringW = (radius - hole - 8) / ringCount;

  let highlighted: number | null = null;
  let rafId = 0;
  const animStart = performance.now();

  const draw = (now: number) => {
    const p = options.isReducedMotion
      ? 1
      : Math.min(1, (now - animStart) / 1100);
    const eased = 1 - Math.pow(1 - p, 3);
    const curAt = totalLaps * eased;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    ctx.lineWidth = Math.max(8, ringW - 5);
    ctx.lineCap = "butt";

    for (const part of parts) {
      if (part.from >= curAt) break;
      const midR = hole + (part.lap + 0.5) * ringW;
      const startA = (part.from - part.lap) * Math.PI * 2 - Math.PI / 2;
      const endA =
        (Math.min(part.to, curAt) - part.lap) * Math.PI * 2 - Math.PI / 2;
      ctx.globalAlpha =
        highlighted === null || highlighted === part.threadIndex ? 1 : 0.22;
      ctx.strokeStyle = part.lap === 0 ? "#2B0A1E" : "#E3006F";
      ctx.beginPath();
      ctx.arc(
        radius,
        radius,
        midR,
        startA,
        Math.max(startA + 0.02, endA - 0.03),
      );
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    if (p < 1 && !options.isReducedMotion) {
      rafId = requestAnimationFrame(draw);
    }
  };

  const handleMouseMove = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((event.clientX - rect.left) / rect.width) * size - radius;
    const my = ((event.clientY - rect.top) / rect.height) * size - radius;
    const dist = Math.hypot(mx, my);
    if (dist < hole || dist > radius - 4) {
      if (highlighted !== null) {
        highlighted = null;
        options.onHoverThread?.(null);
        draw(performance.now() + 10_000);
      }
      return;
    }
    const lap = Math.floor((dist - hole) / ringW);
    let angle = Math.atan2(my, mx) + Math.PI / 2;
    if (angle < 0) angle += Math.PI * 2;
    const frac = angle / (Math.PI * 2);
    const pos = lap + frac;
    const hit = parts.find(
      (part) => part.lap === lap && pos >= part.from && pos <= part.to,
    );
    const nextIdx = hit ? hit.threadIndex : null;
    if (nextIdx !== highlighted) {
      highlighted = nextIdx;
      options.onHoverThread?.(nextIdx);
      draw(performance.now() + 10_000);
    }
  };

  const handleMouseLeave = () => {
    if (highlighted !== null) {
      highlighted = null;
      options.onHoverThread?.(null);
      draw(performance.now() + 10_000);
    }
  };

  draw(performance.now());
  canvas.addEventListener("mousemove", handleMouseMove);
  canvas.addEventListener("mouseleave", handleMouseLeave);

  return {
    setHighlightedThread(index) {
      highlighted = index;
      draw(performance.now() + 10_000);
    },
    dispose() {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener("mousemove", handleMouseMove);
      canvas.removeEventListener("mouseleave", handleMouseLeave);
    },
  };
}
