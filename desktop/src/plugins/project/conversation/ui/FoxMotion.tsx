import { useEffect, useLayoutEffect, useRef } from "react";
import { observeAppearance } from "../../../../shared/ui/observeAppearance.ts";
import type { ComposerCostume, PetHat } from "../../types.ts";
import frames from "./pet/fox-frames.webp";
import type { ComposerPetPose, PetKeystroke } from "./ComposerPet.tsx";

const FOX_W = 96;
const FOX_H = 104;
const PAD_X = 34;
const PAD_TOP = 16;
const PAD_BOTTOM = 20;
const SCENE_W = FOX_W + PAD_X * 2;
const SCENE_H = FOX_H + PAD_TOP + PAD_BOTTOM;
const BACKING_SCALE = 2;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

// 24 fps 动作母版（每行 12 格）。#41 为正脸基准；#85/#88/#93/#98/#100/#105/#110/#115/#120 为双爪平放过渡帧。
const FLAT_FRAMES = [85, 88, 93, 98, 100, 105, 110, 115, 120] as const;
const LEFT_CLIPS: readonly (readonly number[])[] = [
  [86, 87, 88],
  [96, 97, 98],
  [101, 102, 105],
  [111, 112, 115],
];
const RIGHT_CLIPS: readonly (readonly number[])[] = [
  [89, 90, 93],
  [94, 95, 98],
  [99, 100],
  [108, 109, 110],
  [118, 119, 120],
];
const LEFT_HITS = new Set([86, 91, 96, 101, 106, 111, 116]);
const RIGHT_HITS = new Set([89, 94, 99, 103, 108, 113, 118]);

interface KeyRect {
  readonly id: number;
  readonly side: "L" | "C" | "R";
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
  readonly accent?: "primary" | "secondary";
}

const BACK_KEYS: readonly KeyRect[] = [
  // 上排键帽
  {
    id: 0,
    side: "L",
    x: 15,
    y: 4.5,
    w: 7.2,
    h: 4.4,
    r: 1.2,
    accent: "primary",
  },
  { id: 1, side: "L", x: 23.6, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 2, side: "L", x: 31.8, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 3, side: "L", x: 40, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 4, side: "C", x: 48.2, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 5, side: "R", x: 56.4, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 6, side: "R", x: 64.6, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 7, side: "R", x: 72.8, y: 4.5, w: 6.8, h: 4.4, r: 1.2 },
  { id: 8, side: "R", x: 81, y: 4.5, w: 7.2, h: 4.4, r: 1.2 },
  { id: 9, side: "R", x: 89.5, y: 4.5, w: 5.5, h: 4.4, r: 1.2 },
  // 中排键帽（双爪正下方）
  { id: 10, side: "L", x: 12.5, y: 10.2, w: 8.5, h: 4.6, r: 1.2 },
  { id: 11, side: "L", x: 22.4, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 12, side: "L", x: 31, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 13, side: "L", x: 39.6, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 14, side: "C", x: 48.2, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 15, side: "R", x: 56.8, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 16, side: "R", x: 65.4, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  { id: 17, side: "R", x: 74, y: 10.2, w: 7.2, h: 4.6, r: 1.2 },
  {
    id: 18,
    side: "R",
    x: 82.6,
    y: 10.2,
    w: 14.5,
    h: 4.6,
    r: 1.2,
    accent: "secondary",
  },
];

const FRONT_KEYS: readonly KeyRect[] = [
  { id: 20, side: "L", x: 10.5, y: 16.2, w: 9.5, h: 5, r: 1.3 },
  { id: 21, side: "L", x: 21.5, y: 16.2, w: 8.5, h: 5, r: 1.3 },
  { id: 22, side: "C", x: 31.5, y: 16.2, w: 47, h: 5, r: 1.5 },
  { id: 23, side: "R", x: 80, y: 16.2, w: 8.5, h: 5, r: 1.3 },
  { id: 24, side: "R", x: 90, y: 16.2, w: 9.5, h: 5, r: 1.3 },
];

const LEFT_KEY_IDS = [0, 1, 2, 3, 10, 11, 12, 13, 20, 21] as const;
const RIGHT_KEY_IDS = [5, 6, 7, 8, 9, 15, 16, 17, 18, 23, 24] as const;
const SPACE_KEY_ID = 22;

// 键盘在 164×140 场景中的定位（与原型 left:-4%, width:103%, bottom:-12.5%, height:27% 一致）
const KB_X = PAD_X - 0.04 * FOX_W;
const KB_W = 1.03 * FOX_W;
const KB_H = 0.27 * FOX_H;
const KB_Y = PAD_TOP + FOX_H + 0.125 * FOX_H - KB_H;
const KB_SX = KB_W / 110;
const KB_SY = KB_H / 30;

interface PetPalette {
  readonly kbBody: string;
  readonly kbEdge: string;
  readonly kbStroke: string;
  readonly kbKey: string;
  readonly kbKeyShadow: string;
  readonly kbAccent: string;
  readonly kbAccentAlt: string;
  readonly kbHit: string;
  readonly fxTick: string;
  readonly fxStar: string;
  /** 装扮另外飘出来的小片；平时没有。 */
  readonly fxPiece: string;
  readonly fxPieceAlt: string;
  readonly fxGlow: string;
  readonly deckGrad: CanvasGradient | null;
}

const MAX_PARTICLES = 64;

interface BurstParticle {
  readonly kind: "burst";
  readonly x: number;
  readonly y: number;
  readonly dir: -1 | 1;
  readonly power: number;
  readonly lineCount: number;
  age: number;
  readonly life: number;
}

interface StarParticle {
  readonly kind: "star";
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly r: number;
  readonly power: number;
  age: number;
  readonly life: number;
}

interface FlakeParticle {
  readonly kind: "flake";
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly r: number;
  readonly spin: number;
  readonly phase: number;
  readonly power: number;
  age: number;
  readonly life: number;
}

interface ConfettiParticle {
  readonly kind: "confetti";
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly r: number;
  readonly spin: number;
  readonly phase: number;
  readonly isAlt: boolean;
  readonly power: number;
  age: number;
  readonly life: number;
}

type PetParticle =
  BurstParticle | StarParticle | FlakeParticle | ConfettiParticle;

interface ActiveKeyHit {
  readonly until: number;
  readonly isSoft: boolean;
}

interface QueuedStrike {
  readonly side: "L" | "R";
  readonly isSpace: boolean;
  readonly power: number;
}

let cachedSheet: HTMLImageElement | null = null;
const cachedHats = new Map<string, HTMLImageElement>();

function getSpriteSheet(): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;
  if (cachedSheet) return cachedSheet;
  const image = new Image();
  image.src = frames;
  cachedSheet = image;
  return image;
}

function getHatImage({ src }: PetHat): HTMLImageElement | null {
  if (typeof Image === "undefined") return null;
  const existing = cachedHats.get(src);
  if (existing) return existing;
  const image = new Image();
  image.src = src;
  cachedHats.set(src, image);
  return image;
}

function range(from: number, to: number, step = 1): number[] {
  const out: number[] = [];
  const dir = to >= from ? 1 : -1;
  for (
    let frame = from;
    dir > 0 ? frame <= to : frame >= to;
    frame += dir * step
  ) {
    out.push(frame);
  }
  if (out[out.length - 1] !== to) out.push(to);
  return out;
}

function nearestFlat(frame: number): number {
  return FLAT_FRAMES.find((candidate) => candidate >= frame) ?? 120;
}

/** 抽帧加速收势回正脸 #41，保持动作顺滑且不拖泥带水。 */
function settleFast(frame: number): number[] {
  if (frame === 41) return [];
  if (frame < 42) {
    if (frame >= 12 && frame <= 17) return [...range(frame, 18, 2), 41];
    return [41];
  }
  if (frame <= 74) return range(frame, 41, 3);
  if (frame <= 78) return [...range(frame, 75, 2), 41];
  if (frame <= 84) return [...range(frame, 79, 2), 41];
  if (frame <= 121) {
    const flat = nearestFlat(frame);
    const toFlat = flat === frame ? [] : range(frame + 1, flat);
    return [...toFlat, 84, 81, 79, 41];
  }
  if (frame <= 145) return [...range(frame, 145, 2), 78, 76, 41];
  // 睡眠唤醒抽帧提速：约 400ms 即可起立响应，而非 2.2s。
  return [...range(Math.min(frame, 186), 145, 3), 78, 76, 41];
}

function buildPoseRoute(
  last: number,
  pose: ComposerPetPose,
  isInteractiveTyping: boolean,
): { route: number[]; fps: number; initialPauseMs: number } {
  switch (pose) {
    case "resting": {
      if (last === 41) return { route: [41], fps: 24, initialPauseMs: 6500 };
      const back = settleFast(last);
      return { route: back.length ? back : [41], fps: 30, initialPauseMs: 0 };
    }
    case "typing": {
      if (isInteractiveTyping) {
        if (last >= 85 && last <= 120)
          return { route: [], fps: 24, initialPauseMs: 0 };
        const base = last === 41 ? [] : settleFast(last);
        return { route: [...base, 82, 85], fps: 32, initialPauseMs: 0 };
      }
      // 演示预览模式下连续循环敲击，绝不停在半空 #121。
      if (last >= 85 && last <= 120) {
        const start = last < 120 ? last + 1 : 86;
        return { route: range(start, 120), fps: 27, initialPauseMs: 0 };
      }
      const base = last === 41 ? [] : settleFast(last);
      return {
        route: [...base, 79, 82, 85, ...range(86, 120)],
        fps: 27,
        initialPauseMs: 0,
      };
    }
    case "working": {
      if (last >= 85 && last <= 120) {
        const start = last < 120 ? last + 1 : 86;
        return { route: range(start, 120), fps: 27, initialPauseMs: 0 };
      }
      const base = last === 41 ? [] : settleFast(last);
      return {
        route: [...base, 79, 82, 85, ...range(86, 120)],
        fps: 27,
        initialPauseMs: 0,
      };
    }
    case "thinking": {
      if (last >= 42 && last <= 60)
        return { route: range(last, 60), fps: 24, initialPauseMs: 0 };
      if (last > 60 && last <= 74)
        return { route: range(last, 60), fps: 24, initialPauseMs: 0 };
      return {
        route: [...settleFast(last), ...range(42, 60)],
        fps: 26,
        initialPauseMs: 0,
      };
    }
    case "waiting": {
      if (last >= 42 && last <= 74)
        return { route: range(last, 52), fps: 24, initialPauseMs: 0 };
      return {
        route: [...settleFast(last), ...range(42, 52)],
        fps: 26,
        initialPauseMs: 0,
      };
    }
    case "completed": {
      // 从敲击态直接就近落爪后切挥手，不再硬播剩余敲击帧。
      if (last >= 85 && last <= 121) {
        const flat = nearestFlat(last);
        const toFlat = flat === last ? [] : range(last + 1, flat);
        return {
          route: [...toFlat, ...range(122, 145)],
          fps: 26,
          initialPauseMs: 0,
        };
      }
      if (last >= 122 && last <= 145)
        return { route: range(last, 145), fps: 24, initialPauseMs: 0 };
      // 从思考/待机直接抬头挥手，跳过多余的低头进场。
      return {
        route: [...settleFast(last), ...range(124, 145)],
        fps: 26,
        initialPauseMs: 0,
      };
    }
    case "failed": {
      if (last >= 8 && last <= 14)
        return { route: range(last, 14), fps: 24, initialPauseMs: 0 };
      return {
        route: [...settleFast(last), ...range(8, 14)],
        fps: 26,
        initialPauseMs: 0,
      };
    }
    case "sleeping": {
      if (last >= 145)
        return { route: range(last, 239), fps: 24, initialPauseMs: 0 };
      return {
        route: [...settleFast(last), ...range(75, 78), ...range(146, 239)],
        fps: 24,
        initialPauseMs: 0,
      };
    }
  }
}

function readPalette(
  element: HTMLElement,
  context: CanvasRenderingContext2D,
): PetPalette {
  const style = getComputedStyle(element);
  const pick = (name: string) => style.getPropertyValue(name).trim();
  const kbBody = pick("--color-pet-kb-body");
  const kbEdge = pick("--color-pet-kb-edge");
  let deckGrad: CanvasGradient | null = null;
  if (kbBody && kbEdge) {
    deckGrad = context.createLinearGradient(0, 2, 0, 25);
    deckGrad.addColorStop(0, kbBody);
    deckGrad.addColorStop(1, kbEdge);
  }
  return {
    kbBody,
    kbEdge,
    kbStroke: pick("--color-pet-kb-stroke"),
    kbKey: pick("--color-pet-kb-key"),
    kbKeyShadow: pick("--color-pet-kb-key-shadow"),
    kbAccent: pick("--color-pet-kb-accent"),
    kbAccentAlt: pick("--color-pet-kb-accent-alt"),
    kbHit: pick("--color-pet-kb-hit"),
    fxTick: pick("--color-pet-fx-tick"),
    fxStar: pick("--color-pet-fx-star"),
    fxPiece: pick("--color-pet-fx-piece"),
    fxPieceAlt: pick("--color-pet-fx-piece-alt"),
    fxGlow: pick("--color-pet-fx-glow"),
    deckGrad,
  };
}

interface HatPose {
  readonly x: number;
  readonly y: number;
  readonly rot: number;
  readonly scale: number;
}

const DEG = Math.PI / 180;
const HAT_BASE_W = 48;
const HAT_BASE_H = (118 / 192) * HAT_BASE_W;

/** 根据精灵帧区间定位小狐狸头顶锚点，确保歪头、敲字、趴睡时头饰下沿自然贴合耳间。 */
function resolveHatPose(frame: number): HatPose {
  if (frame <= 41) {
    return { x: 49.5, y: 29.5, rot: -3 * DEG, scale: 1 };
  }
  if (frame <= 74) {
    const t = Math.min(1, (frame - 41) / 18);
    return {
      x: 49.5 + t * 8.5,
      y: 29.5 - t * 2.5,
      rot: (-3 + t * 18) * DEG,
      scale: 1 - t * 0.02,
    };
  }
  if (frame <= 84) {
    const t = (frame - 74) / 10;
    return {
      x: 49.5 + t,
      y: 29.5 + t * 2.5,
      rot: (-3 + t) * DEG,
      scale: 1,
    };
  }
  if (frame <= 121) {
    return { x: 50.5, y: 32, rot: -2 * DEG, scale: 1 };
  }
  if (frame <= 145) {
    const bob = Math.sin(((frame - 122) / 23) * Math.PI * 2);
    return {
      x: 50,
      y: 30 + bob * 0.45,
      rot: (-3 + bob * 2.2) * DEG,
      scale: 1,
    };
  }
  const sleepT = Math.max(0, Math.min(1, (frame - 156) / 28));
  return {
    x: 49.5 - sleepT * 0.5,
    y: 29.5 + sleepT * 22.5,
    rot: (-3 + sleepT) * DEG,
    scale: 1 - sleepT * 0.1,
  };
}

function paintHat(
  context: CanvasRenderingContext2D,
  hat: PetHat,
  frame: number,
  sway: number,
  bounceY: number,
) {
  const image = getHatImage(hat);
  if (!image?.complete || !image.naturalWidth) return;
  const anchor = resolveHatPose(frame);
  const clampedSway = Math.max(-1, Math.min(1, sway));

  context.save();
  context.translate(
    PAD_X + anchor.x + hat.dx,
    PAD_TOP + anchor.y + hat.dy + bounceY * 0.4,
  );
  context.rotate(anchor.rot + hat.tilt * DEG + clampedSway * 0.12);
  context.scale(anchor.scale, anchor.scale);
  context.drawImage(
    image,
    -HAT_BASE_W * hat.pivotX,
    -HAT_BASE_H * 0.88,
    HAT_BASE_W,
    HAT_BASE_H,
  );
  context.restore();
}

function drawRoundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  context.beginPath();
  context.roundRect(x, y, w, h, r);
}

function paintKeycap(
  context: CanvasRenderingContext2D,
  key: KeyRect,
  palette: PetPalette,
  hit: ActiveKeyHit | undefined,
  hasStroke: boolean,
) {
  const pressY = hit ? (hit.isSoft ? 1.0 : 1.8) : 0;
  const scaleY = hit ? (hit.isSoft ? 0.86 : 0.74) : 1;
  const h = key.h * scaleY;
  const y = key.y + (key.h - h) + pressY;
  drawRoundedRect(context, key.x, y, key.w, h, key.r);
  context.fillStyle = hit
    ? palette.kbHit
    : key.accent === "secondary"
      ? palette.kbAccentAlt || palette.kbAccent
      : key.accent === "primary"
        ? palette.kbAccent
        : palette.kbKey;
  context.fill();
  if (hasStroke && palette.kbKeyShadow) {
    context.strokeStyle = palette.kbKeyShadow;
    context.lineWidth = 0.6;
    context.stroke();
  }
}

function applyKeyboardTransform(
  context: CanvasRenderingContext2D,
  visibility: number,
  bounceY: number,
  bounceRot: number,
) {
  const slideY = (1 - visibility) * 4;
  const scaleX = 0.92 + visibility * 0.08;
  const scaleY = 0.75 + visibility * 0.25;
  const pivotX = KB_X + KB_W / 2;
  const pivotY = KB_Y + KB_H;
  context.translate(pivotX, pivotY + slideY + bounceY);
  context.rotate(bounceRot);
  context.scale(scaleX, scaleY);
  context.translate(-KB_W / 2, -KB_H);
  context.scale(KB_SX, KB_SY);
}

function paintKeyboardBack(
  context: CanvasRenderingContext2D,
  palette: PetPalette,
  visibility: number,
  bounceY: number,
  bounceRot: number,
  underglowAlpha: number,
  underglowSide: "L" | "R",
  activeKeys: ReadonlyMap<number, ActiveKeyHit>,
) {
  if (visibility <= 0.01 || !palette.kbBody) return;

  // 底缘紫光晕（随力度柔和显现）
  if (underglowAlpha > 0.01 && palette.fxGlow) {
    context.save();
    const glowX = KB_X + KB_W * (underglowSide === "L" ? 0.3 : 0.7);
    const glowY = KB_Y + KB_H - 1;
    const gradient = context.createRadialGradient(
      glowX,
      glowY,
      2,
      glowX,
      glowY,
      KB_W * 0.5,
    );
    gradient.addColorStop(0, palette.fxGlow);
    gradient.addColorStop(1, "transparent");
    context.globalAlpha = visibility * underglowAlpha * 0.62;
    context.fillStyle = gradient;
    context.beginPath();
    context.ellipse(glowX, glowY, KB_W * 0.48, 6.5, 0, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  context.save();
  context.globalAlpha = visibility;
  applyKeyboardTransform(context, visibility, bounceY, bounceRot);

  // 斜透视 60% 键盘背板
  context.beginPath();
  context.moveTo(12, 4);
  context.quadraticCurveTo(13, 2, 16, 2);
  context.lineTo(94, 2);
  context.quadraticCurveTo(97, 2, 98, 4);
  context.lineTo(105, 22);
  context.quadraticCurveTo(106, 25, 102, 25);
  context.lineTo(8, 25);
  context.quadraticCurveTo(4, 25, 5, 22);
  context.closePath();
  context.fillStyle = palette.deckGrad ?? palette.kbBody;
  context.fill();
  if (palette.kbStroke) {
    context.strokeStyle = palette.kbStroke;
    context.lineWidth = 1.2;
    context.stroke();
  }

  for (const key of BACK_KEYS) {
    paintKeycap(context, key, palette, activeKeys.get(key.id), false);
  }
  context.restore();
}

function paintKeyboardFront(
  context: CanvasRenderingContext2D,
  palette: PetPalette,
  visibility: number,
  bounceY: number,
  bounceRot: number,
  activeKeys: ReadonlyMap<number, ActiveKeyHit>,
) {
  if (visibility <= 0.01 || !palette.kbEdge) return;
  context.save();
  context.globalAlpha = visibility;
  applyKeyboardTransform(context, visibility, bounceY, bounceRot);

  // 前唇 3D 厚度
  context.beginPath();
  context.moveTo(6.5, 23);
  context.lineTo(103.5, 23);
  context.quadraticCurveTo(104.5, 26.8, 100.5, 27.2);
  context.lineTo(9.5, 27.2);
  context.quadraticCurveTo(5.5, 26.8, 6.5, 23);
  context.closePath();
  context.fillStyle = palette.kbEdge;
  context.fill();

  for (const key of FRONT_KEYS) {
    paintKeycap(context, key, palette, activeKeys.get(key.id), true);
  }
  context.restore();
}

function paintParticles(
  context: CanvasRenderingContext2D,
  palette: PetPalette,
  particles: readonly PetParticle[],
) {
  if (!particles.length) return;
  for (const particle of particles) {
    const t = particle.age / particle.life;
    const easeOut = 1 - Math.pow(1 - t, 3);
    const alpha =
      (t < 0.14 ? t / 0.14 : Math.pow(1 - (t - 0.14) / 0.86, 1.35)) *
      (0.45 + particle.power * 0.55);

    if (particle.kind === "burst" && palette.fxTick) {
      const angles =
        particle.dir < 0 ? [-2.25, -2.72, -1.78] : [-0.89, -0.42, -1.36];
      const innerR = 3.5 + easeOut * (5.5 + particle.power * 7.5);
      const len = (4 + particle.power * 6) * (1 - t * 0.38);
      context.save();
      context.globalAlpha = alpha;
      context.strokeStyle = palette.fxTick;
      context.lineWidth = 1.4 + particle.power * 1.4;
      context.lineCap = "round";
      for (let i = 0; i < particle.lineCount; i++) {
        const angle = angles[i]!;
        context.beginPath();
        context.moveTo(
          particle.x + Math.cos(angle) * innerR,
          particle.y + Math.sin(angle) * innerR,
        );
        context.lineTo(
          particle.x + Math.cos(angle) * (innerR + len),
          particle.y + Math.sin(angle) * (innerR + len),
        );
        context.stroke();
      }
      context.restore();
    } else if (particle.kind === "flake" && palette.fxPiece) {
      const swayX = Math.sin(particle.age * 0.011 + particle.phase) * 2.2;
      const x = particle.x + particle.vx * particle.age + swayX;
      const y =
        particle.y + particle.vy * particle.age + 0.000045 * particle.age ** 2;
      const r = particle.r * (1.1 - t * 0.35);
      context.save();
      context.globalAlpha = alpha;
      context.translate(x, y);
      context.rotate(particle.phase + particle.age * particle.spin);
      context.strokeStyle = palette.fxPiece;
      context.lineWidth = Math.max(0.85, r * 0.34);
      context.lineCap = "round";
      for (let i = 0; i < 3; i++) {
        const angle = (i * Math.PI) / 3;
        const dx = Math.cos(angle) * r;
        const dy = Math.sin(angle) * r;
        context.beginPath();
        context.moveTo(-dx, -dy);
        context.lineTo(dx, dy);
        context.stroke();
      }
      context.restore();
    } else if (particle.kind === "confetti") {
      const color = particle.isAlt ? palette.fxPieceAlt : palette.fxPiece;
      if (!color) continue;
      const swayX = Math.sin(particle.age * 0.012 + particle.phase) * 2.1;
      const x = particle.x + particle.vx * particle.age + swayX;
      const y =
        particle.y + particle.vy * particle.age + 0.000055 * particle.age ** 2;
      const r = particle.r * (1.05 - t * 0.25);
      const flip =
        0.45 + 0.55 * Math.abs(Math.cos(particle.age * 0.014 + particle.phase));
      context.save();
      context.globalAlpha = alpha;
      context.translate(x, y);
      context.rotate(particle.phase + particle.age * particle.spin);
      context.scale(1, flip);
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(0, -r * 1.15);
      context.lineTo(r * 0.8, 0);
      context.lineTo(0, r * 1.15);
      context.lineTo(-r * 0.8, 0);
      context.closePath();
      context.fill();
      context.restore();
    } else if (particle.kind === "star" && palette.fxStar) {
      const x = particle.x + particle.vx * particle.age;
      const y =
        particle.y + particle.vy * particle.age + 0.00006 * particle.age ** 2;
      const s = particle.r * (1.2 - t * 0.5);
      context.save();
      context.globalAlpha = alpha;
      context.translate(x, y);
      context.fillStyle = palette.fxStar;
      context.beginPath();
      context.moveTo(0, -s * 1.45);
      context.quadraticCurveTo(0, 0, s * 1.45, 0);
      context.quadraticCurveTo(0, 0, 0, s * 1.45);
      context.quadraticCurveTo(0, 0, -s * 1.45, 0);
      context.quadraticCurveTo(0, 0, 0, -s * 1.45);
      context.fill();
      context.restore();
    }
  }
}

function computeTypingFps(power: number): number {
  return 14 + Math.pow(power, 1.1) * 30;
}

export function FoxMotion({
  pose,
  costume = null,
  isPreview = false,
  subscribeKeystroke,
}: {
  readonly pose: ComposerPetPose;
  readonly costume?: ComposerCostume | null;
  readonly isPreview?: boolean;
  readonly subscribeKeystroke?: (
    listener: (stroke: PetKeystroke) => void,
  ) => () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<{
    currentFrame: number;
    pose: ComposerPetPose;
    costume: ComposerCostume | null;
    isPreview: boolean;
    route: number[];
    routeIndex: number;
    frameDurationMs: number;
    lastFrameAt: number;
    pauseUntil: number;
    keyTimestamps: number[];
    lastKeyAt: number;
    intensity: number;
    pendingStrikes: QueuedStrike[];
    nextHand: "L" | "R";
    leftClipIndex: number;
    rightClipIndex: number;
    activeStrikePower: number;
    activeStrikeSpace: boolean;
    kbVisibility: number;
    bounceY: number;
    bounceRot: number;
    bounceUntil: number;
    hatSway: number;
    hatSwayVel: number;
    underglowAlpha: number;
    underglowSide: "L" | "R";
    underglowUntil: number;
    activeKeys: Map<number, ActiveKeyHit>;
    particles: PetParticle[];
    palette: PetPalette | null;
    wake: (() => void) | null;
    repaint: (() => void) | null;
  }>({
    currentFrame: 41,
    pose,
    costume,
    isPreview,
    route: [41],
    routeIndex: 0,
    frameDurationMs: 1000 / 24,
    lastFrameAt: 0,
    pauseUntil: 0,
    keyTimestamps: [],
    lastKeyAt: 0,
    intensity: 0,
    pendingStrikes: [],
    nextHand: "L",
    leftClipIndex: 0,
    rightClipIndex: 0,
    activeStrikePower: 0.4,
    activeStrikeSpace: false,
    kbVisibility: 0,
    bounceY: 0,
    bounceRot: 0,
    bounceUntil: 0,
    hatSway: 0,
    hatSwayVel: 0,
    underglowAlpha: 0,
    underglowSide: "L",
    underglowUntil: 0,
    activeKeys: new Map(),
    particles: [],
    palette: null,
    wake: null,
    repaint: null,
  });

  // 订阅真实击键：左/右半区驱动对应爪子，手速实时映射帧率与特效力度。
  useEffect(() => {
    if (!subscribeKeystroke) return;
    return subscribeKeystroke((stroke) => {
      const state = engineRef.current;
      const now = stroke.at;
      const gap = state.lastKeyAt ? now - state.lastKeyAt : 900;
      state.lastKeyAt = now;
      state.keyTimestamps.push(now);
      state.keyTimestamps = state.keyTimestamps.filter((t) => now - t < 1500);

      const rollingKps = state.keyTimestamps.length / 1.5;
      const instantKps = Math.min(14, 1000 / Math.max(60, gap));
      const effectiveKps =
        state.keyTimestamps.length <= 2
          ? instantKps * 0.55
          : rollingKps * 0.45 + instantKps * 0.55;
      const target = Math.max(0.1, Math.min(1, (effectiveKps - 0.5) / 8.5));
      state.intensity = Math.max(
        state.intensity * 0.55 + target * 0.45,
        target * 0.85,
      );

      const side = stroke.side ?? state.nextHand;
      state.nextHand = side === "L" ? "R" : "L";

      if (state.pendingStrikes.length >= 2) state.pendingStrikes.shift();
      state.pendingStrikes.push({
        side,
        isSpace: stroke.isSpace,
        power: state.intensity,
      });

      if (state.pose === "typing" && !state.isPreview) {
        state.pauseUntil = 0;
        state.frameDurationMs = Math.min(
          state.frameDurationMs,
          1000 / computeTypingFps(state.intensity),
        );
        state.wake?.();
      }
    });
  }, [subscribeKeystroke]);

  // 姿态切换时只更新路由，不重建 Image 或清画布。
  useLayoutEffect(() => {
    const state = engineRef.current;
    state.pose = pose;
    state.isPreview = isPreview;
    const isInteractiveTyping = pose === "typing" && !isPreview;
    if (pose !== "typing") {
      state.pendingStrikes = [];
    }
    const plan = buildPoseRoute(state.currentFrame, pose, isInteractiveTyping);
    state.route = plan.route;
    state.routeIndex = 0;
    state.frameDurationMs = 1000 / plan.fps;
    state.pauseUntil = plan.initialPauseMs
      ? performance.now() + plan.initialPauseMs
      : 0;
    state.lastFrameAt = 0;
    state.wake?.();
  }, [pose, isPreview]);

  // 换装时同步头饰、配色和粒子，立即重绘一帧；头饰还没载入时载入后再补一帧。
  useLayoutEffect(() => {
    const state = engineRef.current;
    state.costume = costume;
    state.palette = null;
    if (!costume) {
      state.hatSway = 0;
      state.hatSwayVel = 0;
    }
    const trigger = () => state.repaint?.();
    trigger();
    const hat = costume && getHatImage(costume.hat);
    if (hat && (!hat.complete || !hat.naturalWidth)) {
      hat.addEventListener("load", trigger, { once: true });
      return () => hat.removeEventListener("load", trigger);
    }
    return undefined;
  }, [costume]);

  // 渲染循环：仅在有动画/过渡/特效时运行 rAF，静止待机时退回单次定时器零占用。
  useLayoutEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof window.matchMedia !== "function") return;
    const context = element.getContext("2d");
    const sheet = getSpriteSheet();
    if (!context || !sheet) return;

    const state = engineRef.current;
    const media = window.matchMedia(REDUCED_MOTION);
    let rafId = 0;
    let sleepTimer: number | undefined;
    let lastRafAt = 0;
    let isInView = true;
    let hadVisualFx = false;
    let hasPainted = false;
    let lastFrameAttr = "";
    let lastKeyboardAttr = "";
    let disposed = false;

    const refreshPalette = () => {
      state.palette = readPalette(element, context);
    };

    const triggerHitFeedback = (
      side: "L" | "R",
      rawPower: number,
      isSpace: boolean,
      now: number,
    ) => {
      const power = Math.max(0.08, Math.min(1, rawPower));
      const isSoft = power < 0.3;
      const hitDuration = Math.round(135 - power * 45);
      const pool = side === "L" ? LEFT_KEY_IDS : RIGHT_KEY_IDS;
      const mainKey = isSpace
        ? SPACE_KEY_ID
        : pool[Math.floor(Math.random() * pool.length)]!;
      state.activeKeys.set(mainKey, { until: now + hitDuration, isSoft });
      if (!isSpace && power > 0.48) {
        const neighbor = side === "L" ? 21 : 23;
        state.activeKeys.set(neighbor, { until: now + 90, isSoft: true });
      }

      state.bounceY = 0.25 + power * 1.15;
      state.bounceRot =
        ((side === "L" ? -1 : 1) *
          (power < 0.25 ? 0.15 : 0.4 + power * 1.3) *
          Math.PI) /
        180;
      state.bounceUntil = now + Math.round(105 - power * 30);
      if (state.costume) {
        state.hatSwayVel += (side === "L" ? -1 : 1) * (0.0055 + power * 0.0085);
      }

      state.underglowAlpha = Math.min(1, 0.14 + power * 0.9);
      state.underglowSide = side;
      state.underglowUntil = now + Math.round(160 + power * 85);

      // 避开白毛区域，在键盘左右外侧弹出“咔哒”短线、星芒和装扮带来的雪花或彩纸。
      const dir: -1 | 1 = side === "L" ? -1 : 1;
      const edgeX = side === "L" ? PAD_X - 2 : PAD_X + FOX_W + 2;
      const edgeY = PAD_TOP + FOX_H - 9;
      const lineCount = power < 0.28 ? 1 : power < 0.62 ? 2 : 3;
      state.particles.push({
        kind: "burst",
        x: edgeX + dir * 2,
        y: edgeY,
        dir,
        power,
        lineCount,
        age: 0,
        life: 210 + power * 115,
      });
      const particleKind = state.costume?.particle;
      if (particleKind === "flake" && power >= 0.14) {
        state.particles.push({
          kind: "flake",
          x: edgeX + dir * 5.5,
          y: edgeY - 5,
          vx: dir * (0.018 + power * 0.022),
          vy: -(0.03 + power * 0.028),
          r: 2.3 + power * 1.5,
          spin: dir * 0.0042,
          phase: (now % 628) / 100,
          power,
          age: 0,
          life: 360 + power * 170,
        });
      } else if (particleKind === "confetti" && power >= 0.14) {
        const count = power >= 0.65 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          state.particles.push({
            kind: "confetti",
            x: edgeX + dir * (5 + i * 4.5),
            y: edgeY - 5 - i * 3.5,
            vx: dir * (0.02 + power * 0.024 + i * 0.006),
            vy: -(0.034 + power * 0.03 + i * 0.008),
            r: 2.2 + power * 1.35,
            spin: dir * (0.0055 + i * 0.0025),
            phase: ((now + i * 190) % 628) / 100,
            isAlt: (Math.round(now) + i) % 2 === 0,
            power,
            age: 0,
            life: 360 + power * 165,
          });
        }
      }
      if (power >= 0.4) {
        const count = power >= 0.76 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          state.particles.push({
            kind: "star",
            x: edgeX + dir * (9 + i * 5),
            y: edgeY - 7 - i * 4.5,
            vx: dir * (0.022 + power * 0.026 + i * 0.008),
            vy: -(0.036 + power * 0.034 + i * 0.01),
            r: 1.85 + power * 1.6 - i * 0.4,
            power,
            age: 0,
            life: 270 + power * 130,
          });
        }
      }
      if (state.particles.length > MAX_PARTICLES) {
        state.particles.splice(0, state.particles.length - MAX_PARTICLES);
      }
    };

    const dequeueStrike = () => {
      const next = state.pendingStrikes.shift();
      if (!next) return false;
      state.activeStrikePower = next.power;
      state.activeStrikeSpace = next.isSpace;
      const isFast = next.power > 0.65 || state.pendingStrikes.length > 0;
      const clips = next.side === "L" ? LEFT_CLIPS : RIGHT_CLIPS;
      const clipIndex =
        next.side === "L" ? state.leftClipIndex++ : state.rightClipIndex++;
      const full = clips[clipIndex % clips.length]!;
      const strikeFrames = isFast ? [full[0]!, full[full.length - 1]!] : full;
      const dip = state.currentFrame < 84 ? [82, 85] : [];
      state.route = [...dip, ...strikeFrames];
      state.routeIndex = 0;
      state.frameDurationMs = 1000 / computeTypingFps(next.power);
      return true;
    };

    const paint = (now: number) => {
      if (!sheet.complete || !sheet.naturalWidth) return;
      const palette = state.palette ?? readPalette(element, context);
      state.palette = palette;
      const frame = state.currentFrame;
      const hasBounce = now < state.bounceUntil;
      const bounceY = hasBounce ? state.bounceY : 0;
      const bounceRot = hasBounce ? state.bounceRot : 0;
      const underglowAlpha =
        now < state.underglowUntil ? state.underglowAlpha : 0;

      context.setTransform(BACKING_SCALE, 0, 0, BACKING_SCALE, 0, 0);
      context.clearRect(0, 0, SCENE_W, SCENE_H);

      paintKeyboardBack(
        context,
        palette,
        state.kbVisibility,
        bounceY,
        bounceRot,
        underglowAlpha,
        state.underglowSide,
        state.activeKeys,
      );

      context.drawImage(
        sheet,
        (frame % 12) * FOX_W,
        Math.floor(frame / 12) * FOX_H,
        FOX_W,
        FOX_H,
        PAD_X,
        PAD_TOP,
        FOX_W,
        FOX_H,
      );

      if (state.costume)
        paintHat(context, state.costume.hat, frame, state.hatSway, bounceY);

      paintKeyboardFront(
        context,
        palette,
        state.kbVisibility,
        bounceY,
        bounceRot,
        state.activeKeys,
      );

      paintParticles(context, palette, state.particles);

      const frameAttr = String(frame);
      if (frameAttr !== lastFrameAttr) {
        lastFrameAttr = frameAttr;
        element.dataset.frame = frameAttr;
      }
      const keyboardAttr = state.kbVisibility > 0.05 ? "visible" : "hidden";
      if (keyboardAttr !== lastKeyboardAttr) {
        lastKeyboardAttr = keyboardAttr;
        element.dataset.keyboard = keyboardAttr;
      }
      hasPainted = true;
    };

    const step = (now: number) => {
      rafId = 0;
      if (
        disposed ||
        !isInView ||
        media.matches ||
        !sheet.complete ||
        !sheet.naturalWidth
      )
        return;

      const dt = lastRafAt ? Math.min(64, Math.max(0, now - lastRafAt)) : 16;
      lastRafAt = now;

      // 键盘显隐平滑滑入/收起（约 150ms）
      const targetKb =
        state.pose === "typing" || state.pose === "working" ? 1 : 0;
      const prevKbVisibility = state.kbVisibility;
      const kbDelta = dt / 150;
      if (state.kbVisibility < targetKb)
        state.kbVisibility = Math.min(targetKb, state.kbVisibility + kbDelta);
      else if (state.kbVisibility > targetKb)
        state.kbVisibility = Math.max(targetKb, state.kbVisibility - kbDelta);

      // 停手后力度平滑回落
      if (state.pose === "typing" && !state.isPreview) {
        if (now - state.lastKeyAt > 260) {
          state.intensity = Math.max(
            0.06,
            state.intensity * Math.pow(0.996, dt),
          );
        }
      } else if (state.pose !== "working") {
        state.intensity = Math.max(0, state.intensity - dt * 0.0022);
      }

      // 过期按键高亮与粒子推进
      let fxMutated = prevKbVisibility !== state.kbVisibility;
      for (const [id, hit] of state.activeKeys) {
        if (now >= hit.until) {
          state.activeKeys.delete(id);
          fxMutated = true;
        }
      }
      if (state.particles.length) {
        fxMutated = true;
        let write = 0;
        for (let i = 0; i < state.particles.length; i++) {
          const particle = state.particles[i]!;
          particle.age += dt;
          if (particle.age < particle.life) {
            state.particles[write++] = particle;
          }
        }
        state.particles.length = write;
      }

      // 帽尖弹性阻尼回中，静置后完全归零不占 rAF。
      const isHatMoving =
        Math.abs(state.hatSway) > 0.002 || Math.abs(state.hatSwayVel) > 0.0004;
      if (isHatMoving) {
        fxMutated = true;
        const accel = -0.00024 * state.hatSway;
        state.hatSwayVel =
          (state.hatSwayVel + accel * dt) * Math.pow(0.992, dt);
        state.hatSway = Math.max(
          -1,
          Math.min(1, state.hatSway + state.hatSwayVel * dt),
        );
        if (
          Math.abs(state.hatSway) <= 0.002 &&
          Math.abs(state.hatSwayVel) <= 0.0004
        ) {
          state.hatSway = 0;
          state.hatSwayVel = 0;
        }
      }

      // 停顿到期后继续下一段自然循环
      if (state.pauseUntil && now >= state.pauseUntil) {
        state.pauseUntil = 0;
        if (state.pose === "resting") {
          state.route = [...range(8, 22), 41];
          state.routeIndex = 0;
          state.frameDurationMs = 1000 / 24;
        } else if (state.pose === "working") {
          state.route = range(86, 120);
          state.routeIndex = 0;
          state.frameDurationMs = 1000 / 27;
        } else if (state.pose === "thinking") {
          state.route = [...range(61, 74, 2), ...range(72, 60, 2)];
          state.routeIndex = 0;
          state.frameDurationMs = 1000 / 10;
        } else if (state.pose === "waiting") {
          state.route = [51, 50, 49, 50, 51, 52];
          state.routeIndex = 0;
          state.frameDurationMs = 1000 / 10;
        } else if (state.pose === "sleeping") {
          state.route = [...range(238, 186, 4), ...range(190, 239, 4)];
          state.routeIndex = 0;
          state.frameDurationMs = 1000 / 10;
        }
      }

      // 交互打字时优先立刻消费待敲队列：当前击键已落爪进入回收帧且已有新按键等待时直接衔接下一击，避免被尾帧拖慢。
      const canPreemptRecovery =
        state.currentFrame >= 85 &&
        state.routeIndex > 0 &&
        state.routeIndex < state.route.length &&
        !LEFT_HITS.has(state.route[state.routeIndex]!) &&
        !RIGHT_HITS.has(state.route[state.routeIndex]!);
      if (
        state.pose === "typing" &&
        !state.isPreview &&
        state.pendingStrikes.length > 0 &&
        (state.routeIndex >= state.route.length || canPreemptRecovery)
      ) {
        dequeueStrike();
      }

      // 推进精灵帧
      let frameChanged = false;
      if (
        !state.pauseUntil &&
        (state.lastFrameAt === 0 ||
          now - state.lastFrameAt >= state.frameDurationMs)
      ) {
        const elapsed = state.lastFrameAt ? now - state.lastFrameAt : 0;
        state.lastFrameAt = now;
        if (state.routeIndex < state.route.length) {
          // 若主线程/合成器偶发长帧（如冷启动着色器编译），跳过纯低头过渡帧追齐进度，但不跳过真实击键帧。
          if (
            state.pose === "typing" &&
            !state.isPreview &&
            elapsed >= state.frameDurationMs * 2
          ) {
            while (
              state.routeIndex + 1 < state.route.length &&
              state.route[state.routeIndex]! < 85
            ) {
              state.routeIndex++;
            }
          }
          const prev = state.currentFrame;
          const next = state.route[state.routeIndex++]!;
          state.currentFrame = next;
          frameChanged = prev !== next || !hasPainted;

          if (
            (state.pose === "typing" || state.pose === "working") &&
            prev !== next
          ) {
            const power =
              state.pose === "working"
                ? 0.52
                : state.isPreview
                  ? 0.56
                  : state.activeStrikePower;
            const isSpace =
              state.pose === "typing" &&
              !state.isPreview &&
              state.activeStrikeSpace;
            if (LEFT_HITS.has(next)) {
              triggerHitFeedback("L", power, isSpace, now);
              fxMutated = true;
            } else if (RIGHT_HITS.has(next)) {
              triggerHitFeedback("R", power, isSpace, now);
              fxMutated = true;
            }
          }
        } else {
          // 当前动作段播放完毕，决定循环、微停或收束
          if (state.pose === "resting") {
            state.pauseUntil = now + 6500;
          } else if (state.pose === "working") {
            state.route = [85];
            state.routeIndex = 0;
            state.pauseUntil = now + 260;
          } else if (state.pose === "typing" && state.isPreview) {
            state.route = range(86, 120);
            state.routeIndex = 0;
            state.frameDurationMs = 1000 / 27;
          } else if (state.pose === "typing") {
            dequeueStrike();
          } else if (state.pose === "thinking") {
            state.pauseUntil = now + 2200;
          } else if (state.pose === "waiting") {
            state.pauseUntil = now + 2400;
          } else if (state.pose === "sleeping") {
            state.pauseUntil = now + 2800;
          }
        }
      }

      const hasRouteLeft = state.routeIndex < state.route.length;
      const hasVisualFx =
        state.kbVisibility !== targetKb ||
        state.particles.length > 0 ||
        state.activeKeys.size > 0 ||
        now < state.bounceUntil ||
        now < state.underglowUntil ||
        Math.abs(state.hatSway) > 0.002 ||
        Math.abs(state.hatSwayVel) > 0.0004;
      const hasPending =
        state.pose === "typing" &&
        !state.isPreview &&
        state.pendingStrikes.length > 0;

      // 仅在画面确实发生变化或特效刚结束需清空时才重绘，避免 60fps 重复绘制静止帧。
      if (
        frameChanged ||
        fxMutated ||
        hasVisualFx ||
        hadVisualFx ||
        !hasPainted
      ) {
        paint(now);
      }
      hadVisualFx = hasVisualFx;

      if (hasVisualFx || hasPending) {
        rafId = requestAnimationFrame(step);
      } else if (hasRouteLeft && !state.pauseUntil) {
        // 纯精灵帧推进按真实帧间隔精准唤醒，不空转 60fps rAF。
        lastRafAt = 0;
        const remaining = state.frameDurationMs - (now - state.lastFrameAt);
        window.clearTimeout(sleepTimer);
        sleepTimer = window.setTimeout(schedule, Math.max(16, remaining));
      } else if (state.pauseUntil > now) {
        // 完全静止等待下次眨眼/呼吸时退回单次定时器，释放 rAF。
        lastRafAt = 0;
        window.clearTimeout(sleepTimer);
        sleepTimer = window.setTimeout(
          schedule,
          Math.max(16, state.pauseUntil - now),
        );
      } else {
        lastRafAt = 0;
      }
    };

    const schedule = () => {
      if (
        disposed ||
        !isInView ||
        media.matches ||
        !sheet.complete ||
        !sheet.naturalWidth
      )
        return;
      window.clearTimeout(sleepTimer);
      if (!rafId) {
        lastRafAt = 0;
        rafId = requestAnimationFrame(step);
      }
    };

    state.wake = schedule;
    state.repaint = () => {
      if (disposed || media.matches) return;
      refreshPalette();
      if (isInView) paint(performance.now());
    };

    const onReady = () => {
      if (disposed || !isInView || media.matches) return;
      paint(performance.now());
      schedule();
    };

    // 问答卡片遮隐、窄窗隐藏或离开视口时立即暂停调度，恢复可见后无缝续播。
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            isInView = entry?.isIntersecting ?? true;
            if (!isInView) {
              cancelAnimationFrame(rafId);
              rafId = 0;
              window.clearTimeout(sleepTimer);
              lastRafAt = 0;
            } else {
              onReady();
            }
          });
    observer?.observe(element);

    const unwatch = observeAppearance(
      element.ownerDocument.documentElement,
      () => {
        if (media.matches) return;
        refreshPalette();
        if (isInView) paint(performance.now());
      },
    );

    media.addEventListener("change", onReady);
    if (sheet.complete && sheet.naturalWidth) {
      onReady();
    } else {
      sheet.addEventListener("load", onReady, { once: true });
    }

    return () => {
      disposed = true;
      state.wake = null;
      state.repaint = null;
      cancelAnimationFrame(rafId);
      window.clearTimeout(sleepTimer);
      observer?.disconnect();
      unwatch();
      media.removeEventListener("change", onReady);
      sheet.removeEventListener("load", onReady);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      width={SCENE_W * BACKING_SCALE}
      height={SCENE_H * BACKING_SCALE}
      className="composer-pet-motion"
    />
  );
}
