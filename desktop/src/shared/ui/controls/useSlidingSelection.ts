import { useLayoutEffect, useRef } from "react";

interface SelectionBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 只移动选中底色，容器内的控件和内容立即切换。 */
export function useSlidingSelection(
  key: string | null | undefined,
  scope?: string,
  enabled = true,
) {
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const previous = useRef<{
    key: string;
    scope?: string;
    bounds: SelectionBounds;
  } | null>(null);
  const animationRef = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const indicator = indicatorRef.current;
    const container = indicator?.parentElement;
    if (!indicator || !container) return;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const stop = () => {
      animationRef.current?.cancel();
      animationRef.current = null;
      indicator.hidden = true;
      container
        .querySelector("[data-selection-sliding]")
        ?.removeAttribute("data-selection-sliding");
    };
    const onMotionChange = () => {
      if (media.matches) stop();
    };
    media.addEventListener("change", onMotionChange);
    return () => {
      media.removeEventListener("change", onMotionChange);
      stop();
    };
  }, []);

  useLayoutEffect(() => {
    const indicator = indicatorRef.current;
    const container = indicator?.parentElement;
    if (!container || !indicator?.animate || !window.matchMedia) return;
    const target =
      key &&
      container.querySelector<HTMLElement>(
        `[data-selection-key="${CSS.escape(key)}"]`,
      );
    const old = previous.current;
    const oldTarget = container.querySelector("[data-selection-sliding]");
    const current = animationRef.current
      ? indicator.getBoundingClientRect()
      : null;
    animationRef.current?.cancel();
    animationRef.current = null;
    oldTarget?.removeAttribute("data-selection-sliding");
    indicator.hidden = true;
    if (!key || !target || !enabled || !target.offsetWidth) {
      previous.current = null;
      return;
    }
    const rect = target.getBoundingClientRect();
    const host = container.getBoundingClientRect();
    const position = (bounds: SelectionBounds) => ({
      left: bounds.left - host.left,
      top: bounds.top - host.top,
      width: bounds.width,
      height: bounds.height,
    });
    const next = position(rect);
    previous.current = { key, scope, bounds: next };
    if (
      !old ||
      old.scope !== scope ||
      old.key === key ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;

    const priorTarget = container.querySelector<HTMLElement>(
      `[data-selection-key="${CSS.escape(old.key)}"]`,
    );
    const from = current
      ? position(current)
      : priorTarget?.offsetWidth
        ? position(priorTarget.getBoundingClientRect())
        : old.bounds;
    if (
      from.left === next.left &&
      from.top === next.top &&
      from.width === next.width &&
      from.height === next.height
    )
      return;

    Object.assign(indicator.style, {
      left: `${next.left}px`,
      top: `${next.top}px`,
      width: `${next.width}px`,
      height: `${next.height}px`,
    });
    indicator.hidden = false;
    target.setAttribute("data-selection-sliding", "");
    const animation = indicator.animate(
      [
        {
          transform: `translate(${from.left - next.left}px, ${from.top - next.top}px) scale(${from.width / next.width}, ${from.height / next.height})`,
        },
        { transform: "none" },
      ],
      { duration: 140, easing: "cubic-bezier(.2,.75,.25,1)" },
    );
    animationRef.current = animation;
    animation.onfinish = () => {
      if (animationRef.current !== animation) return;
      animationRef.current = null;
      target.removeAttribute("data-selection-sliding");
      indicator.hidden = true;
    };
  }, [key, scope, enabled]);
  return indicatorRef;
}
