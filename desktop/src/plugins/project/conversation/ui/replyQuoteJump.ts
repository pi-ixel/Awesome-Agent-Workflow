import type { ReplyQuote } from "../../composer/replyQuotes.ts";
import {
  highlightReplyQuote,
  locateReplyQuote,
  replyTextSelector,
} from "./replyText.ts";

/** 滚到位后标记停留的时间，与文档批注的回跳一致。 */
const MARK_MS = 3000;
const SETTLED_PX = 8;

/**
 * 滚到已挂载的原文并短暂标出，返回清除函数。
 * 回复还在但原文对不上时（如链接后来换了显示名），停在那条回复上，不标记。
 */
export function revealReplyQuote({
  scroll,
  itemId,
  quote,
  isCurrent,
  onScroll,
}: {
  readonly scroll: HTMLElement;
  readonly itemId: string;
  readonly quote: ReplyQuote;
  /** 用户已经滚走或去了别处时返回 false，不再校正。 */
  readonly isCurrent: () => boolean;
  /** 每次由程序滚动时通知，会话据此区分用户滚动。 */
  readonly onScroll: () => void;
}): (() => void) | undefined {
  const item = scroll.querySelector<HTMLElement>(
    `[data-item-id="${CSS.escape(itemId)}"]`,
  );
  if (!item) return undefined;
  const body = item.querySelector<HTMLElement>(replyTextSelector);
  const range = body && locateReplyQuote(body, quote);
  const targetTop = () => {
    const box = (range ?? item).getBoundingClientRect();
    // 留出一些上文；引用很长时让开头可见。
    const lead = Math.max(20, (scroll.clientHeight - box.height) / 3);
    const top =
      scroll.scrollTop + box.top - scroll.getBoundingClientRect().top - lead;
    return Math.max(
      0,
      Math.min(top, scroll.scrollHeight - scroll.clientHeight),
    );
  };
  const move = (behavior: ScrollBehavior) => {
    const top = targetTop();
    if (typeof scroll.scrollTo === "function")
      scroll.scrollTo({ top, behavior });
    else scroll.scrollTop = top;
    onScroll();
  };
  const isOff = () => Math.abs(targetTop() - scroll.scrollTop) > SETTLED_PX;
  const unmark = range ? highlightReplyQuote(range) : undefined;
  let hasArrived = !isOff() || !("onscrollend" in window);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    observer?.disconnect();
    scroll.removeEventListener("scrollend", arrive);
    unmark?.();
  };
  // 途中的代码块滚到才排版，停下前后高度都可能变，标记期间一直对准原文。
  const align = () => {
    if (hasArrived && isCurrent() && isOff()) move("auto");
  };
  const arrive = () => {
    hasArrived = true;
    align();
    clearTimeout(timer);
    timer = setTimeout(stop, MARK_MS);
  };
  const observer =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(align);
  for (const content of scroll.children) observer?.observe(content);
  scroll.addEventListener("scrollend", arrive);
  if (hasArrived) arrive();
  const isReduced = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  move(isReduced ? "auto" : "smooth");
  return stop;
}
