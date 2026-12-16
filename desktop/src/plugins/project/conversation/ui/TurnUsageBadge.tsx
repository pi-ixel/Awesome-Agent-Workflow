import { modelDisplay } from "../modelDisplay.ts";
import { ActionButton } from "../../../../shared/ui/controls.tsx";
import { HintSurface } from "../../../../shared/ui/controls/HintSurface.tsx";
import { HintNumber } from "../../../../shared/ui/controls/HintNumber.tsx";
import type { UsageBadgeData } from "../turnUsage.ts";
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
  const [offset, setOffset] = useState(0);
  const [position, setPosition] = useState<{
    left: number;
    bottom: number;
  } | null>(null);
  const open = () => {
    const rect = anchor.current?.getBoundingClientRect();
    if (rect)
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)),
        bottom: window.innerHeight - rect.top + 8,
      });
  };
  useEffect(() => {
    if (!position) return;
    const close = () => setPosition(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [position]);
  const samples = usage && "samples" in usage ? usage.samples : undefined;
  const missing = samples ? "待核实" : "未知";
  const tokens = (value?: number) =>
    value === undefined ? missing : `${value.toLocaleString("en-US")} tok`;
  const reported = usage && "inputTokens" in usage ? usage : undefined;
  const whole = samples?.find((sample) => sample.scope === "turn");
  // 整轮和消息始终分开。首屏只展示整轮数据，点击后按原始记录逐条查看。
  const records = samples?.filter((entry) => entry.scope !== "turn");
  const count = records?.length ?? 0;
  const index = count - offset;
  const sample = offset && index >= 0 ? records?.[index] : whole;
  const scope =
    sample?.scope === "message"
      ? "仅此消息"
      : sample?.scope === "step"
        ? "仅此步骤"
        : sample?.scope === "session"
          ? "会话累计"
          : undefined;
  const counts = sample ?? reported;
  const total = whole?.totalTokens ?? reported?.totalTokens;
  const cacheRead = counts?.cachedReadTokens;
  const cacheBase =
    reported?.cacheHitBasis === "total"
      ? reported.totalTokens
      : reported?.inputTokens;
  const cacheHit =
    cacheRead !== undefined &&
    cacheBase !== undefined &&
    cacheBase > 0 &&
    cacheRead <= cacheBase
      ? percent.format(cacheRead / cacheBase)
      : "未知";
  return (
    <div className="w-fit text-ui-sm text-ink-mute">
      <ActionButton
        contentLayout="custom"
        tone="ghost"
        ref={anchor}
        type="button"
        aria-describedby={position ? id : undefined}
        onMouseEnter={open}
        onMouseLeave={() => {
          setOffset(0);
          setPosition(null);
        }}
        onFocus={open}
        onBlur={() => {
          setOffset(0);
          setPosition(null);
        }}
        onClick={() => {
          if (count) setOffset((value) => (value + 1) % (count + 1));
          open();
        }}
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
          unfoldFrom="bottom"
          id={id}
          style={position ?? undefined}
          className="pointer-events-none fixed z-[60] w-72 space-y-2 p-3 text-ui-sm"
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
          {count > 0 && (
            <div>
              已收到 {count} 条用量记录
              {total === undefined ? " · 本轮总量待核实" : ""}
              {!scope && " · 点击查看详情"}
            </div>
          )}
          {scope && (
            <div className="flex justify-between gap-2 text-ink-soft">
              <span>{scope}</span>
              <span>
                {index + 1} / {count} ·{" "}
                {index === 0 ? "点击返回本轮" : "点击切换"}
              </span>
            </div>
          )}
          {sample?.modelId && (
            <div className="break-all" data-hint={sample.modelId}>
              {modelDisplay(sample.modelId)}
            </div>
          )}
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-2">
            <dt>缓存命中率</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={reported ? cacheHit : missing} />
            </dd>
            <dt>输入</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={tokens(counts?.inputTokens)} />
            </dd>
            <dt>缓存读取</dt>
            <dd className="text-right tabular-nums">
              <HintNumber value={tokens(cacheRead)} />
            </dd>
            {sample?.cachedWriteTokens !== undefined || scope ? (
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
        </HintSurface>,
        document.body,
      )}
    </div>
  );
}
