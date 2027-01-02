import { formatWrappedTokens } from "../model/report.ts";
import type { WrappedDay } from "../types.ts";

export interface CityHoverInfo {
  readonly day: string;
  readonly turns: number;
  readonly tokens: number;
  readonly isPeak: boolean;
  readonly x: number;
  readonly y: number;
}

interface Tower {
  readonly day: string;
  readonly turns: number;
  readonly tokens: number;
  readonly wx: number;
  readonly wy: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly d: number;
  readonly targetH: number;
  readonly isPeak: boolean;
  readonly delay: number;
}

function parseDayNum(isoDay: string): number {
  return Math.round(Date.parse(`${isoDay}T00:00:00Z`) / 86_400_000);
}

/**
 * 3D 等距活跃城市 Canvas 引擎。
 * 按周排布，波浪升起，最高峰日为高亮地标塔；支持鼠标悬停与 reduced-motion 降级。
 */
export function mountCityCanvas(
  canvas: HTMLCanvasElement,
  daily: readonly WrappedDay[],
  options: {
    readonly isReducedMotion: boolean;
    readonly onHover: (info: CityHoverInfo | null) => void;
  },
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx || daily.length === 0) return () => {};

  const peak = daily.reduce((best, cur) => (cur.turns > best.turns ? cur : best));
  const firstN = parseDayNum(daily[0]!.day);
  const lastN = parseDayNum(daily[daily.length - 1]!.day);
  const totalWeeks = Math.max(12, Math.floor((lastN - firstN) / 7) + 1);
  const maxTurns = Math.max(1, peak.turns);

  let width = 0;
  let height = 0;
  let dpr = 1;
  let towers: Tower[] = [];
  let startX = 0;
  let baseY = 0;
  let lotW = 12;
  let lotD = 8;
  let shearX = 4;
  let hovered: Tower | null = null;
  let rafId = 0;
  const animStart = performance.now();

  const layout = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(240, rect.width);
    height = Math.max(180, rect.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const marginX = 32;
    lotW = Math.min(22, (width - marginX * 2) / (totalWeeks + 4));
    lotD = Math.min(12, (height * 0.32) / 7);
    shearX = lotW * 0.32;
    baseY = height - 22;
    startX = (width - (totalWeeks * lotW + 7 * shearX)) / 2;

    towers = daily
      .map((entry) => {
        const off = parseDayNum(entry.day) - firstN;
        const wx = Math.floor(off / 7);
        const wy = ((off % 7) + 7) % 7;
        const isPeak = entry.day === peak.day;
        const targetH = Math.max(6, (entry.turns / maxTurns) * (height * 0.62));
        const x = startX + wx * lotW + (6 - wy) * shearX;
        const y = baseY - (6 - wy) * lotD;
        return {
          day: entry.day,
          turns: entry.turns,
          tokens: entry.tokens,
          wx,
          wy,
          x,
          y,
          w: lotW * 0.78,
          d: lotD * 0.72,
          targetH,
          isPeak,
          delay: wx * 16 + wy * 18,
        };
      })
      .sort((a, b) => a.wy - b.wy || a.wx - b.wx);
  };

  const draw = (now: number) => {
    const elapsed = options.isReducedMotion ? 100_000 : now - animStart;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 地面投影底座
    ctx.fillStyle = "rgba(20, 8, 66, 0.38)";
    ctx.beginPath();
    ctx.moveTo(startX - 8, baseY + 6);
    ctx.lineTo(startX + totalWeeks * lotW + 8, baseY + 6);
    ctx.lineTo(
      startX + totalWeeks * lotW + 7 * shearX + 8,
      baseY - 7 * lotD - 4,
    );
    ctx.lineTo(startX + 7 * shearX - 8, baseY - 7 * lotD - 4);
    ctx.closePath();
    ctx.fill();

    let stillAnimating = false;
    for (const tower of towers) {
      const p = Math.max(0, Math.min(1, (elapsed - tower.delay) / 420));
      if (p < 1) stillAnimating = true;
      const eased = 1 - Math.pow(1 - p, 3);
      const h = tower.targetH * eased;
      const isHovered = hovered === tower;
      const colors: readonly [string, string, string] = isHovered
        ? ["#FFC4A6", "#FF8552", "#CF4E22"]
        : tower.isPeak
          ? ["#F1FFA6", "#DDFB4B", "#A3BF2B"]
          : ["#F8F4FF", "#BBA6F5", "#8A6CE0"];

      const { x, y, w, d } = tower;
      // 正面
      ctx.fillStyle = colors[1];
      ctx.fillRect(x, y - h, w, h);
      // 右侧面
      ctx.fillStyle = colors[2];
      ctx.beginPath();
      ctx.moveTo(x + w, y - h);
      ctx.lineTo(x + w + d * 0.65, y - h - d * 0.55);
      ctx.lineTo(x + w + d * 0.65, y - d * 0.55);
      ctx.lineTo(x + w, y);
      ctx.closePath();
      ctx.fill();
      // 顶面
      ctx.fillStyle = colors[0];
      ctx.beginPath();
      ctx.moveTo(x, y - h);
      ctx.lineTo(x + d * 0.65, y - h - d * 0.55);
      ctx.lineTo(x + w + d * 0.65, y - h - d * 0.55);
      ctx.lineTo(x + w, y - h);
      ctx.closePath();
      ctx.fill();
    }

    if (stillAnimating && !options.isReducedMotion) {
      rafId = requestAnimationFrame(draw);
    }
  };

  const handleMouseMove = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const my = event.clientY - rect.top;
    let found: Tower | null = null;
    for (let i = towers.length - 1; i >= 0; i--) {
      const t = towers[i]!;
      if (
        mx >= t.x - 2 &&
        mx <= t.x + t.w + t.d * 0.65 &&
        my >= t.y - t.targetH - t.d &&
        my <= t.y + 2
      ) {
        found = t;
        break;
      }
    }
    if (found !== hovered) {
      hovered = found;
      draw(performance.now() + 100_000);
    }
    if (found) {
      options.onHover({
        day: found.day,
        turns: found.turns,
        tokens: found.tokens,
        isPeak: found.isPeak,
        x: Math.min(width - 180, Math.max(8, mx + 12)),
        y: Math.max(6, my - 46),
      });
    } else {
      options.onHover(null);
    }
  };

  const handleMouseLeave = () => {
    hovered = null;
    options.onHover(null);
    draw(performance.now() + 100_000);
  };

  layout();
  draw(performance.now());
  const observer = new ResizeObserver(() => {
    layout();
    draw(performance.now() + 100_000);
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

export function formatCityHoverSubtitle(info: CityHoverInfo): string {
  return `${info.turns} 轮 · ${formatWrappedTokens(info.tokens)} Tokens`;
}
