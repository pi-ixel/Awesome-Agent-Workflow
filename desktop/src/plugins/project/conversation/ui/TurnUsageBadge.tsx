import { modelDisplay } from "../modelDisplay.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { HintSurface } from "../../../../shared/ui/controls/HintSurface.tsx";
import { HintNumber } from "../../../../shared/ui/controls/HintNumber.tsx";
import { combinedTurn, type UsageBadgeData } from "../turnUsage.ts";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DatabaseIcon } from "../../../../shared/ui/icons.tsx";

const compactTokens = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

export function TurnUsageBadge({
  usage,
}: {
  readonly usage: UsageBadgeData | null;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hold = () => clearTimeout(closing.current);
  const leave = () => {
    hold();
    closing.current = setTimeout(() => setPosition(null), 120);
  };
  useEffect(() => () => clearTimeout(closing.current), []);
  const [position, setPosition] = useState<{
    left: number;
    bottom?: number;
    top?: number;
  } | null>(null);
  const open = () => {
    hold();
    const rect = anchor.current?.getBoundingClientRect();
    if (rect)
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)),
        ...(rect.top >= window.innerHeight - rect.bottom
          ? { bottom: window.innerHeight - rect.top + 8 }
          : { top: rect.bottom + 8 }),
      });
  };
  useEffect(() => {
    if (!position) return;
    const close = (event: Event) => {
      if (
        event.target instanceof Node &&
        document.getElementById(id)?.contains(event.target)
      )
        return;
      setPosition(null);
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [position, id]);
  const samples = usage && "samples" in usage ? usage.samples : undefined;
  const missing = samples ? "待核实" : "未知";
  const tokens = (value?: number) =>
    value === undefined ? missing : `${value.toLocaleString("en-US")} tok`;
  const reported = usage && "inputTokens" in usage ? usage : undefined;
  const sample = combinedTurn(samples);
  const counts = sample ?? reported;
  const total = counts?.totalTokens;
  const cacheRead = counts?.cachedReadTokens;
  const cacheBase =
    sample || reported?.cacheHitBasis === "total"
      ? total
      : reported?.inputTokens;
  const cacheHit =
    cacheRead !== undefined &&
    cacheBase !== undefined &&
    cacheBase > 0 &&
    cacheRead <= cacheBase
      ? percent.format(cacheRead / cacheBase)
      : missing;
  return (
    <div className="w-fit text-ui-sm text-ink-mute">
      <ActionButton
        contentLayout="custom"
        tone="ghost"
        ref={anchor}
        type="button"
        aria-describedby={position ? id : undefined}
        onMouseEnter={open}
        onMouseLeave={leave}
        onFocus={open}
        onBlur={() => setPosition(null)}
        onClick={open}
        onKeyDown={(event) => {
          if (event.key === "Escape") setPosition(null);
        }}
        className="inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-control px-1.5 leading-none tabular-nums transition-colors hover:bg-raised hover:text-ink-soft"
      >
        <DatabaseIcon className="ui-icon-15 shrink-0" />
        用量{" "}
        {total === undefined ? missing : `${compactTokens.format(total)} tok`}
      </ActionButton>
      {createPortal(
        <HintSurface
          open={position !== null}
          unfoldFrom={position?.top === undefined ? "bottom" : "top"}
          onMouseEnter={hold}
          onMouseLeave={leave}
          id={id}
          style={
            position
              ? {
                  ...position,
                  maxHeight: Math.max(
                    0,
                    window.innerHeight -
                      (position.top ?? position.bottom ?? 0) -
                      8,
                  ),
                }
              : undefined
          }
          className="fixed z-[60] w-72 max-w-[calc(100vw-1rem)] space-y-2 overflow-y-auto p-3 text-ui-sm"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line pb-2">
            <span className="inline-flex items-center gap-1">
              <DatabaseIcon className="ui-icon-14 shrink-0" />
              本轮用量
            </span>
            <span className="tabular-nums">
              <HintNumber value={tokens(total)} />
            </span>
          </div>
          {samples && total === undefined && (
            <div>已收到 {samples.length} 条用量记录 · 本轮总量待核实</div>
          )}
          {sample?.modelId && (
            <div className="break-all" data-hint={sample.modelId}>
              {modelDisplay(sample.modelId)}
            </div>
          )}
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2">
            <dt>缓存命中率</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={cacheHit} />
            </dd>
            <dt>输入</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={tokens(counts?.inputTokens)} />
            </dd>
            <dt>缓存读取</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={tokens(cacheRead)} />
            </dd>
            {sample?.cachedWriteTokens !== undefined || (samples && !total) ? (
              <>
                <dt>缓存写入</dt>
                <dd className="text-right tabular-nums">
                  <HintNumber value={tokens(sample?.cachedWriteTokens)} />
                </dd>
              </>
            ) : null}
            <dt>输出</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={tokens(counts?.outputTokens)} />
            </dd>
          </dl>
          {samples && total === undefined && samples.length > 1 && (
            <div className="space-y-1 border-t border-line pt-2 text-ui-caption">
              {samples.map((row, i) => (
                <div key={i}>
                  第 {i + 1} 条 · 输入{tokens(row.inputTokens)} · 输出
                  {tokens(row.outputTokens)}
                </div>
              ))}
            </div>
          )}
        </HintSurface>,
        document.body,
      )}
    </div>
  );
}
