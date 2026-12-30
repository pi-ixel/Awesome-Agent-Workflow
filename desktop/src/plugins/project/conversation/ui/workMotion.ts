import { createContext } from "react";
import type { workIcons } from "./workSummary.ts";
import "./motion/atlas.css";

export const liveWorkContext = createContext(false);

const sheets: Record<keyof typeof workIcons, Record<32 | 64, string>> = {
  thought: {
    32: new URL("./motion/thought-32.webp", import.meta.url).href,
    64: new URL("./motion/thought-64.webp", import.meta.url).href,
  },
  execute: {
    32: new URL("./motion/terminal-32.webp", import.meta.url).href,
    64: new URL("./motion/terminal-64.webp", import.meta.url).href,
  },
  search: {
    32: new URL("./motion/search-32.webp", import.meta.url).href,
    64: new URL("./motion/search-64.webp", import.meta.url).href,
  },
  read: {
    32: new URL("./motion/read-32.webp", import.meta.url).href,
    64: new URL("./motion/read-64.webp", import.meta.url).href,
  },
  edit: {
    32: new URL("./motion/edit-32.webp", import.meta.url).href,
    64: new URL("./motion/edit-64.webp", import.meta.url).href,
  },
  task: {
    32: new URL("./motion/task-32.webp", import.meta.url).href,
    64: new URL("./motion/task-64.webp", import.meta.url).href,
  },
  fetch: {
    32: new URL("./motion/network-32.webp", import.meta.url).href,
    64: new URL("./motion/network-64.webp", import.meta.url).href,
  },
  subagent: {
    32: new URL("./motion/subagent-32.webp", import.meta.url).href,
    64: new URL("./motion/subagent-64.webp", import.meta.url).href,
  },
  other: {
    32: new URL("./motion/tool-32.webp", import.meta.url).href,
    64: new URL("./motion/tool-64.webp", import.meta.url).href,
  },
};
// 仅在可见且运行时解码所需分辨率，同一资源共享解码结果。
const decoded = new Map<string, Promise<HTMLImageElement | null>>();
function ready(src: string, size: number) {
  let result = decoded.get(src);
  if (!result) {
    const image = new Image();
    // 让预加载与 CSS 蒙版使用相同的匿名跨域模式，避免重复请求。
    image.crossOrigin = "anonymous";
    image.src = src;
    result = image.decode().then(
      () =>
        image.naturalWidth === size * 10 && image.naturalHeight === size * 10
          ? image
          : null,
      () => null,
    );
    decoded.set(src, result);
  }
  return result;
}

let observer: IntersectionObserver | undefined;
let sizes: ResizeObserver | undefined;
let reduced: MediaQueryList | undefined;
const targets = new Map<
  HTMLElement,
  { visible: boolean; size: 32 | 64 | undefined }
>();
function refresh(node: HTMLElement) {
  const state = targets.get(node);
  const size = state?.size;
  const visible = () =>
    targets.get(node) === state &&
    state?.visible &&
    state.size === size &&
    !document.hidden &&
    !reduced?.matches;
  if (!size || !visible()) {
    delete node.dataset.workPlaying;
    node.style.removeProperty("--work-sheet");
    return;
  }
  const src = sheets[node.dataset.motionIcon as keyof typeof workIcons][size];
  void ready(src, size).then((image) => {
    if (!visible()) return;
    if (image) {
      node.style.setProperty("--work-sheet", `url("${src}")`);
      node.dataset.workPlaying = "";
    } else {
      delete node.dataset.workPlaying;
      node.style.removeProperty("--work-sheet");
    }
  });
}
function updateVisibility() {
  targets.forEach((_, node) => refresh(node));
}

// 所有执行中的图标共享观察器和可见性监听。
export function observeMotion(node: HTMLSpanElement | null) {
  if (
    !node ||
    typeof IntersectionObserver === "undefined" ||
    typeof matchMedia === "undefined"
  )
    return;
  if (!observer) {
    reduced = matchMedia("(prefers-reduced-motion: reduce)");
    reduced.addEventListener("change", updateVisibility);
    document.addEventListener("visibilitychange", updateVisibility);
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const target = targets.get(el);
          if (!target) continue;
          target.visible = entry.isIntersecting && entry.intersectionRatio > 0;
          refresh(el);
        }
      },
      { threshold: [0, 0.001] },
    );
    // 跨屏、页面缩放或字号变化时按物理尺寸选图，不在动画帧中读取布局。
    if (
      typeof ResizeObserver !== "undefined" &&
      typeof ResizeObserverEntry !== "undefined" &&
      "devicePixelContentBoxSize" in ResizeObserverEntry.prototype
    ) {
      sizes = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const state = targets.get(el);
          if (!state) continue;
          const box = entry.devicePixelContentBoxSize[0];
          // 16px 和 20px 可用小图集，超过 125% 默认尺寸保留原始采样精度。
          const size =
            box && Math.max(box.inlineSize, box.blockSize) <= 20 ? 32 : 64;
          if (state.size === size) continue;
          state.size = size;
          refresh(el);
        }
      });
    }
  }
  targets.set(node, { visible: false, size: sizes ? undefined : 64 });
  sizes?.observe(node, { box: "device-pixel-content-box" });
  observer.observe(node);
  return () => {
    observer?.unobserve(node);
    sizes?.unobserve(node);
    targets.delete(node);
    refresh(node);
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
      sizes?.disconnect();
      sizes = undefined;
      reduced?.removeEventListener("change", updateVisibility);
      reduced = undefined;
      document.removeEventListener("visibilitychange", updateVisibility);
    }
  };
}
