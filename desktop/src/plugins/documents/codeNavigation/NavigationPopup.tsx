import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CandidatePage } from "../../host/types.ts";
import "./navigation.css";

export function NavigationPopup({
  view,
  anchor,
  label,
  page,
  heading,
  summary,
  status,
  close,
  children,
}: {
  view: HTMLElement | null;
  anchor: { x: number; y: number } | { line: number; gutter: boolean };
  label: string;
  page?: CandidatePage;
  heading?: string;
  summary?: string;
  status?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = panel.current!;
    let x, y;
    if ("line" in anchor) {
      const row = view?.querySelector(`[data-file-line="${anchor.line}"]`);
      const target =
        row?.querySelector(anchor.gutter ? ".code-relation" : "code") ??
        row ??
        view;
      const rect = target?.getBoundingClientRect();
      x = (anchor.gutter ? rect?.right : rect?.left) ?? 8;
      y = rect?.bottom ?? 8;
    } else ({ x, y } = anchor);
    box.style.left =
      Math.max(8, Math.min(x + 6, innerWidth - box.offsetWidth - 8)) + "px";
    box.style.top =
      Math.max(
        8,
        y + box.offsetHeight + 11 <= innerHeight
          ? y + 3
          : y - box.offsetHeight - 26,
      ) + "px";
    if (!box.contains(document.activeElement))
      box
        .querySelector<HTMLButtonElement>("button:enabled")
        ?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    const outside = (e: Event) => {
      if (!panel.current?.contains(e.target as Node)) close();
    };
    const scroll = (e: Event) => {
      if (
        e.target instanceof Element &&
        e.target.matches("[data-code-scroll]") &&
        view?.contains(e.target)
      )
        close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        view?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [view, close]);
  return createPortal(
    <div
      ref={panel}
      className="route-popup"
      role={status ? "status" : "dialog"}
      aria-label={label}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>(
            ".route-hit > button:first-child:enabled",
          ),
        );
        if (!buttons.length) return;
        e.preventDefault();
        e.stopPropagation();
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        buttons[
          (i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length
        ]?.focus();
      }}
    >
      {page && (
        <div className="route-title">
          <strong>{heading ?? label}</strong>
          <span className="route-count">
            {page.items.length}
            {!page.complete && (
              <svg
                role="img"
                aria-label="部分结果"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              >
                <path d="M8 2a6 6 0 1 0 6 6" />
                <path strokeDasharray="1 2.2" d="M8 2a6 6 0 0 1 6 6" />
                <path d="M5 7h6M5 10h4" />
              </svg>
            )}
          </span>
          {summary && <code>{summary}</code>}
        </div>
      )}
      {page && !page.items.length ? (
        <div role="status" className="px-2 py-3 text-center text-ink-subtle">
          {page.complete ? "未找到匹配项" : "已分析范围内没有可打开的匹配项"}
        </div>
      ) : children}
    </div>,
    document.body,
  );
}
