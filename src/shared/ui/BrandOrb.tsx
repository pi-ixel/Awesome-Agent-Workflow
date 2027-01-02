import { useEffect, useRef } from "react";
import { observeAppearance } from "./observeAppearance.ts";

/**
 * 品牌点阵球：对话「工作中」的加载图形（思路对齐 ZCode 的对话加载图标，按 AAW 标记重做）。
 * 105 个点按斐波那契分布铺满球面并绕竖直轴匀速旋转，每三个点显示一个、随深浅明暗；
 * 每个周期收拢成品牌标记的走线点阵，停留片刻后散回球体。
 *
 * 画面按帧预先画好，逐帧只往一块画布上贴图：主线程每帧只处理一个元素，占用与旋转圆环相当
 * （逐帧重画所有点略高，逐帧改 SVG 属性则高出数倍）。帧在第一次用到时才生成，
 * 主题、字号或像素比变化后整批作废。离开视口或 paused 时停帧并保留相位；
 * 减少动态效果时静止为标记点阵。
 */

const VIEW = 20;
const CENTER = VIEW / 2;
const DOT_COUNT = 105;
const DOT_RADIUS = 0.5;
const ORB_RADIUS = 8.5;
const TURN_MS = 2500;
// 一个周期：球体 → 收拢 → 停留 → 散开
const SPHERE_MS = 5000;
const MORPH_IN_MS = 1300;
const HOLD_MS = 860;
const MORPH_OUT_MS = 800;
const CYCLE_MS = SPHERE_MS + MORPH_IN_MS + HOLD_MS + MORPH_OUT_MS;
// 收拢时自上而下依次启程的时间差，以及途中相邻点交替偏向两侧的弧高
const SWEEP = 0.25;
const ARC = 0.6;
const MIN_OPACITY = 0.35;
const MAX_OPACITY = 0.95;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** 预渲染每 40ms 一帧，一个周期 199 帧。点每帧移动不到一个像素，看不出画面是离散的。 */
const FRAME_MS = 40;
// 每秒对齐一次画布分辨率：窗口移到像素比不同的屏幕上时跟着变
const FIT_INTERVAL = 60;

type Point = readonly [x: number, y: number];
type Context = CanvasRenderingContext2D;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const SPHERE: ReadonlyArray<readonly [number, number, number]> = Array.from(
  { length: DOT_COUNT },
  (_, index) => {
    const y = 1 - (2 * index) / (DOT_COUNT - 1);
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = GOLDEN_ANGLE * index;
    return [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
  },
);

/**
 * 品牌标记的走线点阵：沿 aaw-logo-rail.svg 的笔画中线采样（间距 1.1，整体缩放到 16 宽）。
 * 按自上而下的次序每两个数记一个点（x, y）。
 */
const MARK_COORDINATES = [
  7.9, 3.42, 8.9, 3.31, 10.83, 3.31, 12.5, 3.37, 6.97, 5.13, 8.63, 4.78, 13.1,
  4.84, 6.37, 6.08, 9.23, 5.78, 13.57, 5.78, 5.83, 7.08, 9.7, 6.73, 14.1, 6.79,
  5.37, 7.97, 8.5, 8.14, 10.3, 7.67, 14.57, 7.67, 4.83, 8.79, 7.57, 8.91, 10.83,
  8.67, 15.1, 8.73, 4.17, 9.91, 6.1, 9.91, 8.43, 9.79, 11.3, 9.56, 12.17, 10.21,
  15.57, 9.68, 3.63, 10.91, 5.3, 10.56, 7.9, 10.91, 13.77, 11.09, 16.1, 10.8,
  9.17, 11.92, 10.23, 11.92, 12.37, 11.5, 3.17, 12.51, 6.97, 12.8, 11.77, 12.33,
  12.9, 12.51, 14.57, 11.98, 16.7, 12.27, 2.7, 13.39, 6.37, 13.69, 9.57, 13.86,
  10.97, 12.98, 13.37, 13.45, 17.17, 13.33, 2.3, 14.33, 5.77, 14.69, 8.97,
  14.75, 10.83, 14.33, 13.83, 14.39, 17.63, 14.33, 2.9, 15.28, 5.23, 15.57,
  7.37, 15.75, 11.57, 15.16, 14.37, 15.51, 16.17, 15.81, 4.3, 16.69, 5.3, 16.69,
  6.37, 16.69, 12.3, 15.93, 14.1, 16.69, 15.23, 16.69,
];
const MARK_COUNT = MARK_COORDINATES.length / 2;

/** 每个球面点对应的标记落点；标记点按下标均匀分给球面点，其余点在收拢时隐去。 */
const targets: Array<Point | undefined> = Array.from(
  { length: DOT_COUNT },
  () => undefined,
);
for (let index = 0; index < MARK_COUNT; index++) {
  targets[Math.floor((index * DOT_COUNT) / MARK_COUNT)] = [
    MARK_COORDINATES[index * 2]!,
    MARK_COORDINATES[index * 2 + 1]!,
  ];
}
const TARGETS: ReadonlyArray<Point | undefined> = targets;

/** 会在某个阶段出现的点：球体上显示的，或有标记落点的。 */
const ACTIVE: ReadonlyArray<number> = Array.from(
  { length: DOT_COUNT },
  (_, index) => index,
).filter((index) => index % 3 === 0 || TARGETS[index] !== undefined);

function easeInOut(time: number) {
  return time < 0.5
    ? 4 * time * time * time
    : 1 - Math.pow(-2 * time + 2, 3) / 2;
}

/** 变形进度：0 为球体，1 为标记。 */
function morphAt(elapsed: number) {
  const phase = elapsed % CYCLE_MS;
  if (phase < SPHERE_MS) return 0;
  if (phase < SPHERE_MS + MORPH_IN_MS)
    return easeInOut((phase - SPHERE_MS) / MORPH_IN_MS);
  if (phase < SPHERE_MS + MORPH_IN_MS + HOLD_MS) return 1;
  return (
    1 - easeInOut((phase - SPHERE_MS - MORPH_IN_MS - HOLD_MS) / MORPH_OUT_MS)
  );
}

/** 某个时刻某个点的落点与明暗（视框坐标）。 */
function dotAt(index: number, elapsed: number) {
  const morph = morphAt(elapsed);
  const angle = ((elapsed / TURN_MS) * Math.PI * 2) % (Math.PI * 2);
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const [x, y, z] = SPHERE[index]!;
  const target = TARGETS[index];
  const sphereX = CENTER + ORB_RADIUS * (x * cos + z * sin);
  const sphereY = CENTER - ORB_RADIUS * y;
  // 旋转后的深度（0 在球背面，1 在正面）决定明暗
  const depth = (-x * sin + z * cos + 1) / 2;
  const base =
    index % 3 === 0 ? MIN_OPACITY + (MAX_OPACITY - MIN_OPACITY) * depth : 0;
  let progress = morph;
  let dotX = sphereX;
  let dotY = sphereY;
  if (target) {
    // 自上而下依次启程，途中相邻点向两侧各绕出一点弧线
    progress = Math.min(
      Math.max(morph * (1 + SWEEP) - SWEEP * (target[1] / VIEW), 0),
      1,
    );
    const deltaX = target[0] - sphereX;
    const deltaY = target[1] - sphereY;
    const arc = Math.sin(Math.PI * progress) * ARC * (index % 2 ? 1 : -1);
    const length = Math.hypot(deltaX, deltaY) || 1;
    dotX = sphereX + deltaX * progress - (deltaY / length) * arc;
    dotY = sphereY + deltaY * progress + (deltaX / length) * arc;
  }
  return {
    x: dotX,
    y: dotY,
    opacity: base + ((target ? 1 : 0) - base) * progress,
  };
}

/** 某个时刻对应的预渲染帧号。 */
function frameIndexAt(elapsed: number) {
  return Math.floor((elapsed % CYCLE_MS) / FRAME_MS);
}

function paintDot(
  context: Context,
  x: number,
  y: number,
  opacity: number,
  scale: number,
) {
  context.globalAlpha = opacity;
  context.beginPath();
  context.arc(x * scale, y * scale, DOT_RADIUS * scale, 0, Math.PI * 2);
  context.fill();
}

/** 画出某一时刻的球体：看不见的点不落笔，球体阶段只有 35 个，停留在标记时正好 65 个。 */
function paintOrb(context: Context, elapsed: number, scale: number) {
  for (const index of ACTIVE) {
    const dot = dotAt(index, elapsed);
    if (dot.opacity > 0) paintDot(context, dot.x, dot.y, dot.opacity, scale);
  }
  context.globalAlpha = 1;
}

/** 静态标记：只画有落点的点。 */
function paintMark(context: Context, scale: number) {
  for (const target of TARGETS)
    if (target) paintDot(context, target[0], target[1], 1, scale);
  context.globalAlpha = 1;
}

export function BrandOrb({
  paused = false,
  className,
}: {
  /** 为真时停在当前帧，恢复后从原相位继续。 */
  readonly paused?: boolean;
  readonly className: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const elapsedRef = useRef(0);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const motion = window.matchMedia?.(REDUCED_MOTION);
    let frame = 0;
    let last = 0;
    let ticks = 0;
    let inView = true;
    let scale = 1;
    // 画布不认识 currentColor，颜色取自父元素并在外观变化时重取
    let color = "";
    // 画布上现在是第几帧；-1 表示还没有贴过图
    let shown = -1;
    /** 按帧号缓存的预渲染画面，用到才生成；尺寸或颜色变化后清空。 */
    let pages: (HTMLCanvasElement | undefined)[] = [];
    const pageAt = (index: number) => {
      const cached = pages[index];
      if (cached) return cached;
      const page = document.createElement("canvas");
      page.width = page.height = canvas.width;
      const pageContext = page.getContext("2d");
      if (pageContext) {
        pageContext.fillStyle = color;
        paintOrb(pageContext, index * FRAME_MS, scale);
      }
      pages[index] = page;
      return page;
    };
    /** 画布分辨率跟随显示尺寸与像素比；改分辨率会清空画布。返回是否有变化。 */
    const fit = () => {
      const pixels = Math.max(
        1,
        Math.round(
          canvas.getBoundingClientRect().width * (window.devicePixelRatio || 1),
        ),
      );
      // 暂停或恢复会重建绘制缓存，复用同尺寸画布时也要恢复像素比例。
      scale = pixels / VIEW;
      if (canvas.width === pixels && canvas.height === pixels) return false;
      canvas.width = pixels;
      canvas.height = pixels;
      pages = [];
      return true;
    };
    const blit = (index: number) => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(pageAt(index), 0, 0);
      shown = index;
    };
    /** 落到当前时刻的画面：减少动态效果时是静态标记，否则贴上对应的预渲染帧。 */
    const render = () => {
      fit();
      const next = getComputedStyle(canvas).color;
      if (next !== color) {
        color = next;
        pages = [];
      }
      if (motion?.matches) {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = color;
        paintMark(context, scale);
        shown = -1;
      } else blit(frameIndexAt(elapsedRef.current));
    };
    const tick = (now: number) => {
      // 单帧最多推进 100ms：主线程卡顿或窗口隐藏后恢复时不跳帧
      elapsedRef.current += Math.min(Math.max(now - last, 0), 100);
      last = now;
      // 尺寸变了，缓存的画面已作废，画布也被清空：记为未贴图，随后重新贴
      if (ticks++ % FIT_INTERVAL === 0 && fit()) shown = -1;
      const index = frameIndexAt(elapsedRef.current);
      // 这一帧还没走完就不重复贴图；停留在标记期间也因此没有写入
      if (index !== shown) blit(index);
      frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      // 先落到当前画面；暂停、离屏或环境不支持逐帧时到此为止
      render();
      if (
        paused ||
        !inView ||
        motion?.matches ||
        typeof requestAnimationFrame !== "function"
      )
        return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            inView = entry?.isIntersecting ?? true;
            sync();
          });
    observer?.observe(canvas);
    // 主题、材质或界面字号变化时重新取色并对齐尺寸
    const unwatch = observeAppearance(
      canvas.ownerDocument.documentElement,
      sync,
    );
    motion?.addEventListener("change", sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      unwatch();
      motion?.removeEventListener("change", sync);
    };
  }, [paused]);
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`block ${className}`}
    />
  );
}
