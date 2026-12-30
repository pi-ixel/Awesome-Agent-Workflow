import { useEffect, useState, type RefObject } from "react";
import {
  readDiffSelection,
  type DiffQuote,
} from "../../../shared/annotations/diffSelection.ts";
import {
  measureSelectionRelease,
  type SelectionRelease,
} from "../../../shared/annotations/selectionGeometry.ts";
import { AnnotationPopover } from "../../../shared/ui/AnnotationPopover.tsx";

interface IssueSelection {
  quote: DiffQuote;
  anchor: { range: Range; release?: SelectionRelease };
}

export function DiffIssueAction({
  root,
  onAddIssue,
}: {
  root: RefObject<HTMLElement | null>;
  onAddIssue: (quote: DiffQuote) => void;
}) {
  const [pending, setPending] = useState<IssueSelection>();
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const capture = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? !event.shiftKey : event.button !== 0)
        return;
      const selection = window.getSelection();
      const quote = readDiffSelection(element, selection);
      if (!selection || !quote?.quote.trim()) {
        setPending(undefined);
        return;
      }
      const range = selection.getRangeAt(0);
      // 从行尾开始或到行首结束时，边界行只贡献换行符。保留中间的空行和缩进。
      const startsAtEnd = quote.quote.startsWith("\n");
      const endsAtStart = quote.quote.endsWith("\n");
      setPending({
        quote: {
          ...quote,
          first: startsAtEnd ? quote.first + 1 : quote.first,
          last: endsAtStart ? quote.last - 1 : quote.last,
          offset: startsAtEnd ? 0 : quote.offset,
          quote: quote.quote.slice(
            startsAtEnd ? 1 : 0,
            endsAtStart ? -1 : undefined,
          ),
        },
        anchor: {
          range,
          release:
            event instanceof PointerEvent && event.pointerType
              ? measureSelectionRelease(range, {
                  x: event.clientX,
                  y: event.clientY,
                })
              : undefined,
        },
      });
    };
    element.addEventListener("pointerup", capture);
    element.addEventListener("keyup", capture);
    return () => {
      element.removeEventListener("pointerup", capture);
      element.removeEventListener("keyup", capture);
    };
  }, [root]);

  useEffect(() => {
    if (!pending) return;
    const changed = () => {
      const selection = window.getSelection();
      if (
        !selection?.rangeCount ||
        selection.isCollapsed ||
        selection.getRangeAt(0) !== pending.anchor.range
      )
        setPending(undefined);
    };
    const outside = (event: PointerEvent) => {
      if (!(
        event.target instanceof Element &&
        event.target.closest("[data-annotation-overlay]")
      ))
        setPending(undefined);
    };
    // 长补丁由外层滚动，仅在选区所在的容器滚动时关闭浮层。
    const scrolled = (event: Event) => {
      if (
        event.target instanceof Node &&
        event.target.contains(pending.anchor.range.startContainer)
      )
        setPending(undefined);
    };
    document.addEventListener("selectionchange", changed);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      document.removeEventListener("selectionchange", changed);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", scrolled, true);
    };
  }, [pending]);

  if (!pending) return null;
  return (
    <AnnotationPopover
      root={root}
      anchor={pending.anchor}
      action={{ label: "提 Issue" }}
      quote={pending.quote.quote}
      onClose={() => setPending(undefined)}
      onOpen={() => {
        setPending(undefined);
        window.getSelection()?.removeAllRanges();
        onAddIssue(pending.quote);
      }}
    />
  );
}
