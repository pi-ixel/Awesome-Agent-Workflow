import { useLayoutEffect, type RefObject } from "react";
import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import {
  asNumber,
  asRecord,
  asString,
  nonnegativeInteger,
} from "../../../shared/valueGuards.ts";

// 只保留段落指纹，不把文件正文写入工作台存储。
function fingerprint(block: Element) {
  const text = block.textContent ?? "";
  let hash = 0;
  for (let i = 0; i < text.length; i++)
    hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return [block.tagName, text.length, hash].join("/");
}

function capture(node: HTMLElement, blocks: HTMLCollection) {
  const edge = node.getBoundingClientRect().top;
  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid]!.getBoundingClientRect().bottom <= edge) lo = mid + 1;
    else hi = mid;
  }
  const block = blocks[lo];
  return {
    top: node.scrollTop,
    progress:
      node.scrollTop / Math.max(1, node.scrollHeight - node.clientHeight),
    index: lo,
    key: block && fingerprint(block),
    offset: block ? block.getBoundingClientRect().top - edge : 0,
  };
}

function parse(value: string | undefined) {
  if (!value) return;
  try {
    const point = asRecord(JSON.parse(value));
    if (!point || !nonnegativeInteger(point.index)) return;
    const top = asNumber(point.top);
    const progress = asNumber(point.progress);
    const offset = asNumber(point.offset);
    if (top !== null && progress !== null && offset !== null)
      return {
        top,
        progress,
        index: point.index,
        key: asString(point.key),
        offset,
      };
  } catch {
    // 旧记录不可用时从头阅读。
  }
}

export function useMarkdownReading(
  ref: RefObject<HTMLElement | null>,
  path?: string,
) {
  const location = usePanelLocation();
  useLayoutEffect(() => {
    const node = ref.current;
    const body = node?.querySelector("[data-markdown-theme] > div");
    if (!path || !location || !node || !body) return;
    const slot = "markdown/" + path;
    const point = parse(location.read(slot));
    const blocks = body.children;
    let observer: ResizeObserver | undefined;
    const release = () => observer?.disconnect();
    if (point && point.top > 0) {
      let block = blocks.item(point.index);
      if (!point.key) block = null;
      else if (!block || fingerprint(block) !== point.key)
        block =
          Array.from(blocks).find((b) => fingerprint(b) === point.key) ?? null;
      let restoredTop = node.scrollTop;
      const restore = () => {
        // 批注、查找和目录跳转也可能直接滚动正文，不能被随后的排版覆盖。
        if (node.scrollTop !== restoredTop) return release();
        const range = node.scrollHeight - node.clientHeight;
        if (block && block.parentElement === body)
          node.scrollTop +=
            block.getBoundingClientRect().top -
            node.getBoundingClientRect().top -
            point.offset;
        else node.scrollTop = range > 0 ? point.progress * range : point.top;
        restoredTop = node.scrollTop;
      };
      restore();
      // 图片、字体及侧栏动画仍会改变上方内容的高度。用户操作后立即让出定位权。
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(restore);
        observer.observe(body);
        observer.observe(node);
      }
      for (const type of ["wheel", "pointerdown", "keydown"])
        window.addEventListener(type, release, true);
    }
    let timer: number | undefined;
    const save = () =>
      location.save(slot, JSON.stringify(capture(node, blocks)));
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 150);
    };
    node.addEventListener("scroll", schedule);
    window.addEventListener("pagehide", save);
    return () => {
      release();
      for (const type of ["wheel", "pointerdown", "keydown"])
        window.removeEventListener(type, release, true);
      node.removeEventListener("scroll", schedule);
      window.removeEventListener("pagehide", save);
      window.clearTimeout(timer);
      save();
    };
  }, [ref, location, path]);
}
