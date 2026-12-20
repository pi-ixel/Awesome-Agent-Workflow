import { useLayoutEffect, useRef, useState } from "react";
import { keyboardFocusClass } from "../controls.tsx";

interface IndicatorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function SegmentedControl<T extends string | number>({
  groupLabel,
  value,
  options,
  onChange,
  warnValue,
  tabs = false,
  fullWidth = false,
  appearance = "default",
}: {
  readonly groupLabel: string;
  readonly value: T;
  readonly options: readonly {
    readonly value: T;
    readonly label: string;
    readonly id?: string;
    readonly panelId?: string;
    /** 页签右上角的提醒点：这个页签里有事要你处理（切走时不丢提醒）。 */
    readonly dot?: boolean;
  }[];
  readonly onChange: (next: T) => void;
  readonly warnValue?: T;
  readonly tabs?: boolean;
  readonly fullWidth?: boolean;
  readonly appearance?:
    "default" | "quiet" | "underline" | "sliding-underline" | "inset";
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const prevRectRef = useRef<IndicatorRect | null>(null);
  const [sliding, setSliding] = useState<{
    readonly rect: IndicatorRect;
    readonly animate: boolean;
  } | null>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const isWarnSelected = selectedIndex >= 0 && value === warnValue;
  const inset = appearance === "inset";
  const movingLine = appearance === "sliding-underline";
  const isUnderline = appearance === "underline" || movingLine;
  const markerRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const marker = markerRef.current;
    const active = buttonRefs.current[selectedIndex];
    if (!movingLine || !marker || !active) return;

    const place = (animate: boolean) => {
      if (!active.offsetWidth) return;
      const target = `translateX(${active.offsetLeft}px) scaleX(${active.offsetWidth})`;
      if (marker.style.transform === target) return;
      // 与 PPTX 功能区一致，连续切换时从当前画面接续，避免跳到上一次终点。
      const before =
        marker.style.transform && getComputedStyle(marker).transform;
      for (const animation of marker.getAnimations?.() ?? [])
        animation.cancel();
      marker.style.transform = target;
      if (
        animate &&
        before &&
        !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
      ) {
        marker.animate?.([{ transform: before }, { transform: target }], {
          duration: 140,
          easing: "cubic-bezier(.2,.75,.25,1)",
        });
      }
    };
    place(true);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => place(false));
    for (const button of buttonRefs.current) {
      if (button) observer.observe(button);
    }
    return () => observer.disconnect();
  }, [movingLine, selectedIndex, options.length]);

  useLayoutEffect(() => {
    if (isUnderline) return;
    const activeButton =
      selectedIndex >= 0 ? buttonRefs.current[selectedIndex] : null;
    if (!activeButton) return;
    const width = activeButton.offsetWidth;
    const height = activeButton.offsetHeight;
    if (width <= 0 || height <= 0) return;

    const next: IndicatorRect = {
      left: activeButton.offsetLeft,
      top: activeButton.offsetTop,
      width,
      height,
    };
    const prev = prevRectRef.current;
    prevRectRef.current = next;

    // 仅在从一个已测量位置切换到另一个位置时播放 200ms 滑动动画，
    // 静态状态下由选中按钮自身承载完整视觉样式。
    if (
      !prev ||
      (prev.left === next.left &&
        prev.top === next.top &&
        prev.width === next.width &&
        prev.height === next.height)
    ) {
      return;
    }

    // 在本次绘制前就把滑块放在旧位置：否则新选项会先自己亮起一帧，
    // 滑块再跳回旧位置滑过来，看起来像卡了一下。
    setSliding({ rect: prev, animate: false });
    let rafId = 0;
    let timerId = 0;
    rafId = window.requestAnimationFrame(() => {
      rafId = window.requestAnimationFrame(() => {
        setSliding({ rect: next, animate: true });
        timerId = window.setTimeout(() => {
          setSliding(null);
        }, 210);
      });
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [isUnderline, selectedIndex]);

  return (
    <div
      ref={containerRef}
      role={tabs ? "tablist" : "group"}
      aria-label={groupLabel}
      className={`relative inline-flex ${fullWidth ? "w-full" : ""} ${movingLine ? "flex-nowrap" : "max-w-full flex-wrap"} ${
        isUnderline
          ? "gap-5"
          : inset
            ? "rounded-control bg-selected p-[3px] gap-0.5"
            : `gap-0.5 rounded-pill p-0.5 ${appearance === "quiet" ? "bg-transparent" : "bg-base ring-1 ring-inset ring-line"}`
      }`}
    >
      {movingLine && selectedIndex >= 0 && (
        <span
          ref={markerRef}
          aria-hidden="true"
          data-selection-marker=""
          className="pointer-events-none absolute bottom-0 left-0 w-px origin-left border-b-2 border-ink"
        />
      )}
      {!isUnderline && sliding && (
        <span
          aria-hidden={true}
          style={{
            width: sliding.rect.width,
            height: sliding.rect.height,
            transform: `translate3d(${sliding.rect.left}px, ${sliding.rect.top}px, 0)`,
          }}
          className={`pointer-events-none absolute top-0 left-0 ${inset ? "rounded-control" : "rounded-pill"} border ${
            sliding.animate
              ? "transition-[transform,width,height,background-color,border-color] duration-200 ease-out motion-reduce:transition-none"
              : ""
          } ${
            isWarnSelected
              ? "border-warn-line bg-warn-bg/70"
              : inset
                ? "bg-surface border-transparent"
                : appearance === "quiet"
                  ? "border-transparent bg-raised"
                  : "border-line-strong bg-surface"
          }`}
        />
      )}
      {options.map((option, index) => {
        const selected = option.value === value;
        const showStaticSurface = selected && !sliding;
        return (
          <button
            key={option.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            id={option.id}
            role={tabs ? "tab" : undefined}
            aria-controls={tabs ? option.panelId : undefined}
            aria-selected={tabs ? selected : undefined}
            aria-pressed={tabs ? undefined : selected}
            tabIndex={tabs && !selected ? -1 : undefined}
            onClick={() => onChange(option.value)}
            onKeyDown={
              tabs
                ? (event) => {
                    const last = options.length - 1;
                    const next =
                      event.key === "ArrowRight"
                        ? (index + 1) % options.length
                        : event.key === "ArrowLeft"
                          ? (index + last) % options.length
                          : event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? last
                              : null;
                    if (next === null) return;
                    event.preventDefault();
                    const choice = options[next];
                    if (!choice) return;
                    buttonRefs.current[next]?.focus();
                    onChange(choice.value);
                  }
                : undefined
            }
            className={`relative z-10 inline-flex ${fullWidth ? "flex-1 justify-center" : ""} shrink-0 items-center transition-colors ${keyboardFocusClass} ${
              isUnderline
                ? `min-h-10 px-1 text-ui-base ${movingLine ? "" : `-mb-px border-b-2 ${selected ? "border-accent-ink" : "border-transparent"}`} ${selected ? "font-semibold text-ink" : "text-ink-mute hover:text-ink"}`
                : `${inset ? "min-h-[25px] rounded-control px-3.5 text-ui-sm" : "min-h-6 rounded-pill px-3 text-ui-caption"} border leading-none ${
                    selected && option.value === warnValue
                      ? showStaticSurface
                        ? "border-warn-line bg-warn-bg/70 font-medium text-warn-ink"
                        : "border-transparent bg-transparent font-medium text-warn-ink"
                      : selected
                        ? showStaticSurface
                          ? inset
                            ? "border-transparent bg-surface font-semibold text-ink"
                            : appearance === "quiet"
                              ? "border-transparent bg-raised font-medium text-ink"
                              : "border-line-strong bg-surface font-medium text-ink"
                          : "border-transparent bg-transparent font-medium text-ink"
                        : "border-transparent bg-transparent text-ink-mute hover:text-ink"
                  }`
            }`}
          >
            {option.label}
            {option.dot && (
              <span
                aria-hidden={true}
                data-dot=""
                className="ml-1 inline-block ui-icon-6 shrink-0 rounded-pill bg-warn-ink"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
