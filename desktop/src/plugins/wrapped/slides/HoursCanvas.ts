import { padHour } from "../model/report.ts";
import type { WrappedHours } from "../types.ts";

export interface HoursHoverInfo {
  readonly hour: number;
  readonly turns: number;
  readonly x: number;
  readonly y: number;
}

interface HourPoint {
  readonly hour: number;
  readonly value: number;
  readonly x: number;
  readonly y: number;
}

/**
 * 24 小时研发节律平滑曲线 Canvas 引擎。
 * 标注最静默休息区间，支持悬停任意时刻查看每小时轮次与 reduced-motion 降级。
 */
export function mountHoursCanvas(
  canvas: HTMLCanvasElement,
  hours: WrappedHours,
  options: {
    readonly isReducedMotion: boolean;
    readonly onHover: (info: HoursHoverInfo | null) => void;
  },
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const counts = Array.from({ length: 24 }, (_, idx) => hours.counts[idx] ?? 0);
  const maxVal = Math.max(1, ...counts);

  let width = 0;
  let height = 0;
  let dpr = 1;
  const padL = 24;
  const padR = 24;
  const padT = 20;
  const padB = 30;
  let step = 10;
  let points: HourPoint[] = [];
  let activeHour = hours.busiest;
  let rafId = 0;
  const animStart = performance.now();

  const layout = () => {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(240, rect.width);
    height = Math.max(160, rect.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    step = (width - padL - padR) / 23;
    points = counts.map((value, hour) => ({
      hour,
      value,
      x: padL + hour * step,
      y: height - padB - (value / maxVal) * (height - padT - padB),
    }));
  };

  const draw = (now: number) => {
    const p = options.isReducedMotion
      ? 1
      : Math.min(1, (now - animStart) / 680);
    const eased = 1 - Math.pow(1 - p, 3);
    const baseY = height - padB;
    const animY = (targetY: number) => baseY - (baseY - targetY) * eased;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 静默窗口区间标注（支持跨午夜分段）
    ctx.fillStyle = "rgba(25, 20, 18, 0.06)";
    const qStart = hours.quietFrom % 24;
    const qEnd = qStart + hours.quietLen;
    if (qEnd <= 23) {
      const x1 = padL + qStart * step;
      const x2 = padL + qEnd * step;
      ctx.fillRect(x1, padT, x2 - x1, baseY - padT);
    } else {
      const x1 = padL + qStart * step;
      const xMax = padL + 23 * step;
      ctx.fillRect(x1, padT, Math.max(0, xMax - x1), baseY - padT);
      const wrapEnd = qEnd % 24;
      if (wrapEnd > 0) {
        ctx.fillRect(padL, padT, wrapEnd * step, baseY - padT);
      }
    }

    // 填充渐变面积
    ctx.beginPath();
    ctx.moveTo(points[0]!.x, baseY);
    points.forEach((pt, idx) => {
      const py = animY(pt.y);
      if (idx === 0) {
        ctx.lineTo(pt.x, py);
      } else {
        const prev = points[idx - 1]!;
        const prevY = animY(prev.y);
        const cx = (prev.x + pt.x) / 2;
        ctx.bezierCurveTo(cx, prevY, cx, py, pt.x, py);
      }
    });
    ctx.lineTo(points[23]!.x, baseY);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, padT, 0, baseY);
    grad.addColorStop(0, "rgba(194, 65, 12, 0.36)");
    grad.addColorStop(1, "rgba(194, 65, 12, 0.03)");
    ctx.fillStyle = grad;
    ctx.fill();

    // 描边平滑曲线
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const py = animY(pt.y);
      if (idx === 0) {
        ctx.moveTo(pt.x, py);
      } else {
        const prev = points[idx - 1]!;
        const prevY = animY(prev.y);
        const cx = (prev.x + pt.x) / 2;
        ctx.bezierCurveTo(cx, prevY, cx, py, pt.x, py);
      }
    });
    ctx.strokeStyle = "#C2410C";
    ctx.lineWidth = 3;
    ctx.stroke();

    // 当前高亮时刻虚线与圆点
    const activePt = points[activeHour] ?? points[0]!;
    const activeY = animY(activePt.y);
    ctx.strokeStyle = "rgba(194, 65, 12, 0.35)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(activePt.x, activeY);
    ctx.lineTo(activePt.x, baseY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#C2410C";
    ctx.beginPath();
    ctx.arc(activePt.x, activeY, 6, 0, Math.PI * 2);
    ctx.fill();

    // X 轴刻度
    ctx.fillStyle = "rgba(25, 20, 18, 0.62)";
    ctx.font = "600 11px sans-serif";
    ctx.textAlign = "center";
    for (const hr of [0, 6, 12, 18, 23]) {
      ctx.fillText(padHour(hr), points[hr]!.x, height - 10);
    }

    if (p < 1 && !options.isReducedMotion) {
      rafId = requestAnimationFrame(draw);
    }
  };

  const handleMouseMove = (event: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const mx = event.clientX - rect.left;
    const hr = Math.max(0, Math.min(23, Math.round((mx - padL) / step)));
    activeHour = hr;
    draw(performance.now() + 10_000);
    const pt = points[hr]!;
    options.onHover({
      hour: hr,
      turns: pt.value,
      x: Math.min(width - 130, Math.max(8, pt.x + 10)),
      y: Math.max(6, pt.y - 42),
    });
  };

  const handleMouseLeave = () => {
    activeHour = hours.busiest;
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
