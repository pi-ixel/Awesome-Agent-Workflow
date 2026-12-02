import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { IconButton } from "../IconButton.tsx";
import { XIcon } from "../icons.tsx";

export function MarkdownOutline({
  label,
  count,
  trigger,
  onClose,
  actions,
  children,
}: {
  label: string;
  count: number;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !panel.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        onClose();
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      trigger.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", closeOnOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [onClose, trigger]);

  return (
    <nav
      ref={panel}
      aria-label={label}
      data-file-find-ignore
      data-markdown-count-ignore
      className="absolute right-3 top-2 z-20 flex max-h-[min(65dvh,100%)] w-72 max-w-[calc(100%_-_1.5rem)] flex-col overflow-hidden rounded-popover border border-line bg-surface/95 text-ink shadow-floating backdrop-blur-sm"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1">
        <span className="font-semibold text-ui-sm">大纲</span>
        <span className="markdown-mono text-ui-caption text-ink-mute">
          {count} 个标题
        </span>
        <div className="ml-auto flex items-center gap-1">
          {actions}
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            aria-label="关闭大纲"
            onClick={() => {
              onClose();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <XIcon className="ui-icon-14" />
          </IconButton>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto overscroll-contain p-1.5">
        {count === 0 ? (
          <p className="px-2 py-1 text-ui-caption text-ink-mute">暂无章节</p>
        ) : (
          children
        )}
      </div>
    </nav>
  );
}
