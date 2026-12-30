import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import {
  AnnotationPopover,
  type AnnotationAnchor,
} from "../../../../shared/ui/AnnotationPopover.tsx";
import { QuoteIcon } from "../../../../shared/ui/icons.tsx";
import { REPLY_QUOTE_LIMIT } from "../../composer/replyQuotes.ts";

/**
 * 引用的入口按钮和意见框。意见可以不写；点到别处等于写完了，直接收下，
 * 只有 Esc 和「取消」才放弃。
 */
export function ReplyQuotePopover({
  root,
  anchor,
  quote,
  initialComment = "",
  saveLabel,
  onOpen,
  onSave,
  onClose,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly anchor: AnnotationAnchor;
  readonly quote: string;
  readonly initialComment?: string;
  readonly saveLabel?: string;
  /** 给出时先只显示按钮。 */
  readonly onOpen?: () => void;
  /** 返回没存下的原因。isLeaving：用户已经点到别处，不要再抢焦点。 */
  readonly onSave: (comment: string, isLeaving: boolean) => string | null;
  readonly onClose: () => void;
}) {
  const [comment, setComment] = useState(initialComment);
  const [error, setError] = useState<string | null>(null);
  const isTooLong = quote.length > REPLY_QUOTE_LIMIT;
  const save = (isLeaving: boolean) =>
    setError(onSave(comment.trim(), isLeaving));
  const leave = useEffectEvent((event: PointerEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-annotation-overlay]")
    )
      return;
    if (onOpen) onClose();
    else save(true);
  });
  useEffect(() => {
    document.addEventListener("pointerdown", leave, true);
    return () => document.removeEventListener("pointerdown", leave, true);
  }, []);
  return (
    <AnnotationPopover
      root={root}
      anchor={anchor}
      label="回复引用"
      action={{
        label: isTooLong
          ? `选区过长，最多引用 ${REPLY_QUOTE_LIMIT} 字`
          : "引用到输入框",
        icon: <QuoteIcon className="ui-icon-16" />,
        isDisabled: isTooLong,
      }}
      quote={quote}
      comment={comment}
      error={error}
      saveLabel={saveLabel}
      canSaveWithEnter
      onOpen={onOpen}
      onComment={setComment}
      onSave={() => save(false)}
      onClose={onClose}
    />
  );
}
