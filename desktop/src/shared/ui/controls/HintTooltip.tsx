/**
 * One themed text hint per Desktop window. Mark an existing element with
 * data-hint to preserve its layout, focus behavior, and event handlers.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HintSurface } from "./HintSurface.tsx";
import { positionTextHint, textHintClassName } from "./textHint.ts";

import { hintImages } from "./hintImage.ts";

const selector = "[data-hint]";
const hoverDelay = 250;

export function hintTooltipProps(label: string | undefined) {
  return { "data-hint": label };
}

function anchorOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(selector)
    : null;
}

export function HintTooltip() {
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<{
    anchor: HTMLElement;
    label: string;
    src?: string;
  } | null>(null);
  useLayoutEffect(() => {
    const card = surface.current;
    if (!tooltip || !card) return;
    const { anchor, label } = tooltip;
    // 截断的长标签在菜单外补全，不压住相邻的可选行。
    const panel = anchor.hasAttribute("data-hint-overflow")
      ? anchor.closest('[role="dialog"], [role="menu"]')
      : null;
    const rect = (panel ?? anchor).getBoundingClientRect();
    positionTextHint(card, rect.left + rect.width / 2, rect.top, rect.bottom);
    const existing = anchor.getAttribute("aria-describedby");
    const alreadyDescribed =
      anchor.getAttribute("aria-label") === label ||
      existing
        ?.split(/\s+/)
        .some(
          (description) =>
            document.getElementById(description)?.textContent?.trim() ===
            label.trim(),
        );
    if (alreadyDescribed) return;
    anchor.setAttribute(
      "aria-describedby",
      existing ? `${existing} ${id}` : id,
    );
    return () => {
      const descriptions = (anchor.getAttribute("aria-describedby") ?? "")
        .split(/\s+/)
        .filter((description) => description && description !== id);
      if (descriptions.length)
        anchor.setAttribute("aria-describedby", descriptions.join(" "));
      else anchor.removeAttribute("aria-describedby");
    };
  }, [id, tooltip]);

  useEffect(() => {
    let anchor: HTMLElement | null = null;
    let shown = false;
    let timer: number | undefined;
    let generation = 0;
    let observer: MutationObserver | undefined;

    const clear = () => {
      generation++;
      window.clearTimeout(timer);
      timer = undefined;
      observer?.disconnect();
      observer = undefined;
      shown = false;
      anchor = null;
    };
    const dismiss = () => {
      clear();
      setTooltip(null);
    };

    const show = (loadImage?: () => Promise<string | undefined>) => {
      const target = anchor;
      const label = target?.dataset.hint;
      if (
        !target?.isConnected ||
        !label?.trim() ||
        (target.hasAttribute("data-hint-overflow") &&
          target.scrollWidth <= target.clientWidth)
      ) {
        dismiss();
        return;
      }

      shown = true;
      setTooltip({ anchor: target, label });
      if (loadImage && hintImages.get(target) === loadImage) {
        const request = generation;
        void loadImage()
          .then((src) => {
            if (
              src &&
              generation === request &&
              target.isConnected &&
              hintImages.get(target) === loadImage &&
              target.dataset.hint === label
            )
              setTooltip({ anchor: target, label, src });
          })
          .catch(() => {
            // Keep the path visible when the image cannot be read.
          });
      }

      observer = new MutationObserver(() => {
        if (!target.isConnected || target.dataset.hint !== label) dismiss();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      observer.observe(target, {
        attributes: true,
        attributeFilter: ["data-hint"],
      });
    };

    const open = (
      target: HTMLElement | null,
      delay: number,
      loadImage?: () => Promise<string | undefined>,
    ) => {
      if (target === anchor && (shown || delay > 0)) return;
      dismiss();
      if (!target?.dataset.hint?.trim()) return;
      anchor = target;
      if (delay === 0) show();
      else timer = window.setTimeout(() => show(loadImage), delay);
    };
    const pointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const target = anchorOf(event.target);
      if (target === anchorOf(event.relatedTarget)) return;
      const loadImage =
        target && !event.buttons ? hintImages.get(target) : undefined;
      open(target, loadImage ? 160 : hoverDelay, loadImage);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      if (
        anchor &&
        anchorOf(event.target) === anchor &&
        anchorOf(event.relatedTarget) !== anchor
      )
        dismiss();
    };
    const focus = (event: FocusEvent) => open(anchorOf(event.target), 0);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };

    document.addEventListener("pointerover", pointerOver, true);
    document.addEventListener("pointerout", leave, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", leave, true);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("click", dismiss, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      clear();
      document.removeEventListener("pointerover", pointerOver, true);
      document.removeEventListener("pointerout", leave, true);
      document.removeEventListener("focusin", focus, true);
      document.removeEventListener("focusout", leave, true);
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("click", dismiss, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, []);

  return createPortal(
    <HintSurface
      surfaceKind="text"
      open={tooltip !== null}
      ref={surface}
      id={id}
      className={textHintClassName}
    >
      {tooltip?.src && (
        <img
          src={tooltip.src}
          alt=""
          className="mx-auto mb-1.5 block h-28 max-w-full object-contain"
          onError={() =>
            setTooltip((current) =>
              current === tooltip ? { ...tooltip, src: undefined } : current,
            )
          }
        />
      )}
      {tooltip?.label}
    </HintSurface>,
    document.body,
  );
}
