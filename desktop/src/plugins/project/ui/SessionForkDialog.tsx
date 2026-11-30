import { useEffect, useRef, useState } from "react";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { CheckIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { describeUnknownError } from "../../../shared/errors.ts";
import {
  SessionForkCreatedError,
  SessionForkPendingError,
  type SessionForkStage,
  type SessionTarget,
} from "../sessions/types.ts";
import { useProject } from "./bindings/projectView.tsx";

export const sessionForkLabel = "分支到新聊天";

const stages = [
  ["check", "检查原聊天"],
  ["prepare", "准备 Agent 与工具"],
  ["fork", "创建分支"],
  ["load", "加载分支历史"],
] as const satisfies readonly (readonly [SessionForkStage, string])[];

function elapsed(start: number, end: number) {
  return `${(Math.max(0, end - start) / 1000).toFixed(1)} 秒`;
}

export interface SessionForkSelection {
  readonly target: SessionTarget;
  readonly title: string;
  readonly replyId?: string;
}

export function SessionForkDialog({
  target,
  title,
  replyId,
  onClose,
}: SessionForkSelection & {
  readonly onClose: () => void;
}) {
  const sessions = useProject()?.sessions;
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRetryBlocked, setRetryBlocked] = useState(false);
  const [started, setStarted] = useState<
    Partial<Record<SessionForkStage, number>>
  >({});
  const [now, setNow] = useState(0);
  const [ended, setEnded] = useState<{
    readonly at: number;
    readonly outcome: "ready" | "failed" | "waiting";
  } | null>(null);

  useEffect(() => {
    if (!pending || ended) return;
    const timer = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(timer);
  }, [pending, ended]);

  const activeIndex =
    stages.filter(([stage]) => started[stage] != null).length - 1;
  return (
    <ConfirmationDialog
      label={sessionForkLabel}
      title={sessionForkLabel}
      tone="neutral"
      cancelDisabled={pending}
      confirmDisabled={!sessions?.forkSession || pending || isRetryBlocked}
      cancelLabel={isRetryBlocked ? "关闭" : "取消"}
      confirmLabel={
        pending
          ? ended?.outcome === "ready"
            ? "打开新聊天…"
            : "正在分支…"
          : "确认分支"
      }
      onCancel={() => {
        if (!inFlight.current) onClose();
      }}
      onConfirm={() => {
        if (!sessions?.forkSession || inFlight.current || isRetryBlocked)
          return;
        inFlight.current = true;
        setError(null);
        setEnded(null);
        const start = performance.now();
        setStarted({ check: start });
        setNow(start);
        setPending(true);
        void sessions
          .forkSession(target, title, replyId, {
            onStage: (stage) => {
              if (!inFlight.current || stage === "check") return;
              const at = performance.now();
              setStarted((previous) => ({ ...previous, [stage]: at }));
              setNow(at);
            },
            beforeOpen: () => {
              setEnded({ outcome: "ready", at: performance.now() });
              return new Promise((resolve) => window.setTimeout(resolve, 900));
            },
          })
          .then(onClose, (reason: unknown) => {
            const isWaiting = reason instanceof SessionForkPendingError;
            if (reason instanceof SessionForkCreatedError || isWaiting)
              setRetryBlocked(true);
            const at = performance.now();
            setEnded(
              (previous) =>
                previous ?? { outcome: isWaiting ? "waiting" : "failed", at },
            );
            setError(describeUnknownError(reason));
          })
          .finally(() => {
            inFlight.current = false;
            setPending(false);
          });
      }}
    >
      <p>
        {replyId
          ? "新聊天将继承截至这条回复的历史。"
          : "新聊天将继承原聊天的全部历史。"}
      </p>
      <p>两个聊天共用当前工作目录。</p>
      {started.check != null && (
        <div className="space-y-2 border-t border-line pt-3 text-ui-sm">
          <ol className="space-y-2" aria-label="分支步骤">
            {stages.map(([stage, label], index) => {
              const start = started[stage];
              const next = stages[index + 1]?.[0];
              const end =
                (next ? started[next] : undefined) ?? ended?.at ?? now;
              const isDone = index < activeIndex || ended?.outcome === "ready";
              const isActive = index === activeIndex;
              const isFailed = isActive && ended?.outcome === "failed";
              const status = isDone
                ? "已完成"
                : isFailed
                  ? "失败"
                  : isActive
                    ? ended
                      ? "待确认"
                      : "进行中"
                    : "待开始";

              return (
                <li
                  key={stage}
                  aria-current={isActive && !ended ? "step" : undefined}
                  className="flex items-center gap-2"
                >
                  <span
                    aria-hidden="true"
                    className="grid size-[1em] shrink-0 place-items-center"
                  >
                    {isDone ? (
                      <CheckIcon className="ui-icon-12 text-ok-ink" />
                    ) : isFailed ? (
                      <XIcon className="ui-icon-12 text-danger-ink" />
                    ) : isActive && !ended ? (
                      <Spinner className="ui-icon-12" />
                    ) : (
                      <span className="size-1 rounded-full bg-current text-ink-faint" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">{label}</span>
                  <span className="text-ink-soft">{status}</span>
                  <span className="w-[6ch] shrink-0 text-right tabular-nums whitespace-nowrap">
                    {start == null ? "—" : elapsed(start, end)}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="text-right tabular-nums text-ink">
            总耗时 {elapsed(started.check, ended?.at ?? now)}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger-ink">
          {error}
        </p>
      )}
    </ConfirmationDialog>
  );
}
