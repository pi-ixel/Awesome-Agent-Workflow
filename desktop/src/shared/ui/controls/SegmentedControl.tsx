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
  const [surface, setSurface] = useState<IndicatorRect | null>(null);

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
    // 容器断点可能只改变页签间距，按钮自身的宽高没有变化。
    if (containerRef.current) observer.observe(containerRef.current);
    for (const button of buttonRefs.current) {
      if (button) observer.observe(button);
    }
    return () => observer.disconnect();
  }, [movingLine, selectedIndex, options.length]);

  useLayoutEffect(() => {
    const active = buttonRefs.current[selectedIndex];
    if (isUnderline || !active) {
      setSurface(null);
      return;
    }
    // 始终由同一层绘制选中底色，连续点击时 CSS 从当前帧接续。
    const place = () => {
      const {
        offsetLeft: left,
        offsetTop: top,
        offsetWidth: width,
        offsetHeight: height,
      } = active;
      if (!width || !height) return;
      setSurface((prev) =>
        prev &&
        prev.left === left &&
        prev.top === top &&
        prev.width === width &&
        prev.height === height
          ? prev
          : { left, top, width, height },
      );
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    if (containerRef.current) observer.observe(containerRef.current);
    for (const button of buttonRefs.current) {
      if (button) observer.observe(button);
    }
    return () => observer.disconnect();
  }, [isUnderline, selectedIndex, options.length, appearance, fullWidth]);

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
      {!isUnderline && surface && (
        <span
          aria-hidden={true}
          style={{
            width: surface.width,
            height: surface.height,
            transform: `translate3d(${surface.left}px, ${surface.top}px, 0)`,
          }}
          className={`pointer-events-none absolute top-0 left-0 ${inset ? "rounded-control" : "rounded-pill"} border transition-[transform,width,height,background-color,border-color] duration-200 ease-out motion-reduce:transition-none ${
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
        const showStaticSurface = selected && !surface;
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
            className={`relative z-10 inline-flex ${fullWidth ? "flex-1 justify-center" : ""} shrink-0 items-center transition-[color] ${keyboardFocusClass} ${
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
                          : inset
                            ? "border-transparent bg-transparent font-semibold text-ink"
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
