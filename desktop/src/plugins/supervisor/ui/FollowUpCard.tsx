/** 跟进项卡片：简报和全部跟进项共用。要人处理的写全，其余收成两行。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { groupOf, type FollowUp } from "../followUps/state.ts";
import { useSummary, useSupervisor } from "./supervisorHooks.ts";
import { ReplyForm, useIsReplying } from "./ReplyForm.tsx";
import { RuleLink } from "./RuleLink.tsx";
import {
  ArrangementPicker,
  BusyNote,
  Criteria,
  DropButton,
  PauseButton,
  PrimaryActions,
  ProjectPicker,
  ProjectTag,
  SessionButton,
  StatusMark,
  TaskLink,
} from "./followUpParts.tsx";

/** 越需要人动手的越靠前；同样紧急时新的在前，排队的按先后。 */
const urgency = {
  attention: 0,
  review: 1,
  proposed: 2,
  paused: 3,
  running: 4,
  queued: 5,
  done: 6,
} as const;
export const endedAt = (item: FollowUp) =>
  item.trace.at(-1)?.at ?? item.createdAt;
export const byUrgency = (a: FollowUp, b: FollowUp) =>
  urgency[a.status] - urgency[b.status] ||
  (a.status === "queued"
    ? (a.queuedAt ?? 0) - (b.queuedAt ?? 0)
    : a.status === "done"
      ? endedAt(b) - endedAt(a)
      : b.createdAt - a.createdAt);

export function GroupTitle({
  label,
  count,
}: {
  readonly label: string;
  readonly count: number;
}) {
  return (
    <span className="text-ui-caption font-medium text-ink-soft">
      {label}
      <span className="ml-1.5 font-normal text-ink-mute tabular-nums">
        {count}
      </span>
    </span>
  );
}

export function FollowUpCard({ item }: { readonly item: FollowUp }) {
  const { store } = useSupervisor();
  const isHighlighted = useStore(
    store,
    (state) => state.highlighted === item.id,
  );
  const isReplying = useIsReplying(item);
  const summary = useSummary(item);
  const open = () => store.setState({ detail: item.id });
  // 不用人动手的收成两行，把地方留给要处理的。
  const isCompact = groupOf(item) !== "need";
  const isProposed = item.status === "proposed";
  const meta = (
    <>
      {item.project ? (
        <ProjectTag path={item.project} />
      ) : item.status === "done" ? null : (
        <ProjectPicker item={item} />
      )}
      <ArrangementPicker item={item} />
      {item.taskId && <TaskLink taskId={item.taskId} />}
    </>
  );
  return (
    <li
      data-follow-up={item.id}
      data-status={item.status}
      onClick={open}
      className={`group flex cursor-pointer flex-col gap-1.5 rounded-popover border bg-surface px-3.5 transition-[border-color,box-shadow] ${isCompact ? "py-2" : "py-3"} ${isHighlighted ? "border-focus-ring ring-1 ring-focus-ring/40" : "border-line hover:border-line-strong"}`}
    >
      <div className="flex min-h-7 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {/* 标记对齐标题第一行；太窄时标题整行换到下面。 */}
          <div className="flex min-w-0 flex-[1_1_10rem] flex-wrap items-start gap-x-2">
            <div className="flex min-h-7 items-center">
              <StatusMark item={item} />
            </div>
            <NavigationRow
              layout="compound"
              onClick={(event) => {
                event.stopPropagation();
                open();
              }}
              className={`flex-[1_1_6rem] !py-1 text-ui-base leading-snug [overflow-wrap:anywhere] ${isCompact ? "font-medium" : "font-semibold"} ${item.status === "done" ? "text-ink-soft" : "text-ink"}`}
            >
              {item.title}
            </NavigationRow>
          </div>
          {isCompact && (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <BusyNote item={item} />
              {meta}
              {!isReplying && <PrimaryActions item={item} />}
            </div>
          )}
        </div>
        <div className="-mr-1.5 flex min-h-7 shrink-0 items-center">
          <PauseButton item={item} />
          <SessionButton item={item} />
          <DropButton item={item} />
        </div>
      </div>
      <dl className="flex flex-col gap-1 text-ui-caption leading-snug text-ink-soft empty:hidden">
        {isProposed && item.note && <Line label="原因">{item.note}</Line>}
        {summary.text && (
          <Line label={summary.label} lines={isCompact && !isReplying ? 1 : 6}>
            {summary.text}
          </Line>
        )}
        {isProposed && item.criteria && (
          <Line label="完成标准" lines={6}>
            <Criteria text={item.criteria} limit={4} />
          </Line>
        )}
        {isProposed && item.basis && (
          <Line label="依据" lines={6}>
            <span className="whitespace-pre-line">{item.basis}</span>
          </Line>
        )}
        {item.status === "review" && !isCompact && item.result?.evidence && (
          <Line label="证据">{item.result.evidence}</Line>
        )}
        {item.advice && (
          <Line label="建议" lines={6} isStrong>
            {item.advice}
          </Line>
        )}
      </dl>
      {item.adviceCategory && !isCompact && (
        <RuleLink item={item} category={item.adviceCategory} isAsk={false} />
      )}
      {isReplying ? (
        <div className="mt-1">
          <ReplyForm key={item.note} item={item} />
        </div>
      ) : (
        !isCompact && (
          <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1.5">
            {meta}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <PrimaryActions item={item} />
            </div>
          </div>
        )
      )}
    </li>
  );
}

const clampClass = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  6: "line-clamp-6",
} as const;

function Line({
  label,
  lines = 2,
  isStrong = false,
  children,
}: {
  readonly label: string;
  /** 要人判断的内容尽量完整显示。 */
  readonly lines?: keyof typeof clampClass;
  readonly isStrong?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex gap-2">
      <dt className="w-[4em] shrink-0 text-ink-mute">{label}</dt>
      <dd
        className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${clampClass[lines]} ${isStrong ? "text-ink" : ""}`}
      >
        {children}
      </dd>
    </div>
  );
}
