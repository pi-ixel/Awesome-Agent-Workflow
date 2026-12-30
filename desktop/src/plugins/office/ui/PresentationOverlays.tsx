import { useEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import { HintSurface } from "../../../shared/ui/controls/HintSurface.tsx";
import {
  positionTextHint,
  textHintClassName,
} from "../../../shared/ui/controls/textHint.ts";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";

function readEntries(
  value: unknown,
  select: (command: string, clipboardText?: string) => void,
  nested = false,
): ContextMenuEntry[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 32).flatMap((item: unknown): ContextMenuEntry[] => {
    if (item === null || typeof item !== "object") return [];
    if ("type" in item && item.type === "separator")
      return [{ type: "separator" }];
    if (
      !("id" in item) ||
      typeof item.id !== "string" ||
      !("label" in item) ||
      typeof item.label !== "string"
    )
      return [];
    const id = item.id;
    const entry = {
      id,
      label: item.label.slice(0, 100),
      disabled: "disabled" in item && item.disabled === true,
      danger: "danger" in item && item.danger === true,
      shortcut:
        "shortcut" in item && typeof item.shortcut === "string"
          ? item.shortcut.slice(0, 24)
          : undefined,
    };
    if ("children" in item && !nested) {
      const children = readEntries(item.children, select, true);
      return children.length ? [{ ...entry, children }] : [];
    }
    const clipboardText =
      "clipboardText" in item && typeof item.clipboardText === "string"
        ? item.clipboardText
        : undefined;
    return [{ ...entry, onSelect: () => select(id, clipboardText) }];
  });
}

/** 在窗口内用共享控件呈现跨源编辑器发来的操作与提示。 */
export function PresentationOverlays({
  frameRef,
  origin,
}: {
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  readonly origin: string;
}) {
  const { menu, open, dismiss } = useMenuController();
  const [hint, setHint] = useState<{
    text: string;
    x: number;
    y: number;
    bottom: number;
  } | null>(null);
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const frame = frameRef.current;
      const data = event.data;
      if (
        !frame?.contentWindow ||
        event.source !== frame.contentWindow ||
        event.origin !== origin ||
        data === null ||
        typeof data !== "object" ||
        !("kind" in data)
      )
        return;
      if (data.kind === "aaw:presentation:overlay-close") {
        setHint(null);
        if ("menu" in data && data.menu === true) dismiss();
        return;
      }
      if (
        data.kind !== "aaw:presentation:hint" &&
        data.kind !== "aaw:presentation:context-menu"
      )
        return;
      if (
        !("x" in data) ||
        typeof data.x !== "number" ||
        !Number.isFinite(data.x) ||
        !("y" in data) ||
        typeof data.y !== "number" ||
        !Number.isFinite(data.y)
      )
        return;
      const bounds = frame.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = bounds.left + Math.min(bounds.width, Math.max(0, data.x));
      const y = bounds.top + Math.min(bounds.height, Math.max(0, data.y));
      if (data.kind === "aaw:presentation:hint") {
        if (
          "text" in data &&
          typeof data.text === "string" &&
          "bottom" in data &&
          typeof data.bottom === "number" &&
          Number.isFinite(data.bottom)
        ) {
          setHint({
            x,
            y,
            bottom:
              bounds.top + Math.min(bounds.height, Math.max(0, data.bottom)),
            text: data.text.slice(0, 400),
          });
        }
        return;
      }
      if (
        !("id" in data) ||
        typeof data.id !== "string" ||
        !("label" in data) ||
        typeof data.label !== "string" ||
        !("entries" in data)
      )
        return;
      const id = data.id;
      const entries = readEntries(data.entries, (command, clipboardText) => {
        const activate = () => {
          if (frameRef.current !== frame) return;
          frame.focus();
          frame.contentWindow?.postMessage(
            { kind: "aaw:presentation:context-action", id, command },
            origin,
          );
        };
        if (clipboardText === undefined) activate();
        else
          void navigator.clipboard
            .writeText(clipboardText)
            .then(activate, () => {
              frame.contentWindow?.postMessage(
                { kind: "aaw:presentation:clipboard-error", id },
                origin,
              );
            });
      });
      if (!entries.length) return;
      setHint(null);
      open(id, data.label.slice(0, 100), entries, { x, y, side: "bottom" });
    };
    const clear = () => setHint(null);
    window.addEventListener("message", receive);
    window.addEventListener("resize", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("message", receive);
      window.removeEventListener("resize", clear);
      window.removeEventListener("blur", clear);
    };
  }, [dismiss, frameRef, open, origin]);

  return (
    <>
      {createPortal(
        <HintSurface
          surfaceKind="text"
          open={hint !== null && menu === null}
          className={textHintClassName}
          ref={(node) => {
            if (!node || !hint) return;
            positionTextHint(node, hint.x, hint.y, hint.bottom);
          }}
        >
          {hint?.text}
        </HintSurface>,
        document.body,
      )}
      {menu && (
        <ContextMenu
          key={menu.instance}
          entries={menu.entries}
          placement={menu.placement}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
    </>
  );
}
