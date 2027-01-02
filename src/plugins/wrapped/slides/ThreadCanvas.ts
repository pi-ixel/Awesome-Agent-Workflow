import type { WrappedLongestThread } from "../types.ts";

export interface ThreadHoverInfo {
  readonly day: string;
  readonly dayPrompts: number;
  readonly promptIndex: number;
  readonly totalPrompts: number;
  readonly x: number;
  readonly y: number;
}

interface PromptBlock {
  readonly dayIdx: number;
  readonly day: string;
  readonly dayPrompts: number;
  readonly idx: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * 蛇形折叠最长会话丝带 Canvas 引擎。
 * 每轮一个色块，按天交替深棕与奶白，支持鼠标悬停按日高亮与 reduced-motion 降级。
 */
export function mountThreadCanvas(
  canvas: HTMLCanvasElement,
  thread: WrappedLongestThread,
  options: {
    readonly isReducedMotion: boolean;
    readonly onHover: (info: ThreadHoverInfo | null) => void;
  },
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx || thread.days.length === 0) return () => {};

  const flatBlocks: { dayIdx: number; day: string; dayPrompts: number }[] = [];
  thread.days.forEach((entry, dayIdx) => {
    for (let k = 0; k < entry.prompts; k++) {
      flatBlocks.push({
        dayIdx,
        day: entry.day,
        dayPrompts: entry.prompts,
      });
    }
  });
  if (flatBlocks.length === 0) return () => {};

  let width = 0;
  let height = 0;
  let dpr = 1;
  let rects: PromptBlock[] = [];
  let hoveredDay: number | null = null;
  let rafId = 0;
  const animStart = performance.now();

  const layout = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(240, rect.width);
    height = Math.max(160, rect.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const cols = Math.min(32, Math.max(16, Math.round(width / 26)));
    const rows = Math.max(1, Math.ceil(flatBlocks.length / cols));
    const padX = 12;
    const padY = 12;
    const cellW = (width - padX * 2) / cols;
    const cellH = Math.min(34, (height - padY * 2) / rows);
    const gap = 3;

    rects = flatBlocks.map((block, idx) => {
      const r = Math.floor(idx / cols);
      const cRaw = idx % cols;
      const c = r % 2 === 0 ? cRaw : cols - 1 - cRaw; // 蛇形折返
      return {
        ...block,
        idx,
        x: padX + c * cellW,
        y: padY + r * cellH,
        w: Math.max(2, cellW - gap),
        h: Math.max(4, cellH - gap - 4),
      };
    });
  };

  const draw = (now: number) => {
    const p = options.isReducedMotion
      ? 1
      : Math.min(1, (now - animStart) / 900);
    const shown = Math.ceil(rects.length * p);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < shown; i++) {
      const rc = rects[i]!;
      const isActive = hoveredDay === null || hoveredDay === rc.dayIdx;
      const isEven = rc.dayIdx % 2 === 0;
      ctx.fillStyle = isEven
        ? isActive
          ? "#2A0B02"
          : "#BE4114"
        : isActive
          ? "#FFF3E2"
          : "#F57D4F";
      ctx.beginPath();
      ctx.roundRect(rc.x, rc.y, rc.w, rc.h, 4);
      ctx.fill();
    }

    if (p < 1 && !options.isReducedMotion) {
      rafId = requestAnimationFrame(draw);
    }
  };

  const handleMouseMove = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    const hit = rects.find(
      (r) => mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h,
    );
    if (hit) {
      hoveredDay = hit.dayIdx;
      draw(performance.now() + 10_000);
      options.onHover({
        day: hit.day,
        dayPrompts: hit.dayPrompts,
        promptIndex: hit.idx + 1,
        totalPrompts: thread.prompts,
        x: Math.min(width - 170, Math.max(8, mx + 10)),
        y: Math.max(6, my - 46),
      });
    } else {
      if (hoveredDay !== null) {
        hoveredDay = null;
        draw(performance.now() + 10_000);
      }
      options.onHover(null);
    }
  };

  const handleMouseLeave = () => {
    hoveredDay = null;
    options.onHover(null);
    draw(performance.now() + 10_000);
  };

  layout();
  draw(performance.now());
  const observer = new ResizeObserver(() => {
    layout();
    draw(performance.now() + 10_000);
  });
  observer.observe(canvas);
  canvas.addEventListener("mousemove", handleMouseMove);
  canvas.addEventListener("mouseleave", handleMouseLeave);

  return () => {
    cancelAnimationFrame(rafId);
    observer.disconnect();
    canvas.removeEventListener("mousemove", handleMouseMove);
    canvas.removeEventListener("mouseleave", handleMouseLeave);
  };
}
