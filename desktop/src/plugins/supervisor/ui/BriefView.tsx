/**
 * 简报：看主对话时在右边。一屏里看全两件事：什么在等用户、现在在做什么。
 * 等用户的一件一行，点开就地处理；在做的写明谁在做哪一步。
 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { CheckIcon, PanelRightCloseIcon } from "../../../shared/ui/icons.tsx";
import {
  isProven,
  statusOf,
  statusText,
  type Matter,
  type WaitingKind,
} from "../matters/model.ts";
import { PendingPermissions } from "./LedgerView.tsx";
import { WaitingBody } from "./MatterView.tsx";
import { iconClass, MarkdownLine, SectionTitle } from "./parts.tsx";
import { SupervisorLine, WorkLine } from "./Progress.tsx";
import {
  timeText,
  useAsking,
  useIsThinking,
  useSupervisor,
} from "./supervisorHooks.ts";

export function BriefView() {
  const { view, matters, ledger } = useSupervisor();
  const asking = useAsking();
  const { items, isLoaded } = useStore(matters.store);
  const hasPending = useStore(ledger.store, ({ permissions }) =>
    permissions.some(({ status }) => status === "pending"),
  );
  // 起点在打开时定下：看着的时候不因为又看了一眼就少掉。
  const [since] = useState(() => view.getState().seenAt);
  useEffect(() => {
    const openedAt = Date.now();
    return () => view.setState({ seenAt: openedAt });
  }, [view]);
  const of = (...wanted: readonly ReturnType<typeof statusOf>[]) =>
    items.filter((matter) => wanted.includes(statusOf(matter)));
  const isAsking = ({ id }: Matter) => asking.includes(id);
  const asked = items.filter(isAsking);
  const rest = (list: readonly Matter[]) =>
    list.filter((matter) => !isAsking(matter));
  // 回过话、知道了的排在后面。
  const waiting = rest(of("waiting")).sort(
    (a, b) => Number(!!a.waiting?.isHeard) - Number(!!b.waiting?.isHeard),
  );
  const moving = rest(of("active"));
  const talking = rest(of("discussing", "idea"));
  const done = of("ended").filter(
    (matter) => matter.outcome === "completed" && matter.updatedAt > since,
  );
  const isEmpty =
    !hasPending &&
    !asked.length &&
    !waiting.length &&
    !moving.length &&
    !talking.length &&
    !done.length;
  return (
    <section
      aria-label="简报"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex min-h-11 shrink-0 items-center gap-0.5 border-b border-line px-4 py-1.5">
        <h2 className="mr-auto text-ui-caption font-medium text-ink-soft">
          简报
        </h2>
        <IconButton
          iconSize="compact"
          aria-label="收起"
          data-hint="收起"
          className={iconClass}
          onClick={() => view.setState({ isPanelOpen: false })}
        >
          <PanelRightCloseIcon className="ui-icon-14" />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-4 pb-6">
        <PendingPermissions />
        {isEmpty && (
          <EmptyState
            icon={<CheckIcon />}
            title="手上没有事"
            description="想到什么要做的，在左边说一声"
            className="pt-16"
          />
        )}
        {asked.length + waiting.length > 0 && (
          <WaitingList
            key={isLoaded ? "loaded" : "loading"}
            asked={asked}
            waiting={waiting}
          />
        )}
        {moving.length > 0 && (
          <section aria-label="推进中">
            <SectionTitle label="推进中" count={moving.length} />
            <ul className="divide-y divide-line">
              {moving.map((matter) => (
                <li key={matter.id}>
                  <MovingLine matter={matter} />
                </li>
              ))}
            </ul>
          </section>
        )}
        <MatterList label="商量中" list={talking} />
        <MatterList label="上次之后做完的" list={done} />
      </div>
    </section>
  );
}

/** 等用户的，一件一行；点开就地处理。 */
function WaitingList({
  asked,
  waiting,
}: {
  /** Supervisor 回复到一半，停在等用户允许的地方。 */
  readonly asked: readonly Matter[];
  readonly waiting: readonly Matter[];
}) {
  const { openMatter } = useSupervisor();
  // 打开时先展开最要紧的一件。处理完不自动展开下一件，免得连点两下点到别的。
  const [openId, setOpenId] = useState(
    () => waiting.find((matter) => !matter.waiting?.isHeard)?.id ?? "",
  );
  return (
    <section aria-label="等你">
      <SectionTitle label="等你" count={asked.length + waiting.length} />
      <ul className="divide-y divide-line">
        {asked.map((matter) => (
          <li key={matter.id}>
            <WaitingLine
              title={matter.title}
              tag="审批"
              isLit
              onClick={() => openMatter(matter.id)}
            />
          </li>
        ))}
        {waiting.map((matter) => (
          <li key={matter.id}>
            <WaitingLine
              title={matter.title}
              tag={waitingTags[matter.waiting!.kind]}
              isLit={!matter.waiting!.isHeard}
              isOpen={openId === matter.id}
              onClick={() => setOpenId(openId === matter.id ? "" : matter.id)}
            />
            {openId === matter.id && (
              <section
                aria-label={matter.title}
                className="flex flex-col gap-2 pb-3"
              >
                <WaitingBody matter={matter} isBrief />
              </section>
            )}
            {/* 一边等他，一边还有会话在做。 */}
            {runningOf(matter).map((work) => (
              <div key={work.id} className="pb-2">
                <WorkLine work={work} />
              </div>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

const runningOf = ({ works }: Matter) =>
  works.filter(({ status }) => status === "running");

/** 要用户做什么，两个字。 */
const waitingTags: Readonly<Record<WaitingKind, string>> = {
  start: "开始",
  question: "回答",
  review: "验收",
  session: "审批",
  stopped: "停下了",
  failed: "出错",
  limit: "接着看",
};

function WaitingLine({
  title,
  tag,
  isLit,
  isOpen,
  onClick,
}: {
  readonly title: string;
  readonly tag: string;
  /** 还没回过话的才用醒目的颜色。 */
  readonly isLit: boolean;
  readonly isOpen?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <NavigationRow
      layout="compound"
      aria-expanded={isOpen}
      className="w-full items-baseline gap-2 py-2"
      onClick={onClick}
    >
      <span
        className={`min-w-0 flex-1 text-ui-caption text-ink ${isOpen ? "font-medium [overflow-wrap:anywhere]" : "truncate"}`}
      >
        {title}
      </span>
      <span
        className={`shrink-0 text-ui-sm ${isLit ? "text-warn-ink" : "text-ink-mute"}`}
      >
        {tag}
      </span>
    </NavigationRow>
  );
}

/** 一件在推进的事：做到几条，下面写谁在做哪一步。 */
function MovingLine({ matter }: { readonly matter: Matter }) {
  const { openMatter } = useSupervisor();
  const isThinking = useIsThinking(matter.id);
  const running = runningOf(matter);
  const { criteria } = matter;
  return (
    <NavigationRow
      layout="compound"
      className="w-full flex-col gap-1 py-2"
      onClick={() => openMatter(matter.id)}
    >
      <span className="flex w-full items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-ink">
          {matter.title}
        </span>
        {criteria.length > 0 && (
          <span
            className="shrink-0 text-ui-sm text-ink-mute tabular-nums"
            data-hint="做到的标准"
          >
            {criteria.filter(isProven).length}/{criteria.length}
          </span>
        )}
      </span>
      {isThinking && <SupervisorLine matterId={matter.id} />}
      {running.map((work) => (
        <WorkLine key={work.id} work={work} />
      ))}
      {!isThinking && !running.length && (
        <span className="text-ui-sm text-ink-mute">{statusText(matter)}</span>
      )}
    </NavigationRow>
  );
}

function MatterList({
  label,
  list,
}: {
  readonly label: string;
  readonly list: readonly Matter[];
}) {
  if (!list.length) return null;
  return (
    <section aria-label={label}>
      <SectionTitle label={label} count={list.length} />
      <ul className="divide-y divide-line">
        {list.map((matter) => (
          <li key={matter.id}>
            <MatterLine matter={matter} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function MatterLine({ matter }: { readonly matter: Matter }) {
  const { openMatter } = useSupervisor();
  const latest = matter.outcome
    ? matter.result
    : (matter.trace.at(-1)?.text ?? "");
  return (
    <NavigationRow
      layout="compound"
      className="w-full flex-col gap-0.5 py-2"
      onClick={() => openMatter(matter.id)}
    >
      <span className="flex w-full items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-ink">
          {matter.title}
        </span>
        <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {timeText(matter.updatedAt)}
        </span>
      </span>
      {latest && (
        <span className="line-clamp-2 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
          <MarkdownLine text={latest} />
        </span>
      )}
    </NavigationRow>
  );
}
