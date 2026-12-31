/** 点开一块浮层：不被所在的滚动区裁掉，点外面或按 Esc 收起。 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPopover } from "../../../shared/ui/controls/useAnchoredPopover.ts";

export function Popover({
  label,
  align = "end",
  heightLimit = 360,
  className = "p-1",
  trigger,
  children,
}: {
  readonly label: string;
  readonly align?: "start" | "end";
  readonly heightLimit?: number;
  readonly className?: string;
  readonly trigger: (toggle: () => void, isOpen: boolean) => ReactNode;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useAnchoredPopover(isOpen, anchor, panel, { align, heightLimit });
  useEffect(() => {
    if (!isOpen) return;
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof PointerEvent) {
        const target = event.target as Node;
        if (
          !anchor.current?.contains(target) &&
          !panel.current?.contains(target)
        )
          setOpen(false);
      } else if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss, true);
    };
  }, [isOpen]);
  return (
    <span ref={anchor} className="flex shrink-0">
      {trigger(() => setOpen(!isOpen), isOpen)}
      {isOpen &&
        createPortal(
          <div
            ref={panel}
            role="group"
            aria-label={label}
            popover="manual"
            className={`selection-popup overflow-y-auto rounded-popover border border-line bg-menu text-ink shadow-floating ${className}`}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </span>
  );
}
