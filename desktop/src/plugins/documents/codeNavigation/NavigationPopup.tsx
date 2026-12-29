import type { EditorView } from "@codemirror/view";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { ComponentProps } from "react";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { useCandidatePreview, type PreviewSource } from "./candidatePreview.ts";
import { SearchContext } from "../search/SearchContext.tsx";
import { PanelRightOpenIcon, PanelRightCloseIcon, TriangleAlertIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { CandidatePage } from "../../host/types.ts";
import "./navigation.css";

export function NavigationPopup({
  view,
  editor,
  anchor,
  trigger,
  label,
  page,
  heading,
  summary,
  reason,
  status,
  turn,
  loading,
  close,
  children,
  previewSource,
}: {
  previewSource?: PreviewSource;
  view: HTMLElement | null;
  editor?: EditorView | null;
  trigger?: React.RefObject<HTMLButtonElement | null>;
  anchor: { x: number; y: number } | { line: number; gutter: boolean };
  label: string;
  page?: CandidatePage;
  heading?: string;
  summary?: string;
  reason?: string;
  status?: boolean;
  turn?: (offset: number) => void;
  loading?: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const dismiss = useCallback(() => {
    close();
    if (!view?.isConnected) return;
    if (editor && view.contains(editor.dom)) editor.focus();
    else view.focus({ preventScroll: true });
  }, [close, editor, view]);
  const [expanded, expand] = useState(false);
  const [selection, select] = useState<{ page: CandidatePage; index: number }>();
  const selected = page && selection?.page === page ? page.items[selection.index] : undefined;
  const target = useCandidatePreview(previewSource, expanded && !loading ? selected : undefined);
  const panel = useRef<HTMLDivElement>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (panel.current && page?.offset !== undefined) {
      panel.current.scrollTop = 0;
      const list = panel.current.querySelector(".candidate-body > div");
      if (list) list.scrollTop = 0;
      panel.current
        .querySelector<HTMLButtonElement>(
          ".route-hit > button:first-child:enabled",
        )
        ?.focus({ preventScroll: true });
    }
  }, [page?.offset]);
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
    if (!box.contains(document.activeElement)) {
      const first = box.querySelector<HTMLButtonElement>(".route-hit > button:first-child:enabled")
        ?? box.querySelector<HTMLButtonElement>("button:enabled");
      first?.focus({ preventScroll: true });
    }
  });
  useLayoutEffect(() => {
    const outside = (e: Event) => {
      if (!(e.target instanceof Node)) return close();
      if (trigger?.current?.contains(e.target)) return;
      if (!panel.current?.contains(e.target)) close();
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
        dismiss();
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
  }, [view, close, dismiss, trigger]);
  return createPortal(
    <HintSurface
      open
      surfaceKind="card"
      ref={panel}
      className={previewSource ? "route-popup candidate-popup" : "route-popup"}
      role={status ? "status" : "dialog"}
      aria-label={label}
      onFocus={(e) => {
        const index = e.target.parentElement?.dataset.candidate;
        if (previewSource && page && index !== undefined && e.target.hasAttribute("aria-description"))
          select({ page, index: Number(index) });
        const path = e.target.getAttribute("aria-description");
        if (path && !previewSource) setFocusedPath(path);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (
          turn &&
          page &&
          !loading &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          !e.shiftKey &&
          (e.key === "PageDown" || e.key === "PageUp")
        ) {
          const at =
            e.key === "PageDown" ? page.nextOffset : page.previousOffset;
          if (at === undefined) return;
          e.preventDefault();
          e.stopPropagation();
          turn(at);
          return;
        }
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
        <div className="route-title flex-wrap">
          <strong>{heading ?? label}</strong>
          <span className="route-count">
            {page.items.length}
            {!page.complete && (
              <span role="img" aria-label="部分结果">
                <TriangleAlertIcon className="ui-icon-14" />
              </span>
            )}
          </span>
          {summary && <code>{summary}</code>}
          {turn && (
            <CandidateControls page={page} turn={turn} loading={loading} />
          )}
          {previewSource && (
            <IconButton type="button" iconSize="compact" aria-label="预览候选位置"
              aria-pressed={expanded} disabled={!selected && !expanded}
              onClick={() => {
                expand(!expanded);
                if (selected && selection) {
                  panel.current?.querySelector<HTMLButtonElement>(
                    `[data-candidate="${selection.index}"] > button:first-child:enabled`,
                  )?.focus({ preventScroll: true });
                }
              }}>
              {expanded ? <PanelRightCloseIcon className="ui-icon-14" /> : <PanelRightOpenIcon className="ui-icon-14" />}
            </IconButton>
          )}
          <IconButton type="button" iconSize="compact" className="ml-auto shrink-0"
            aria-label={"关闭" + label} onClick={dismiss}>
            <XIcon className="ui-icon-14" />
          </IconButton>
        </div>
      )}
      {reason && (
        <div role="status" className="break-words px-2 py-1 text-ink-subtle">
          {reason}
        </div>
      )}
      {page && !page.items.length && !reason ? (
        <div role="status" className="px-2 py-3 text-center text-ink-subtle">
          {page.complete ? "未找到匹配项" : "已分析范围内没有可打开的匹配项"}
        </div>
      ) : (
        previewSource ? <div className={expanded ? "candidate-body expanded" : "candidate-body"}>
          <div className="min-w-0 flex-1 overflow-auto">{children}</div>
          {expanded && <div className="flex min-w-0 flex-1 flex-col border-l border-line">
            {target ? <SearchContext target={target} firstLine={target.firstLine} /> :
              <span className="m-auto text-ink-subtle">{target === null ? "无法安全预览该位置" : loading || selected ? "读取中…" : "请选择位置"}</span>}
          </div>}
        </div> : children
      )}
      {!previewSource && focusedPath && page?.items.some((item) => item.path === focusedPath) && (
        <div className="break-all border-t border-line px-2 py-1 text-ui-caption text-ink-subtle" aria-hidden="true">
          {focusedPath}
        </div>
      )}
    </HintSurface>,
    document.body,
  );
}

/** Keep the location, declaration and optional confidence label on the same row. */
export function LocationButton({
  children,
  ...props
}: Pick<
  ComponentProps<typeof ActionButton>,
  "children" | "disabled" | "onClick" | "onDoubleClick" | "onKeyDown"
> & ({ "data-hint": string } | { "aria-description": string })) {
  return (
    <ActionButton
      {...props}
      tone="ghost"
      contentLayout="custom"
      className="flex min-w-0 items-center gap-2 text-left"
    >
      {children}
    </ActionButton>
  );
}

export function CandidateControls({
  page,
  turn,
  loading,
}: {
  page: CandidatePage;
  turn: (offset: number) => void;
  loading?: boolean;
}) {
  const { previousOffset, nextOffset, offset = 0 } = page;
  if (previousOffset === undefined && nextOffset === undefined) return null;
  return (
    <div className="ml-auto flex items-center gap-1" aria-busy={loading}>
      <span aria-live="polite">
        {loading ? "读取中…" : offset + 1 + "–" + (offset + page.items.length)}
      </span>
      <ActionButton
        size="compact"
        tone="ghost"
        disabled={loading || previousOffset === undefined}
        onClick={() => previousOffset !== undefined && turn(previousOffset)}
      >
        上一页
      </ActionButton>
      <ActionButton
        size="compact"
        tone="ghost"
        disabled={loading || nextOffset === undefined}
        onClick={() => nextOffset !== undefined && turn(nextOffset)}
      >
        下一页
      </ActionButton>
    </div>
  );
}
