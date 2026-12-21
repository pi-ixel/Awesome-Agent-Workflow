import { useRef, useState, type PointerEvent, type KeyboardEvent } from "react";
import {
  moveReviewGroup,
  normalizeGroupOrder,
  reviewGroupNames,
  reviewGroupOrder,
  type ReviewGroup,
} from "../review/reviewGroups.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";

export function useReviewGroupOrder(
  accountId?: string,
  preferences?: GithubReviewWorkspace["groupPreferences"],
) {
  const [order, setOrder] = useState<readonly ReviewGroup[]>(() =>
    accountId && preferences
      ? normalizeGroupOrder(preferences.read(accountId))
      : reviewGroupOrder,
  );
  const [notice, setNotice] = useState("");
  const [hasSaveError, setSaveError] = useState(false);
  const [drag, setDrag] = useState<{ group: ReviewGroup; to: number }>();
  const start = useRef<{ id: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const list = useRef<HTMLDivElement>(null);

  function move(group: ReviewGroup, to: number) {
    const next = moveReviewGroup(order, group, to);
    if (next === order) return;
    setOrder(next);
    setNotice(reviewGroupNames[group] + "已移至第 " + (to + 1) + " 组");
    if (!accountId || !preferences) return;
    try {
      preferences.save(accountId, next);
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }

  // 使用指针捕获，避免桌面壳的文件拖放处理拦截分组排序。
  function target(y: number) {
    const headers = list.current?.querySelectorAll("[data-review-header]");
    if (!headers) return -1;
    let to = 0;
    for (const [index, header] of Array.from(headers).entries()) {
      const bounds = header.getBoundingClientRect();
      if (y >= bounds.top - bounds.height / 4) to = index;
    }
    return to;
  }

  function headerProps(group: ReviewGroup, toggle: () => void) {
    return {
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== 0 || !event.isPrimary) return;
        suppressClick.current = false;
        start.current = { id: event.pointerId, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        if (start.current?.id !== event.pointerId) return;
        if (
          !suppressClick.current &&
          Math.abs(event.clientY - start.current.y) < 5
        )
          return;
        suppressClick.current = true;
        const box = list.current?.getBoundingClientRect();
        if (box && event.clientY > box.bottom - 20)
          list.current?.scrollBy(0, 16);
        else if (box && event.clientY < box.top + 20)
          list.current?.scrollBy(0, -16);
        setDrag({ group, to: target(event.clientY) });
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        if (start.current?.id !== event.pointerId) return;
        if (suppressClick.current) move(group, target(event.clientY));
        start.current = null;
        setDrag(undefined);
      },
      onLostPointerCapture() {
        start.current = null;
        setDrag(undefined);
      },
      onClick(event: { detail: number }) {
        if (!suppressClick.current || event.detail === 0) toggle();
        suppressClick.current = false;
      },
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        if (event.key === "Escape") {
          start.current = null;
          setDrag(undefined);
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        move(group, order.indexOf(group) + (event.key === "ArrowUp" ? -1 : 1));
        const header = event.currentTarget;
        requestAnimationFrame(() => {
          header.focus();
          header.scrollIntoView({ block: "nearest" });
        });
      },
    };
  }
  return { list, order, drag, notice, hasSaveError, headerProps };
}
