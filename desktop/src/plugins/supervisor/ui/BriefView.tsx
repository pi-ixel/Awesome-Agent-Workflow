/**
 * 简报：Supervisor 页的首页。按记录拼出，不让大模型写。
 *
 * - 需要你：一直在，处理完离开；
 * - 替你定了、做完了：上次看简报之后的；替你定的能撤回或纠正；
 * - 在进行：一条一行，只写标题、项目和跑了多久，细节点开看。
 */
import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { CheckIcon, PlusIcon } from "../../../shared/ui/icons.tsx";
import {
  groupOf,
  needsYou,
  type Decision,
  type FollowUp,
} from "../followUps/state.ts";
import {
  FollowUpCard,
  GroupTitle,
  byUrgency,
  endedAt,
} from "./FollowUpCard.tsx";
import { BusyNote, ProjectTag, StatusMark } from "./followUpParts.tsx";
import { MessageForm } from "./ReplyForm.tsx";
import { RuleLink } from "./RuleLink.tsx";
import {
  timeText,
  useIsReadonly,
  useRun,
  useSupervisor,
} from "./supervisorHooks.ts";

/** 列太多就不是简报了，更早的在全部跟进项里。 */
const listLimit = 20;

/** Supervisor 结束、还没被撤回的。 */
const isSettled = (item: FollowUp) => {
  const last = item.decisions?.at(-1);
  return last?.kind === "complete" && !last.outcome;
};

export function BriefView({
  actions,
  notices,
}: {
  readonly actions: ReactNode;
  readonly notices: ReactNode;
}) {
  const { store } = useSupervisor();
  const { items, since, loadError } = useStore(store);
  const need = items.filter(needsYou).sort(byUrgency);
  const decided = items
    .flatMap((item) =>
      (item.decisions ?? [])
        .filter(({ at }) => at > since)
        .map((decision) => ({ item, decision })),
    )
    .sort((a, b) => b.decision.at - a.decision.at)
    .slice(0, listLimit);
  const done = items
    .filter(
      (item) =>
        item.outcome === "completed" &&
        !isSettled(item) &&
        endedAt(item) > since,
    )
    .sort((a, b) => endedAt(b) - endedAt(a))
    .slice(0, listLimit);
  const active = items
    .filter((item) => groupOf(item) === "active")
    .sort(byUrgency);
  const isEmpty =
    !need.length && !decided.length && !done.length && !active.length;
  return (
    <section
      aria-label="简报"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <PageHeader
        className="shrink-0 px-6 pt-5 pb-4"
        title="简报"
        actions={actions}
      />
      {notices}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        {isEmpty && !loadError && (
          <EmptyState
            icon={<CheckIcon />}
            title="没有要你处理的事"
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
        <Group label="需要你" count={need.length}>
          {need.map((item) => (
            <FollowUpCard key={item.id} item={item} />
          ))}
        </Group>
        <Group label="在进行" count={active.length}>
          {active.map((item) => (
            <ActiveRow key={item.id} item={item} />
          ))}
        </Group>
        <Group label="替你定了" count={decided.length}>
          {decided.map(({ item, decision }) => (
            <DecisionRow key={decision.id} item={item} decision={decision} />
          ))}
        </Group>
        <Group label="做完了" count={done.length}>
          {done.map((item) => (
            <FollowUpCard key={item.id} item={item} />
          ))}
        </Group>
      </div>
    </section>
  );
}

function Group({
  label,
  count,
  children,
}: {
  readonly label: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  if (!count) return null;
  return (
    <section aria-label={label} className="mt-5 first:mt-0">
      <div className="mb-2">
        <GroupTitle label={label} count={count} />
      </div>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}

/** 在进行的一件：状态、标题、项目、跑了多久；点开看详情。 */
function ActiveRow({ item }: { readonly item: FollowUp }) {
  const { store } = useSupervisor();
  return (
    <li
      data-follow-up={item.id}
      className="flex min-h-9 items-center gap-2 rounded-popover border border-line bg-surface px-3.5 py-1 transition-[border-color] hover:border-line-strong"
    >
      <StatusMark item={item} />
      <NavigationRow
        layout="compound"
        onClick={() => store.setState({ detail: item.id })}
        className="min-w-0 flex-1 !py-1 text-ui-base leading-snug text-ink"
      >
        <span className="truncate">{item.title}</span>
      </NavigationRow>
      {item.project && <ProjectTag path={item.project} />}
      <BusyNote item={item} />
    </li>
  );
}

/** 一个替人做的决定：结论、依据，能撤回或纠正。 */
function DecisionRow({
  item,
  decision,
}: {
  readonly item: FollowUp;
  readonly decision: Decision;
}) {
  const { store, engine } = useSupervisor();
  const run = useRun();
  const isReadonly = useIsReadonly();
  const [isCorrecting, setCorrecting] = useState(false);
  const open = () => store.setState({ detail: item.id });
  const isComplete = decision.kind === "complete";
  const canWithdraw =
    isComplete &&
    !decision.outcome &&
    item.outcome === "completed" &&
    item.decisions?.at(-1)?.id === decision.id;
  const canCorrect =
    !isComplete && !decision.outcome && item.outcome !== "dropped";
  const action = (label: string, onClick: () => void) => (
    <ActionButton
      tone="secondary"
      size="compact"
      type="button"
      disabled={isReadonly}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
    >
      {label}
    </ActionButton>
  );
  return (
    <li
      data-decision={decision.id}
      onClick={open}
      className="flex cursor-pointer flex-col gap-1 rounded-popover border border-line bg-surface px-3.5 py-2 transition-[border-color] hover:border-line-strong"
    >
      <div className="flex min-h-7 items-center gap-2">
        <span className="flex shrink-0">
          <Badge tone="neutral" compact>
            {isComplete ? "结束了" : "替你回答"}
          </Badge>
        </span>
        <NavigationRow
          layout="compound"
          onClick={(event) => {
            event.stopPropagation();
            open();
          }}
          className="min-w-0 flex-1 !py-1 text-ui-base leading-snug font-medium text-ink"
        >
          <span className="truncate">{item.title}</span>
        </NavigationRow>
        <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {timeText(decision.at)}
        </span>
        {decision.outcome ? (
          <span className="shrink-0 text-ui-sm text-ink-mute">
            {decision.outcome === "withdrawn" ? "已撤回" : "已纠正"}
          </span>
        ) : canWithdraw ? (
          action(
            "撤回",
            () =>
              void run(engine.withdraw(item.id, decision.id)).then((isDone) => {
                // 回到需要你，接着写还差什么。
                if (isDone) store.setState({ replying: item.id });
              }),
          )
        ) : (
          canCorrect &&
          !isCorrecting &&
          action("纠正", () => setCorrecting(true))
        )}
      </div>
      <p className="line-clamp-3 text-ui-caption leading-snug text-ink [overflow-wrap:anywhere]">
        {decision.text}
      </p>
      <p className="line-clamp-2 text-ui-sm text-ink-mute [overflow-wrap:anywhere]">
        依据：{decision.basis}
      </p>
      {decision.category && (
        <RuleLink item={item} category={decision.category} isAsk />
      )}
      {isCorrecting && (
        <div className="mt-1">
          <MessageForm
            draft={`correct:${decision.id}`}
            label="纠正"
            placeholder="正确的回答"
            onSend={(text) => engine.correct(item.id, decision.id, text)}
            onSent={() => setCorrecting(false)}
            onClose={() => setCorrecting(false)}
          />
        </div>
      )}
    </li>
  );
}
