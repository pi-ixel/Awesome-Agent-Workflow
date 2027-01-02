const selector = "[data-workspace-file-drop]";
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, hi));

// 圆角矩形的间距等于内核矩形之间的距离减去两端半径。
function contact(
  box: DOMRect,
  card: DOMRect,
  x: number,
  y: number,
  radius: number,
) {
  const dx =
    Math.abs(x - box.left - box.width / 2) - (box.width + card.width) / 2;
  const dy =
    Math.abs(y - box.top - box.height / 2) - (box.height + card.height) / 2;
  return (
    Math.hypot(Math.max(0, dx + radius), Math.max(0, dy + radius)) - radius
  );
}

const unit = (x: number) => clamp(x, 0, 1);
function smooth(x: number) {
  const t = unit(x);
  return t * t * (3 - 2 * t);
}

// 局部距离场。只在接近输入框时分配像素缓冲，复用至收尾结束。
function surface(
  canvas: HTMLCanvasElement,
  card: DOMRect,
  target: HTMLElement,
) {
  const cached = surfaces.get(canvas);
  if (cached?.target === target) return cached;
  // 命中检测与绘制共用实际圆角。切换输入框时只更新目标的尺寸。
  const boxRadius = parseFloat(getComputedStyle(target).borderTopLeftRadius);
  if (cached) {
    cached.target = target;
    cached.boxRadius = boxRadius;
    return cached;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const style = getComputedStyle(canvas.parentElement!);
  const color = (value: string) => {
    // 填色、描边分别取样，半透明描边不能叠上上次取色的底色。
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data;
  };
  const fill = color(style.backgroundColor),
    line = color(style.borderColor);
  const cardRadius = Math.min(
    parseFloat(style.borderTopLeftRadius),
    card.height / 2,
    card.width / 2,
  );
  const res = Math.min(devicePixelRatio, 1.5);
  const W = (canvas.width = Math.ceil((card.width + 128) * res));
  const H = (canvas.height = Math.ceil((card.height + 128) * res));
  canvas.style.width = W / res + "px";
  canvas.style.height = H / res + "px";
  const pixels = ctx.createImageData(W, H);
  const state = {
    ctx,
    W,
    H,
    res,
    pixels,
    fill,
    line,
    target,
    boxRadius,
    cardRadius,
    key: "",
  };
  surfaces.set(canvas, state);
  return state;
}
interface Surface {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  res: number;
  pixels: ImageData;
  fill: Uint8ClampedArray;
  line: Uint8ClampedArray;
  target: HTMLElement;
  boxRadius: number;
  cardRadius: number;
  key: string;
}
const surfaces = new WeakMap<HTMLCanvasElement, Surface>();
const { abs, min, max, sqrt } = Math;

function connect(
  state: Surface,
  r: DOMRect,
  card: DOMRect,
  x: number,
  y: number,
  spread: number,
  wave = 0,
) {
  const { ctx, W, H, res, pixels, fill, line, cardRadius, boxRadius } = state;
  const canvas = ctx.canvas;
  canvas.style.visibility = "visible";
  const w = card.width / 2,
    h = card.height / 2;
  // 远离圆角的平行移动不改变局部轮廓。
  const key = [
    max(r.left - x, -w - 64),
    min(r.right - x, w + 64),
    max(r.top - y, -h - 64),
    min(r.bottom - y, h + 64),
    spread,
    boxRadius,
    wave,
  ].join();
  if (state.key === key && canvas.parentElement!.hasAttribute("data-joined"))
    return;
  state.key = key;
  const buf = pixels.data,
    ox = -W / (2 * res),
    oy = -H / (2 * res);
  const bx = r.left + r.width / 2 - x,
    by = r.top + r.height / 2 - y,
    hw = r.width / 2 - boxRadius,
    hh = r.height / 2 - boxRadius;
  const hx = w - cardRadius,
    hy = h - cardRadius;
  const fillAlpha = fill[3]!;
  const isTranslucent = fillAlpha < 255;
  const edgeOpacity = isTranslucent ? line[3]! / 255 : 1;
  // 只有靠近边线时才需要跨过原来的描边。拖进卡片后避免模糊按钮和正文。
  const gapX = abs(bx) - r.width / 2 - w;
  const gapY = abs(by) - r.height / 2 - h;
  let side = "";
  if (isTranslucent && max(gapX + 2 * w, gapY + 2 * h) >= 0) {
    if (gapX > gapY) side = bx < 0 ? "right" : "left";
    else side = by < 0 ? "bottom" : "top";
  }
  const preview = canvas.parentElement!;
  if (preview.dataset.joined !== side) preview.dataset.joined = side;
  buf.fill(0);
  for (let j = 0; j < H; j++) {
    const v = (j + 0.5) / res + oy,
      b = abs(v - by) - hh,
      dy = abs(v) - hy,
      bb = max(0, b) ** 2,
      dd = max(0, dy) ** 2;
    for (let i = 0; i < W; i++) {
      const u = (i + 0.5) / res + ox,
        z = abs(u - bx) - hw,
        dx = abs(u) - hx;
      const dropD =
        min(max(dx, dy), 0) + sqrt(max(0, dx) ** 2 + dd) - cardRadius;
      if (dropD > 62) continue;
      const boxD = min(max(z, b), 0) + sqrt(max(0, z) ** 2 + bb) - boxRadius;
      const local = unit(1 - (u * u + v * v) / 11250);
      const db = boxD - wave * local * local;
      // 平滑并集同时决定外沿、描边和阴影，交叠内部不再保留两条边。
      const join = max(0, spread - abs(db - dropD)) / spread;
      const dist = min(db, dropD) - spread * join * join * 0.25;
      if (dist >= 11) continue;
      const k = (j * W + i) * 4;
      const fade = smooth((62 - dropD) / 18);
      if (dist > 0.55) {
        buf[k + 3] = 21 * (1 - dist / 11) ** 2 * fade * unit(boxD / 6);
        continue;
      }
      const edge = unit(1.15 - abs(dist + 0.45)) * edgeOpacity;
      for (let c = 0; c < 3; c++)
        buf[k + c] = fill[c]! + (line[c]! - fill[c]!) * edge;
      // 玻璃连接处只绘制一层。进入输入框内的部分逐渐让出原有底色。
      const coverage = isTranslucent
        ? smooth((boxD + 6) / 18)
        : max(unit(2 - dropD), unit((boxD + 5) / 3));
      buf[k + 3] =
        (fillAlpha + (255 - fillAlpha) * edge) *
        unit(0.55 - dist) *
        fade *
        coverage;
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

export function fileDropCandidates() {
  return document.querySelectorAll<HTMLElement>(selector);
}

export function fileDropTarget(
  candidates: NodeListOf<HTMLElement>,
  preview: HTMLElement | null,
  x: number,
  y: number,
) {
  if (!preview)
    return (
      document.elementFromPoint(x, y)?.closest<HTMLElement>(selector) ?? null
    );
  const card = preview.getBoundingClientRect();
  const canvas = preview.querySelector<HTMLCanvasElement>("[data-fusion]")!;

  for (const target of candidates) {
    if (!target.isConnected || !target.matches(selector)) continue;
    const box = target.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    if (
      x < box.left - card.width / 2 - 38 ||
      x > box.right + card.width / 2 + 38 ||
      y < box.top - card.height / 2 - 38 ||
      y > box.bottom + card.height / 2 + 38
    )
      continue;
    const state = surface(canvas, card, target);
    if (!state) continue;
    const radius = state.boxRadius;
    const gap = contact(box, card, x, y, radius + state.cardRadius);
    if (gap > 38) continue;
    const hit = document.elementFromPoint(
      clamp(x, box.left + radius, box.right - radius),
      clamp(y, box.top + radius, box.bottom - radius),
    );
    if (!hit || !target.contains(hit)) continue;
    const spread = 4 + 41.8 * smooth(1 - gap / 76);
    connect(state, box, card, x, y, spread);
    return gap <= spread / 2 ? target : null;
  }
  canvas.style.visibility = "hidden";
  preview.removeAttribute("data-joined");
  return null;
}

// 引用已经投递。只移动脱离布局的副本，不占用下一次拖动的指针状态。
export function absorbFile(preview: HTMLElement, target: HTMLElement) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const card = preview.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  const dx =
    clamp(
      card.left,
      box.left + 8,
      Math.max(box.left + 8, box.right - card.width - 8),
    ) - card.left;
  const dy =
    clamp(
      card.top,
      box.top + 8,
      Math.max(box.top + 8, box.bottom - card.height - 8),
    ) - card.top;
  const copy = preview.cloneNode(true) as HTMLElement;
  const canvas = copy.querySelector<HTMLCanvasElement>("[data-fusion]")!;
  const original = preview.querySelector<HTMLCanvasElement>("[data-fusion]")!;
  const previous = surfaces.get(original);
  const ctx = canvas.getContext("2d");
  if (!previous || !ctx) return;
  ctx.drawImage(original, 0, 0);
  const state = { ...previous, ctx };
  document.body.append(copy);
  const start = performance.now();
  // 仅在收尾期间逐帧收拢连接处。复用松手时的尺寸，不在动画中触发布局读取。
  const settle = (now: number) => {
    const t = clamp((now - start) / 475, 0, 1);
    if (t >= 1 || !target.isConnected) {
      copy.remove();
      return;
    }
    const progress = 1 - (1 - t) ** 4;
    const x = card.left + card.width / 2 + dx * progress;
    const y = card.top + card.height / 2 + dy * progress;
    const wave = Math.sin(t * Math.PI * 3.3) * Math.exp(-t * 2.8) * 7.65;
    connect(state, box, card, x, y, 45.8, wave);
    copy.style.translate = `${dx * progress}px ${dy * progress}px`;
    copy.style.opacity = String(1 - smooth((t - 0.34) / 0.66));
    requestAnimationFrame(settle);
  };
  requestAnimationFrame(settle);
}
