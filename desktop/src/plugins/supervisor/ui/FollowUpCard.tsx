/**
 * 跟进项卡片：简报和全部跟进项共用。
 *
 * - 要人处理的浮起来写全：完成标准逐条带着核对结果，依据收成一行、点开看；
 * - 其余平铺成两行，有核对结果时列出进度；
 * - 操作只用图标，从左到右顺序固定，主操作在最右。
 */
import { useState } from "react";
import { useStore } from "zustand";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { hintTooltipProps } from "../../../shared/ui/controls/HintTooltip.tsx";
import { PencilIcon, SparklesIcon } from "../../../shared/ui/icons.tsx";
import { groupOf, type FollowUp } from "../followUps/state.ts";
import { useSummary, useSupervisor } from "./supervisorHooks.ts";
import { ReplyForm, useIsReplying } from "./ReplyForm.tsx";
import { RuleLink } from "./RuleLink.tsx";
import {
  ArrangementPicker,
  BusyNote,
  Checklist,
  DropButton,
  PauseButton,
  PrimaryActions,
  ProjectPicker,
  ProjectTag,
  SessionButton,
  SourceList,
  SourcesToggle,
  StatusMark,
  TaskLink,
  Unsure,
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
  const [isSourcesOpen, setSourcesOpen] = useState(false);
  const open = () => store.setState({ detail: item.id });
  // 要人动手的浮起来写全；其余平铺，把地方留给要处理的。
  const isCompact = groupOf(item) !== "need";
  const isProposed = item.status === "proposed";
  const sources = isProposed ? (item.sources ?? []) : [];
  const hasChecks = Boolean(item.checks?.length);
  const actions = (
    <div className="-mr-1 flex shrink-0 items-center gap-0.5">
      {item.taskId && <TaskLink taskId={item.taskId} />}
      <SessionButton item={item} />
      <PauseButton item={item} />
      <DropButton item={item} />
      {isProposed && <EditButton onClick={open} />}
      {!isReplying && <PrimaryActions item={item} />}
    </div>
  );
  return (
    <li
      data-follow-up={item.id}
      data-status={item.status}
      onClick={open}
      className={`group flex cursor-pointer flex-col rounded-popover border px-4 transition-[background-color,border-color,box-shadow] ${
        isCompact
          ? "gap-1 border-transparent py-2.5 hover:bg-surface-hover"
          : "gap-2 bg-surface py-3.5 hover:border-line-strong"
      } ${isHighlighted ? "border-focus-ring ring-1 ring-focus-ring/40" : isCompact ? "" : "border-line"}`}
    >
      <div className="flex min-h-6 min-w-0 items-center gap-2">
        <StatusMark item={item} />
        <BusyNote item={item} />
        <div className="ml-auto flex min-w-0 items-center gap-3">
          {!isCompact && <ArrangementPicker item={item} />}
          {item.project ? (
            <ProjectTag path={item.project} />
          ) : (
            item.status !== "done" && <ProjectPicker item={item} />
          )}
        </div>
      </div>
      <div className="flex min-w-0 items-start gap-2">
        <NavigationRow
          layout="compound"
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
          className={`min-w-0 flex-1 !py-0.5 leading-snug [overflow-wrap:anywhere] ${isCompact ? "text-ui-base font-medium" : "text-ui-lg font-semibold"} ${item.status === "done" ? "text-ink-soft" : "text-ink"}`}
        >
          {item.title}
        </NavigationRow>
        {isCompact && actions}
      </div>
      {summary.text && (
        <p
          className={`text-ui-caption leading-relaxed text-ink-soft [overflow-wrap:anywhere] ${isCompact && !isReplying ? "line-clamp-1" : "line-clamp-4"}`}
        >
          {summary.text}
        </p>
      )}
      {(!isCompact || hasChecks) && (
        <div className="mt-0.5">
          <Checklist item={item} limit={isCompact ? 3 : 5} />
        </div>
      )}
      {isProposed && item.note && <Unsure text={item.note} />}
      {isProposed && item.unsure && <Unsure text={item.unsure} />}
      {item.advice && (
        <p className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 text-ui-caption leading-relaxed text-ink">
          <SparklesIcon className="ui-icon-14 mt-[0.2rem] text-ink-mute" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {item.advice}
          </span>
        </p>
      )}
      {item.adviceCategory && !isCompact && (
        <RuleLink item={item} category={item.adviceCategory} isAsk={false} />
      )}
      {isSourcesOpen && sources.length > 0 && (
        <div className="rounded-control bg-surface-hover/40 px-3 py-2.5">
          <SourceList sources={sources} />
        </div>
      )}
      {isReplying ? (
        <div className="mt-1">
          <ReplyForm key={item.note} item={item} />
        </div>
      ) : (
        !isCompact && (
          <div className="flex min-h-8 items-center gap-2">
            <div className="mr-auto flex min-w-0 items-center">
              {sources.length > 0 && (
                <SourcesToggle
                  sources={sources}
                  isOpen={isSourcesOpen}
                  onToggle={() => setSourcesOpen(!isSourcesOpen)}
                />
              )}
            </div>
            {actions}
          </div>
        )
      )}
    </li>
  );
}

/** 改还没开始的跟进项：打开详情编辑。 */
function EditButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <IconButton
      iconSize="dialog"
      type="button"
      aria-label="修改"
      {...hintTooltipProps("修改")}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className="flex items-center justify-center rounded-pill text-ink-mute transition-colors enabled:hover:bg-surface-hover enabled:hover:text-ink"
    >
      <PencilIcon className="ui-icon-16" />
    </IconButton>
  );
}
