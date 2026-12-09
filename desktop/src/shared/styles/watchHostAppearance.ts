const appearanceListeners = new Set<() => void>();
let appearanceObserver: MutationObserver | null = null;
let appearanceFrame = 0;
let appearanceKey = "";

/**
 * 主题指纹：主题类与字号变量。根元素 style 还承载栏宽等布局变量
 * （拖动侧栏时每帧都写），只有指纹变化才需要重新取色推送。
 */
function readAppearanceKey(): string {
  const root = document.documentElement;
  return `${root.className}|${root.style.getPropertyValue("--ui-font-size")}`;
}

function notifyAppearance(): void {
  const key = readAppearanceKey();
  if (key === appearanceKey) return;
  appearanceKey = key;
  if (appearanceFrame !== 0) return;
  // 同一帧内 class 与字号变量可能先后变化，合并成一次采样
  appearanceFrame = window.requestAnimationFrame(() => {
    appearanceFrame = 0;
    for (const listener of appearanceListeners) listener();
  });
}

/**
 * 监听宿主换肤 / 字号：直接观察根元素的 class 与 style。
 * 换肤可能走 View Transition，主题类在过渡回调里异步切换，
 * 跟随 React 状态采样会读到旧颜色，所以以 DOM 实际变化为准。
 */
export function watchHostAppearance(listener: () => void): () => void {
  if (
    appearanceListeners.size === 0 &&
    typeof MutationObserver !== "undefined"
  ) {
    appearanceKey = readAppearanceKey();
    appearanceObserver = new MutationObserver(notifyAppearance);
    appearanceObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }
  appearanceListeners.add(listener);
  return () => {
    appearanceListeners.delete(listener);
    if (appearanceListeners.size > 0) return;
    appearanceObserver?.disconnect();
    appearanceObserver = null;
    window.cancelAnimationFrame(appearanceFrame);
    appearanceFrame = 0;
  };
}
