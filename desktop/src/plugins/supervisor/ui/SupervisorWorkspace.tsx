/** Supervisor 工作区：左边跟进项，右边对话。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import {
  BotIcon,
  MessageCircleIcon,
  PlusIcon,
} from "../../../shared/ui/icons.tsx";
import {
  groupOf,
  sameProject,
  type FollowUp,
  type FollowUpFilter,
} from "../followUps/state.ts";
import { useProjects, useSummary, useSupervisor } from "./supervisorHooks.ts";
import { FollowUpDetail } from "./FollowUpDetail.tsx";
import { LedgerView, PendingPermissions } from "./LedgerView.tsx";
import { OversightControl } from "./OversightControl.tsx";
import { ReplyForm, useIsReplying } from "./ReplyForm.tsx";
import { SchedulesView } from "./SchedulesView.tsx";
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

const groupLabel = {
  need: "需要我",
  active: "进行中",
  done: "已结束",
} as const;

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
const endedAt = (item: FollowUp) => item.trace.at(-1)?.at ?? item.createdAt;
const byUrgency = (a: FollowUp, b: FollowUp) =>
  urgency[a.status] - urgency[b.status] ||
  (a.status === "queued"
    ? (a.queuedAt ?? 0) - (b.queuedAt ?? 0)
    : a.status === "done"
      ? endedAt(b) - endedAt(a)
      : b.createdAt - a.createdAt);

const matches = (item: FollowUp, filter: FollowUpFilter) =>
  filter.kind === "all" ||
  (filter.kind === "project"
    ? sameProject(item.project, filter.path)
    : groupOf(item) === filter.kind);

export function SupervisorWorkspace() {
  const {
    store,
    taskBoard: { SupervisorChat },
  } = useSupervisor();
  const projects = useProjects();
  const {
    items,
    filter,
    page,
    detail,
    error,
    loadError,
    isChatOpen,
    chatWidth,
  } = useStore(store);
  const visible = items.filter((item) => matches(item, filter));
  const groups = (["need", "active", "done"] as const)
    .map((kind) => ({
      kind,
      list: visible.filter((item) => groupOf(item) === kind).sort(byUrgency),
    }))
    .filter((group) => group.list.length);
  const title =
    filter.kind === "all"
      ? "跟进项"
      : filter.kind === "project"
        ? projects.name(filter.path)
        : groupLabel[filter.kind];
  const opened = items.find((item) => item.id === detail);
  const openChat = !isChatOpen && (
    <ActionButton
      tone="secondary"
      size="compact"
      type="button"
      leadingIcon={<MessageCircleIcon className="ui-icon-14" />}
      onClick={() => store.setState({ isChatOpen: true })}
    >
      对话
    </ActionButton>
  );
  return (
    <div className="flex h-full min-h-0 w-full">
      {page === "ledger" ? (
        <LedgerView actions={openChat} />
      ) : page === "schedules" ? (
        <SchedulesView actions={openChat} />
      ) : (
        <section
          aria-label="跟进项"
          className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
        >
          <PageHeader
            className="shrink-0 px-6 pt-5 pb-4"
            title={title}
            count={
              visible.filter((item) => item.status !== "done").length ||
              undefined
            }
            actions={
              <>
                <OversightControl />
                {openChat}
              </>
            }
          />
          <PendingPermissions />
          {loadError ? (
            <Callout
              tone="danger"
              title="跟进项记录无法读取"
              className="mx-6 mb-3"
              details={loadError}
            >
              原记录没有改动，当前只能查看。
            </Callout>
          ) : (
            // 详情开着时原因显示在详情里。
            error &&
            !detail && (
              <Callout
                tone="danger"
                title={error}
                className="mx-6 mb-3"
                onDismiss={() => store.setState({ error: "" })}
              />
            )
          )}
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
            {!groups.length && !loadError && (
              <EmptyState
                icon={<BotIcon />}
                title="没有跟进项"
                description="在对话里说一件要做的事，或自己新建"
                className="pt-20"
                action={
                  <ActionButton
                    tone="secondary"
                    size="compact"
                    type="button"
                    leadingIcon={<PlusIcon className="ui-icon-14" />}
                    onClick={() => store.setState({ detail: "new" })}
                  >
                    新建
                  </ActionButton>
                }
              />
            )}
            {groups.map(({ kind, list }) =>
              kind === "done" && filter.kind !== "done" ? (
                <Disclosure
                  key={kind}
                  className="mt-5"
                  summary={
                    <GroupTitle label={groupLabel[kind]} count={list.length} />
                  }
                >
                  <ul className="-ml-[18px] flex flex-col gap-2 pt-1">
                    {list.map((item) => (
                      <FollowUpCard key={item.id} item={item} />
                    ))}
                  </ul>
                </Disclosure>
              ) : (
                <section
                  key={kind}
                  aria-label={groupLabel[kind]}
                  className="mt-5 first:mt-0"
                >
                  {filter.kind !== kind && (
                    <div className="mb-2">
                      <GroupTitle
                        label={groupLabel[kind]}
                        count={list.length}
                      />
                    </div>
                  )}
                  <ul className="flex flex-col gap-2">
                    {list.map((item) => (
                      <FollowUpCard key={item.id} item={item} />
                    ))}
                  </ul>
                </section>
              ),
            )}
          </div>
        </section>
      )}
      {isChatOpen && (
        <SupervisorChat
          title="对话"
          width={chatWidth}
          onWidthChange={(width) => store.setState({ chatWidth: width })}
          onClose={() => store.setState({ isChatOpen: false })}
        />
      )}
      {(opened || detail === "new") && (
        <FollowUpDetail key={opened?.id ?? "new"} item={opened} />
      )}
    </div>
  );
}

function GroupTitle({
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

function FollowUpCard({ item }: { readonly item: FollowUp }) {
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
        {item.status === "review" && !isCompact && item.result?.evidence && (
          <Line label="证据">{item.result.evidence}</Line>
        )}
        {item.advice && (
          <Line label="建议" lines={6} isStrong>
            {item.advice}
          </Line>
        )}
      </dl>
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
