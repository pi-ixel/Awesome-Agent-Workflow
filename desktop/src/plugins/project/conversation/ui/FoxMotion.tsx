import { useLayoutEffect, useRef } from "react";
import frames from "./pet/fox-frames.webp";
import type { ComposerPetPose } from "./ComposerPet.tsx";

// 同一段 24 fps 原片。每行 12 格，各格以双爪底线和正脸宽度配准。
const clips = {
  resting: [2, 41, 7500],
  typing: [85, 121, 3000],
  working: [85, 121, 3000],
  thinking: [42, 60, 0],
  waiting: [42, 52, 0],
  failed: [8, 14, 0],
  completed: [122, 145, 0],
  sleeping: [146, 239, 0],
} as const;

function range(from: number, to: number) {
  return Array.from(
    { length: Math.abs(to - from) + 1 },
    (_, i) => from + Math.sign(to - from) * i,
  );
}

// 41 是正脸基准。75–78 衔接正脸和哈欠起手，79–84 衔接正脸和低头。
// 切换时沿当前动作收势，敲击只等到下一次落爪。
function settle(frame: number): number[] {
  if (frame < 42) return frame < 18 ? range(frame, 7) : [];
  if (frame <= 60) return range(frame, 41);
  if (frame <= 78) return range(frame, 75);
  if (frame <= 84) return range(frame, 79);
  if (frame <= 121) {
    const contact = [85, 95, 105, 115, 121].find((f) => f >= frame) ?? 121;
    return [...range(frame, contact), ...range(84, 79)];
  }
  // 睡稳后只剩呼吸，直接从闭眼抬头开始。
  return [...range(Math.min(frame, 186), 145), ...range(78, 75)];
}

function transition(last: number, start: number, end: number) {
  if (last >= start && last <= end) return range(last, end);
  if (last >= 85 && last <= 121 && start === 122) return range(last, end);
  if (last >= 145 && start === 146) return range(last, end);
  if (last >= 42 && last <= 60 && start === 42) return range(last, end);
  const enter =
    start === 85 || start === 122
      ? range(79, 84)
      : start === 146
        ? range(75, 78)
        : [];
  return [...settle(last), ...enter, ...range(start, end)];
}

export function FoxMotion({ pose }: { readonly pose: ComposerPetPose }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(41);
  const [start, end, pause] = clips[pose];
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || typeof window.matchMedia !== "function") return;
    const image = new Image();
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: number | undefined;
    let disposed = false;
    function play() {
      window.clearTimeout(timer);
      if (media.matches || !image.naturalWidth || disposed) return;
      const context = element?.getContext("2d");
      if (!context) return;
      const last = current.current;
      const route = transition(last, start, end);
      let index = 0;
      let next = performance.now();
      function draw() {
        if (disposed || !context || !element) return;
        const frame = route[index++];
        if (frame === undefined) return;
        context.clearRect(0, 0, 96, 104);
        context.drawImage(
          image,
          (frame % 12) * 96,
          Math.floor(frame / 12) * 104,
          96,
          104,
          0,
          0,
          96,
          104,
        );
        current.current = frame;
        element.dataset.frame = String(frame);
        next = Math.max(next + 1000 / 24, performance.now());
        if (index === route.length) {
          if (!pause) return;

          // 首次可能从动作中间恢复，下一轮总是从完整动作开始。
          route.splice(0, route.length, ...range(start, end));
          index = 0;
          next += pause;
        }
        timer = window.setTimeout(draw, next - performance.now());
      }
      draw();
    }
    image.onload = play;
    image.src = frames;
    media.addEventListener("change", play);
    return () => {
      disposed = true;
      media.removeEventListener("change", play);
      window.clearTimeout(timer);
    };
  }, [start, end, pause]);
  return (
    <canvas
      ref={canvas}
      width={96}
      height={104}
      className="composer-pet-motion"
    />
  );
}
