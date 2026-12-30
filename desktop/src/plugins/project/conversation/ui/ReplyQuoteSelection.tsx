import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import {
  measureSelectionRelease,
  type SelectionRelease,
} from "../../../../shared/annotations/selectionGeometry.ts";
import type { ReplyQuote } from "../../composer/replyQuotes.ts";
import { useAnnotationDraftService } from "../../ui/bindings/annotationDraftView.ts";
import type { SessionItem } from "../types.ts";
import { ReplyQuotePopover } from "./ReplyQuotePopover.tsx";
import {
  highlightReplyQuote,
  readReplySelection,
  replyQuoteHighlightStyle,
} from "./replyText.ts";

/** 鼠标移动超过这个距离才算拖选；双击选词没有「松手位置」可跟。 */
const DRAG_DISTANCE = 4;

interface Picked {
  readonly quote: ReplyQuote;
  readonly range: Range;
  readonly release?: SelectionRelease;
  readonly isOpen: boolean;
}

/** 选中一段 Agent 回复后，就近浮出引用按钮，写完意见放进输入框草稿。 */
export function ReplyQuoteSelection({
  viewport,
  items,
  scope,
  onQuoted,
}: {
  readonly viewport: RefObject<HTMLElement | null>;
  readonly items: readonly SessionItem[];
  /** 当前会话的草稿。 */
  readonly scope: string;
  readonly onQuoted: () => void;
}) {
  const drafts = useAnnotationDraftService();
  const [picked, setPicked] = useState<Picked | null>(null);

  const pick = useEffectEvent((pointer?: { x: number; y: number }) => {
    const root = viewport.current;
    if (!root || picked?.isOpen) return;
    const found = readReplySelection(root, window.getSelection());
    // 子代理的消息不在会话条目里，发出去 Agent 也认不得，不提供引用。
    const reply =
      found &&
      items.find(
        (item) => item.kind === "assistant" && item.id === found.itemId,
      );
    if (!found || reply?.kind !== "assistant") {
      setPicked(null);
      return;
    }
    const { range, quote, prefix, suffix } = found;
    setPicked({
      range,
      release: pointer && measureSelectionRelease(range, pointer),
      isOpen: false,
      quote: {
        id: crypto.randomUUID(),
        replyId: reply.messageId ?? reply.id,
        quote,
        prefix,
        suffix,
        comment: "",
      },
    });
  });
  const dismiss = useEffectEvent(() => {
    if (!picked?.isOpen && window.getSelection()?.isCollapsed !== false)
      setPicked(null);
  });

  useEffect(() => {
    let pressed: { x: number; y: number } | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const down = (event: PointerEvent) => {
      const isInside =
        event.button === 0 &&
        event.target instanceof Node &&
        viewport.current?.contains(event.target);
      pressed = isInside ? { x: event.clientX, y: event.clientY } : null;
    };
    const up = (event: PointerEvent) => {
      if (!pressed) return;
      const { x, y } = pressed;
      pressed = null;
      const pointer = { x: event.clientX, y: event.clientY };
      const isDrag = Math.hypot(pointer.x - x, pointer.y - y) > DRAG_DISTANCE;
      // 点在已选文字上时，浏览器要到松手之后才取消选区。
      clearTimeout(timer);
      timer = setTimeout(() => pick(isDrag ? pointer : undefined));
    };
    const key = (event: KeyboardEvent) => {
      const isSelecting =
        event.shiftKey ||
        event.key === "Shift" ||
        (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey));
      const isTyping =
        event.target instanceof Element &&
        event.target.closest("input,textarea,[contenteditable]");
      if (isSelecting && !isTyping) pick();
    };
    const changed = () => dismiss();
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("keyup", key);
    document.addEventListener("selectionchange", changed);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("keyup", key);
      document.removeEventListener("selectionchange", changed);
    };
  }, [viewport]);

  // 焦点进入意见框后原生选区会消失，换成标记保持可见。
  const marked = picked?.isOpen ? picked.range : null;
  useEffect(() => (marked ? highlightReplyQuote(marked) : undefined), [marked]);

  return (
    <>
      <style>{replyQuoteHighlightStyle}</style>
      {picked && drafts && (
        <ReplyQuotePopover
          key={picked.quote.id}
          root={viewport}
          anchor={{ range: picked.range, release: picked.release }}
          quote={picked.quote.quote}
          onOpen={
            picked.isOpen
              ? undefined
              : () => setPicked({ ...picked, isOpen: true })
          }
          onClose={() => setPicked(null)}
          onSave={(comment, isLeaving) => {
            drafts.ensure(scope);
            const saved = drafts.putQuotes(scope, [
              ...(drafts.getState().drafts[scope]?.quotes ?? []),
              { ...picked.quote, comment },
            ]);
            if (!saved) return drafts.getState().error ?? "引用未保存";
            setPicked(null);
            window.getSelection()?.removeAllRanges();
            if (!isLeaving) onQuoted();
            return null;
          }}
        />
      )}
    </>
  );
}
