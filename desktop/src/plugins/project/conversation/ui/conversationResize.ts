/** 拖动开始时批量测一次。只隔离离屏回复，提问刻度和正在阅读的正文始终参加排版。 */
export function containOffscreenReplies(
  scroll: HTMLElement,
  longHistory: boolean,
) {
  const viewport = scroll.getBoundingClientRect();
  const replies = Array.from(
    scroll.querySelectorAll<HTMLElement>('[data-item-kind="assistant"]'),
  );
  const hidden = replies.flatMap((reply) => {
    const box = reply.getBoundingClientRect();
    // 历史达到一整页时，逐帧重排大量离屏短回复也会产生大量临时行盒。
    // 短会话只跳过整屏长回复。保留实际的分数像素高度，避免占位累积取整误差。
    return (longHistory || box.height >= viewport.height) &&
      box.height > 0 &&
      (box.bottom < viewport.top || box.top > viewport.bottom)
      ? [{ reply, height: box.height }]
      : [];
  });
  for (const { reply, height } of hidden) {
    reply.style.containIntrinsicBlockSize = `auto ${height}px`;
    reply.style.contentVisibility = "auto";
  }
  // 松手或取消时先恢复真实排版，再由同一次布局中的阅读点补偿处理高度变化。
  return () => {
    for (const { reply } of hidden) {
      reply.style.removeProperty("content-visibility");
      reply.style.removeProperty("contain-intrinsic-block-size");
    }
  };
}

export function readVisibleMessageAnchor(scroll: HTMLElement) {
  const top = scroll.getBoundingClientRect().top;
  for (const item of scroll.querySelectorAll<HTMLElement>("[data-item-id]")) {
    const rect = item.getBoundingClientRect();
    // scrollTop 会取整。上一条仅露出不足 1px 的边缘时，按它定位会把换行量传给当前正文。
    if (rect.bottom - top < 1 || rect.height <= 0) continue;
    const offset = top - rect.top;
    // 一条长回复可能跨越数屏。只在拖动开始时命中一次文字，后续按同一个字的位置补偿换行。
    if (offset > 24 && rect.bottom > top + 12) {
      const doc = scroll.ownerDocument;
      const caret = doc.caretPositionFromPoint?.(rect.left + 12, top + 12);
      if (
        caret?.offsetNode instanceof Text &&
        item.contains(caret.offsetNode)
      ) {
        const line = doc.createRange();
        line.setStart(caret.offsetNode, caret.offset);
        line.collapse(true);
        const box = line.getBoundingClientRect();
        if (box.height > 0 && Math.abs(box.top - top) < 28)
          return { item, offset, line, lineTop: box.top - top };
      }
    }
    return { item, offset };
  }
  return null;
}

export function readingAdjustment(
  scroll: HTMLElement,
  anchor: NonNullable<ReturnType<typeof readVisibleMessageAnchor>>,
) {
  const top = scroll.getBoundingClientRect().top;
  if (
    anchor.line &&
    anchor.line.startContainer instanceof Text &&
    anchor.item.contains(anchor.line.startContainer)
  ) {
    const box = anchor.line.getBoundingClientRect();
    if (box.height) return box.top - top - anchor.lineTop;
  }
  const rect = anchor.item.getBoundingClientRect();
  return rect.top - top + Math.min(anchor.offset, Math.max(0, rect.height - 1));
}
