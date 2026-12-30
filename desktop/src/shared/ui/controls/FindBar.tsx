import { composerFieldClass } from "../inputStyles.ts";
import { IconButton } from "../IconButton.tsx";
import { useEffect, type ReactNode, type RefObject } from "react";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "../icons.tsx";
import { keyboardFocusClass } from "../controls.tsx";
import { HintSurface } from "./HintSurface.tsx";

export const findFieldClass = `${composerFieldClass} flex-1 font-medium`;
export const findActionClass = `flex shrink-0 items-center justify-center rounded-control text-ink transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent ${keyboardFocusClass}`;

export function FindBar({
  label,
  placeholder,
  query,
  matchCount,
  activeIndex,
  onQueryChange,
  onPrevious,
  onNext,
  onClose,
  inputRef,
  fileFind = false,
  enterNavigates = false,
  docked = false,
  leading,
  options,
  menu,
  status,
  children,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly query: string;
  readonly matchCount: number;
  readonly activeIndex: number;
  readonly onQueryChange: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly fileFind?: boolean;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly enterNavigates?: boolean;
  readonly docked?: boolean;
  readonly leading?: ReactNode;
  readonly options?: ReactNode;
  readonly menu?: ReactNode;
  readonly status?: string;
  readonly children?: ReactNode;
}) {
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [inputRef]);

  return (
    <HintSurface
      open
      role="dialog"
      data-file-find={fileFind ? "" : undefined}
      aria-label={label}
      className={docked
        ? "@container/find order-first w-full shrink-0 rounded-flat! border-x-0 border-t-0 border-line shadow-none"
        : "@container/find absolute top-3 left-1/2 z-30 w-[min(360px,calc(100%-1rem))] -translate-x-1/2 overflow-hidden"}
    >
      <div className={docked
        ? "flex h-[37px] items-center gap-0.5 px-2 @min-[465px]/find:[&_button]:[--icon-button-box:27px]! @min-[465px]/find:[&_button]:h-7! @max-[465px]/find:px-1 @max-[330px]/find:gap-0 @max-[285px]/find:px-0"
        : "flex h-9 items-center gap-1.5 px-2 @max-[239px]/find:h-auto @max-[239px]/find:flex-wrap @max-[239px]/find:justify-end @max-[239px]/find:py-1"}>
        <div className={docked ? "flex h-full min-w-0 flex-1 items-center gap-[inherit] overflow-x-auto" : "contents"}>
          {leading}
          {menu}
          <div className={docked
            ? "flex min-h-6 min-w-12 @max-[199px]/find:min-w-9 flex-1 items-center gap-1.5"
            : "flex min-h-6 min-w-0 flex-1 items-center gap-1.5 @max-[239px]/find:basis-full"}>
            {!menu && <SearchIcon className="ui-icon-14 shrink-0 text-ink" />}
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  onClose();
                } else if (
                  event.key === "ArrowUp" ||
                  event.key === "ArrowDown" ||
                  (enterNavigates && event.key === "Enter")
                ) {
                  event.preventDefault();
                  if (matchCount === 0) return;
                  if (
                    event.key === "ArrowUp" ||
                    (event.key === "Enter" && event.shiftKey)
                  )
                    onPrevious();
                  else onNext();
                }
              }}
              placeholder={placeholder}
              aria-label={placeholder}
              className={findFieldClass}
            />
          </div>
          {options}
          <div
            aria-live="polite"
            className={docked
              ? "min-w-9 @max-[199px]/find:min-w-0 shrink-0 text-center text-ui-caption text-ink-mute tabular-nums"
              : "min-w-9 shrink-0 text-center text-xs font-medium text-ink-mute tabular-nums"}
          >
            {status ? <span className="text-danger-ink">{status}</span> : <>{matchCount > 0 ? activeIndex + 1 : 0}/{matchCount}</>}
          </div>
          <div className={docked
            ? "flex shrink-0 items-center gap-0.5 before:h-4 before:border-l before:border-line @max-[285px]/find:hidden"
            : "flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5"}>
            <IconButton
              iconSize="compact"
              type="button"
              aria-label="上一个结果"
              data-hint="上一个结果"
              disabled={!matchCount}
              onClick={onPrevious}
              className={findActionClass}
            >
              <ArrowUpIcon className="ui-icon-14" />
            </IconButton>
            <IconButton
              iconSize="compact"
              type="button"
              aria-label="下一个结果"
              data-hint="下一个结果"
              disabled={!matchCount}
              onClick={onNext}
              className={findActionClass}
            >
              <ArrowDownIcon className="ui-icon-14" />
            </IconButton>
          </div>
        </div>
        <div className={docked ? "flex shrink-0" : "ml-0.5 flex shrink-0 border-l border-line pl-1.5"}>
          <IconButton
            iconSize="compact"
            type="button"
            aria-label="关闭查找"
            data-hint="关闭查找"
            onClick={onClose}
            className={findActionClass}
          >
            <XIcon className="ui-icon-14" />
          </IconButton>
        </div>
      </div>
      {children}
    </HintSurface>
  );
}
