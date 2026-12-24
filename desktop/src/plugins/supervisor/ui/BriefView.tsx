/** 简报：看主对话时在右边。按记录拼出，先写要用户处理的，再写在推进的和上次之后做完的。 */
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { CheckIcon, PanelRightCloseIcon } from "../../../shared/ui/icons.tsx";
import { isProven, statusOf, type Matter } from "../matters/model.ts";
import { PendingPermissions } from "./LedgerView.tsx";
import { WaitingCard } from "./MatterView.tsx";
import { iconClass, MarkdownLine, MatterMark, SectionTitle } from "./parts.tsx";
import { timeText, useAsking, useSupervisor } from "./supervisorHooks.ts";

export function BriefView() {
  const { view, matters, ledger } = useSupervisor();
  const asking = useAsking();
  const { items } = useStore(matters.store);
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
          <section aria-label="等你">
            <SectionTitle label="等你" count={asked.length + waiting.length} />
            <div className="flex flex-col gap-2">
              {asked.map((matter) => (
                <MatterLine key={matter.id} matter={matter} />
              ))}
              {waiting.map((matter) => (
                <WaitingCard key={matter.id} matter={matter} isBrief />
              ))}
            </div>
          </section>
        )}
        <MatterList label="推进中" list={moving} />
        <MatterList label="商量中" list={talking} />
        <MatterList label="上次之后做完的" list={done} />
      </div>
    </section>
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
      <ul className="flex flex-col gap-1">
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
  const done = matter.criteria.filter(isProven).length;
  const latest = matter.outcome
    ? matter.result
    : (matter.trace.at(-1)?.text ?? "");
  return (
    <NavigationRow
      layout="choice"
      className="-mx-2 flex-col !items-stretch !gap-0.5 !py-1.5"
      onClick={() => openMatter(matter.id)}
    >
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-ui-caption font-medium text-ink">
          {matter.title}
        </span>
        {!matter.outcome && matter.criteria.length > 0 && matter.approved && (
          <span
            className="shrink-0 text-ui-sm text-ink-mute tabular-nums"
            data-hint="做到的标准"
          >
            {done}/{matter.criteria.length}
          </span>
        )}
        {matter.outcome ? (
          <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
            {timeText(matter.updatedAt)}
          </span>
        ) : (
          <MatterMark matter={matter} />
        )}
      </span>
      {latest && (
        <span className="line-clamp-2 text-ui-sm text-ink-soft [overflow-wrap:anywhere]">
          <MarkdownLine text={latest} />
        </span>
      )}
    </NavigationRow>
  );
}
