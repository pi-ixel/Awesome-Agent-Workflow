/** 正在起草：走到哪一步、写出了什么、过了多久都看得到；不想等可以自己填。 */
import { useEffect, useState } from "react";
import { ActionButton, Spinner } from "../../../../shared/ui/controls.tsx";
import { CheckIcon } from "../../../../shared/ui/icons.tsx";
import { useSupervisor } from "../supervisorHooks.ts";
import type { Draft } from "./creation.ts";
import { summaryOf } from "./summary.ts";

/** 过了这么久还没好，提醒他可以不等。 */
const slowSeconds = 40;

function useSeconds(since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

export function Drafting({
  draft: { since, isConnected, soFar, writing },
  names,
}: {
  readonly draft: Draft;
  readonly names: readonly string[];
}) {
  const { creation, scheduledTasks } = useSupervisor();
  const seconds = useSeconds(since);
  const stage = !isConnected
    ? "正在连接 Agent"
    : writing === undefined
      ? "正在分析这类工作"
      : `正在生成${names[writing]!}`;
  const written = soFar && summaryOf(soFar, scheduledTasks.scheduleText);
  return (
    <section
      aria-label="正在起草"
      className="mt-4 rounded-popover border border-line bg-surface px-4 py-3.5"
    >
      <div className="flex min-h-7 items-center gap-2 text-ui-base">
        <Spinner className="ui-icon-14 shrink-0 text-skill-reference-lilac" />
        <span role="status" className="turn-status-shimmer font-medium">
          {stage}
        </span>
        <span
          aria-hidden="true"
          className="flex-1 text-ui-sm text-ink-mute tabular-nums"
        >
          {seconds} 秒
        </span>
        <ActionButton
          tone="ghost"
          size="compact"
          onClick={() => creation.cancelDraft()}
        >
          取消
        </ActionButton>
        <ActionButton
          tone="secondary"
          size="compact"
          onClick={() => creation.fillOwn()}
        >
          自己填写
        </ActionButton>
      </div>
      <p className="mt-0.5 mb-2.5 text-ui-sm text-ink-mute">
        {seconds < slowSeconds
          ? "通常半分钟内完成，生成后每一项都能修改。"
          : "这次响应较慢，可以继续等，也可以先自己填写。"}
      </p>
      <ol className="flex flex-col">
        {names.map((name, index) => {
          const isDone = writing !== undefined && index < writing;
          const isCurrent = index === (writing ?? 0);
          // 正在写的只有定位边写边显示，其余写完一步才算数。
          const lines =
            isDone || (isCurrent && index === 0) ? written?.[index] : undefined;
          return (
            <li
              key={name}
              className="flex gap-3 border-t border-line py-2 text-ui-sm first:border-t-0"
            >
              <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                {isDone ? (
                  <CheckIcon className="ui-icon-14 text-skill-reference-lilac" />
                ) : (
                  <span
                    className={`size-1.5 rounded-pill ${isCurrent ? "bg-skill-reference-lilac motion-safe:animate-pulse" : "bg-line-strong"}`}
                  />
                )}
              </span>
              <span
                className={`w-12 shrink-0 leading-5 ${isDone || isCurrent ? "text-ink" : "text-ink-mute"}`}
              >
                {name}
              </span>
              {lines ? (
                <span className="chip-in flex min-w-0 flex-1 flex-col leading-5 text-ink-soft [overflow-wrap:anywhere]">
                  {lines.map((line, at) => (
                    <span key={at}>{line}</span>
                  ))}
                </span>
              ) : (
                <span
                  aria-hidden="true"
                  className={`my-1.5 h-2 rounded-pill bg-raised ${isCurrent ? "w-2/3 motion-safe:animate-pulse" : "w-1/3 opacity-60"}`}
                />
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
