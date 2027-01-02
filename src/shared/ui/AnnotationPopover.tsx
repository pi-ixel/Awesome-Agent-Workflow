import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { COMMENT_LIMIT } from "../annotations/types.ts";
import {
  selectionReleaseAnchor,
  visibleSelectionAnchor,
  type SelectionRelease,
} from "../annotations/selectionGeometry.ts";
import { ActionButton, DangerButton } from "./controls.tsx";
import { HintSurface } from "./controls/HintSurface.tsx";
import { IconButton } from "./IconButton.tsx";
import { settingsTextareaClass } from "./inputStyles.ts";

export type AnnotationAnchor =
  | {
      readonly range: Range;
      /** 给出时贴着松手的位置，否则对齐选区可见的首行。 */
      readonly release?: SelectionRelease;
    }
  | {
      readonly x: number;
      readonly bottom: number;
      /** 给出时优先放在上方。 */
      readonly top?: number;
    };

export function AnnotationPopover({
  root,
  anchor,
  label = "文档批注",
  action,
  file,
  location,
  quote,
  comment,
  error,
  isSaving,
  saveLabel = "添加到会话",
  canSaveWithEnter = false,
  onOpen,
  onComment,
  onSave,
  onRemove,
  onClose,
}: {
  readonly root: RefObject<HTMLElement | null>;
  readonly anchor: AnnotationAnchor;
  readonly label?: string;
  /** 选区旁的入口按钮；不给时是「批注」。 */
  readonly action?: {
    readonly label: string;
    readonly icon?: ReactNode;
    readonly isDisabled?: boolean;
  };
  readonly file?: string;
  readonly location?: string;
  readonly quote: string;
  readonly error?: string | null;
  readonly isSaving?: boolean;
  readonly saveLabel?: string;
  /** Enter 直接保存、Shift+Enter 换行；Ctrl+Enter 始终可以保存。 */
  readonly canSaveWithEnter?: boolean;
  readonly onRemove?: () => void;
  readonly onClose: () => void;
} & (
  | {
      readonly onOpen?: () => void;
      readonly comment: string;
      readonly onComment: (comment: string) => void;
      readonly onSave: () => void;
    }
  | {
      // 编辑区由调用方提供，选区浮层只负责打开它。
      readonly onOpen: () => void;
      readonly comment?: never;
      readonly onComment?: never;
      readonly onSave?: never;
    }
)) {
  const isOpen = !onOpen;
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [onClose]);
  // 放大审阅中的编辑器要留在父弹窗的焦点范围内。
  const container = root.current?.closest(".modal-panel") ?? document.body;
  useLayoutEffect(() => {
    const element = surface.current;
    if (!element) return;
    let frame = 0;
    const position = () => {
      const resolved = !("range" in anchor)
        ? anchor
        : anchor.release
          ? selectionReleaseAnchor(anchor.range, anchor.release, root.current)
          : visibleSelectionAnchor(anchor.range);
      if (!resolved) {
        if (!isOpen) element.style.visibility = "hidden";
        return;
      }
      element.style.visibility = "";
      const { x, top: anchorTop, bottom: anchorBottom } = resolved;
      const bounds =
        container === document.body ? null : container.getBoundingClientRect();
      const left = Math.max(0, bounds?.left ?? 0) + 8;
      const top = Math.max(0, bounds?.top ?? 0) + 8;
      const right =
        Math.min(window.innerWidth, bounds?.right ?? window.innerWidth) - 8;
      const bottom =
        Math.min(window.innerHeight, bounds?.bottom ?? window.innerHeight) - 8;
      // Keep a range annotation centered when the narrower line gutter
      // leaves slightly less than half the editor width at the viewport edge.
      if (isOpen && anchorTop !== undefined) {
        const centeredWidth = 2 * Math.min(x - left, right - x);
        element.style.width = Math.min(right - left, Math.max(280, Math.min(304, centeredWidth))) + "px";
      }
      const below = anchorBottom + 6;
      const above = (anchorTop ?? anchorBottom) - 6 - element.offsetHeight;
      const release = "range" in anchor ? anchor.release : undefined;
      const isCentered = anchorTop !== undefined;
      const prefersAbove = release ? release.isAbove : isCentered;
      const placeAbove = prefersAbove
        ? above >= top
        : below + element.offsetHeight > bottom;
      const alignedLeft = isCentered ? x - element.offsetWidth / 2 : x;
      element.style.left = `${Math.max(left, Math.min(alignedLeft, right - element.offsetWidth))}px`;
      element.style.top = `${Math.max(top, Math.min(placeAbove ? above : below, bottom - element.offsetHeight))}px`;
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(position);
    };
    position();
    window.addEventListener("resize", schedule);
    if ("range" in anchor) document.addEventListener("scroll", schedule, true);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : undefined;
    observer?.observe(element);
    if (root.current) observer?.observe(root.current);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [anchor, container, isOpen, root]);
  return createPortal(
    <HintSurface
      ref={surface}
      open
      role={isOpen ? "dialog" : "group"}
      aria-label={isOpen ? label : "选区操作"}
      data-file-find-ignore
      data-annotation-overlay
      className={`fixed z-[100] max-w-[calc(100vw-16px)] ${isOpen ? "p-2.5 text-ui-base" : "annotation-rainbow-border p-0.5 text-ui-caption"}`}
      style={{ width: isOpen ? 304 : undefined }}
    >
      {isOpen ? (
        <>
          {file && (
            <p className="mb-2 truncate text-ui-caption text-ink-mute">
              {file}
              <span className="ml-2">{location}</span>
            </p>
          )}
          <blockquote className="mb-2 max-h-16 overflow-auto whitespace-pre-wrap border-l-2 border-info-line pl-2 text-ui-caption text-ink-mute">
            {quote}
          </blockquote>
          <textarea
            autoFocus
            aria-label="批注意见"
            placeholder="写下意见，或留空仅引用原文"
            maxLength={COMMENT_LIMIT}
            value={comment}
            onChange={(event) => onComment?.(event.target.value)}
            onKeyDown={(event) => {
              if (
                (event.ctrlKey ||
                  event.metaKey ||
                  (canSaveWithEnter && !event.shiftKey)) &&
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                !isSaving
              ) {
                event.preventDefault();
                onSave?.();
              }
            }}
            className={`${settingsTextareaClass} min-h-20`}
          />
          {error && (
            <p role="alert" className="mt-2 text-ui-caption text-danger-ink">
              {error}
            </p>
          )}
          <div className="mt-2 flex justify-end gap-2">
            {onRemove && (
              <DangerButton
                type="button"
                className="mr-auto px-2 py-1"
                disabled={isSaving}
                onClick={onRemove}
              >
                删除
              </DangerButton>
            )}
            <ActionButton
              tone="ghost"
              size="compact"
              type="button"
              onClick={onClose}
            >
              取消
            </ActionButton>
            <ActionButton
              tone="primary"
              size="compact"
              type="button"
              disabled={isSaving}
              onClick={onSave}
            >
              {saveLabel}
            </ActionButton>
          </div>
        </>
      ) : action?.icon ? (
        <IconButton
          aria-label={action.label}
          data-hint={action.label}
          disabled={action.isDisabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onOpen}
        >
          {action.icon}
        </IconButton>
      ) : (
        <ActionButton
          tone="ghost"
          size="compact"
          type="button"
          disabled={action?.isDisabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onOpen}
        >
          {action?.label ?? "批注"}
        </ActionButton>
      )}
    </HintSurface>,
    container,
  );
}
