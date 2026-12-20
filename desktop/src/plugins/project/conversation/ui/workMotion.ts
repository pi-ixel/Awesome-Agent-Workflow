import { createContext } from "react";
import type { workIcons } from "./workSummary.ts";

export const liveWorkContext = createContext(false);

const sheets: Record<keyof typeof workIcons, string> = {
  thought: new URL("./motion/thought.webp", import.meta.url).href,
  execute: new URL("./motion/terminal.webp", import.meta.url).href,
  search: new URL("./motion/search.webp", import.meta.url).href,
  read: new URL("./motion/read.webp", import.meta.url).href,
  edit: new URL("./motion/edit.webp", import.meta.url).href,
  task: new URL("./motion/task.webp", import.meta.url).href,
  fetch: new URL("./motion/network.webp", import.meta.url).href,
  subagent: new URL("./motion/subagent.webp", import.meta.url).href,
  other: new URL("./motion/tool.webp", import.meta.url).href,
};
// 按需缓存最多九张本地图，跨展开复用，解码缓存由浏览器管理。
const decoded = new Map<string, Promise<HTMLImageElement | null>>();
function ready(src: string) {
  let result = decoded.get(src);
  if (!result) {
    const image = new Image();
    // 让预加载与 CSS 蒙版使用相同的匿名跨域模式，避免重复请求。
    image.crossOrigin = "anonymous";
    image.src = src;
    result = image.decode().then(
      () =>
        image.naturalWidth === 6400 && image.naturalHeight === 64
          ? image
          : null,
      () => null,
    );
    decoded.set(src, result);
  }
  return result;
}

let observer: IntersectionObserver | undefined;
let reduced: MediaQueryList | undefined;
const targets = new Map<HTMLElement, boolean>();
function refresh(node: HTMLElement) {
  const visible = () =>
    targets.get(node) && !document.hidden && !reduced?.matches;
  if (!visible()) {
    delete node.dataset.workPlaying;
    node.style.removeProperty("--work-sheet");
    return;
  }
  const src = sheets[node.dataset.motionIcon as keyof typeof sheets];
  void ready(src).then((image) => {
    if (image && visible()) {
      node.style.setProperty("--work-sheet", `url("${src}")`);
      node.dataset.workPlaying = "";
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
          if (!targets.has(el)) continue;
          targets.set(el, entry.isIntersecting && entry.intersectionRatio > 0);
          refresh(el);
        }
      },
      { threshold: [0, 0.001] },
    );
  }
  targets.set(node, false);
  observer.observe(node);
  return () => {
    observer?.unobserve(node);
    targets.delete(node);
    refresh(node);
    if (!targets.size) {
      observer?.disconnect();
      observer = undefined;
      reduced?.removeEventListener("change", updateVisibility);
      reduced = undefined;
      document.removeEventListener("visibilitychange", updateVisibility);
    }
  };
}
