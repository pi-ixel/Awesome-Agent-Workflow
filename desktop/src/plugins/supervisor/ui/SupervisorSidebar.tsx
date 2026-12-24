/** Supervisor 侧栏：主对话在最上面，下面是按要不要用户处理分组的事项。 */
import { useState } from "react";
import { useStore } from "zustand";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import { Spinner, StatusDot } from "../../../shared/ui/controls.tsx";
import {
  ActivityIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  SettingsIcon,
} from "../../../shared/ui/icons.tsx";
import {
  groupLabels,
  groups,
  statusOf,
  type Matter,
} from "../matters/model.ts";
import { mainThread } from "../threads/threads.ts";
import { hasNotice, isUnread } from "./notice.ts";
import { MatterMark } from "./parts.tsx";
import {
  useAsking,
  useIsThinking,
  useSchedules,
  useSupervisor,
} from "./supervisorHooks.ts";
import type { SupervisorPage } from "./view.ts";

export function SupervisorSidebar() {
  const { view, matters, threads, openThread } = useSupervisor();
  const hasReply = useStore(threads.store, (state) =>
    isUnread(state, mainThread),
  );
  const { page, threadId } = useStore(view);
  const { items, endedTotal } = useStore(matters.store);
  const isTalking = useIsThinking(mainThread);
  const asking = useAsking();
  const unread = useSchedules().runs.filter((run) => run.unread).length;
  const goTo = (next: SupervisorPage) =>
    view.setState({ page: next, error: "", recordsOf: null });
  const pages = [
    {
      page: "schedules",
      label: "定时任务",
      Icon: ClockIcon,
      hasNew: unread > 0,
    },
    { page: "records", label: "记录", Icon: ActivityIcon, hasNew: false },
    { page: "settings", label: "设置", Icon: SettingsIcon, hasNew: false },
  ] as const;
  return (
    <section
      aria-label="Supervisor"
      className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2"
    >
      <NavigationRow
        aria-current={(page === "chat" && threadId === mainThread) || undefined}
        className="shrink-0"
        onClick={() => openThread(mainThread)}
      >
        <BotIcon className="ui-icon-16 shrink-0 text-ink-soft" />
        <SidebarItemTitle>
          <span className={hasReply ? "font-semibold" : ""}>主对话</span>
        </SidebarItemTitle>
        {asking.includes(mainThread) ? (
          <span role="status" aria-label="等你允许" data-hint="等你允许">
            <StatusDot tone="warn" />
          </span>
        ) : isTalking ? (
          <Spinner className="ui-icon-12 text-ink-mute" />
        ) : (
          hasReply && (
            <span role="status" aria-label="有新回复" data-hint="有新回复">
              <StatusDot tone="info" />
            </span>
          )
        )}
      </NavigationRow>
      <nav aria-label="事项" className="min-h-0 flex-1 overflow-y-auto">
        {groups.map((group) => {
          const list = items.filter(
            (matter) =>
              (asking.includes(matter.id) ? "waiting" : statusOf(matter)) ===
              group,
          );
          return list.length ? (
            <MatterGroup
              key={group}
              label={groupLabels[group]}
              count={group === "ended" ? endedTotal : list.length}
              list={list}
              isFolded={group === "ended"}
              onMore={
                group === "ended" && endedTotal > list.length
                  ? () => void matters.loadEnded()
                  : undefined
              }
            />
          ) : null;
        })}
      </nav>
      <nav aria-label="其他" className="shrink-0 border-t border-line pt-2">
        <ul>
          {pages.map(({ page: next, label, Icon, hasNew }) => (
            <li key={next}>
              <NavigationRow
                aria-current={page === next || undefined}
                onClick={() => goTo(next)}
              >
                <Icon className="ui-icon-16 shrink-0 text-ink-soft" />
                <SidebarItemTitle>{label}</SidebarItemTitle>
                {hasNew && (
                  <span
                    role="img"
                    aria-label={`${unread} 个新结果`}
                    data-hint={`${unread} 个新结果`}
                    className="size-1.5 shrink-0 rounded-pill bg-brand"
                  />
                )}
              </NavigationRow>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}

function MatterGroup({
  label,
  count,
  list,
  isFolded,
  onMore,
}: {
  readonly label: string;
  readonly count: number;
  readonly list: readonly Matter[];
  readonly isFolded: boolean;
  readonly onMore?: (() => void) | undefined;
}) {
  const [isOpen, setOpen] = useState(!isFolded);
  return (
    <section aria-label={label} className="mb-2">
      <NavigationRow
        layout="tree"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
      >
        {isOpen ? (
          <ChevronDownIcon className="ui-icon-12 shrink-0 text-ink-mute" />
        ) : (
          <ChevronRightIcon className="ui-icon-12 shrink-0 text-ink-mute" />
        )}
        <span className="min-w-0 flex-1 truncate text-ui-sm text-ink-mute">
          {label}
        </span>
        <span className="shrink-0 text-ui-sm text-ink-mute tabular-nums">
          {count}
        </span>
      </NavigationRow>
      {isOpen && (
        <ul>
          {list.map((matter) => (
            <MatterRow key={matter.id} matter={matter} />
          ))}
          {onMore && (
            <li>
              <NavigationRow onClick={onMore}>
                <span className="pl-1 text-ui-sm text-ink-mute">更早的</span>
              </NavigationRow>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function MatterRow({ matter }: { readonly matter: Matter }) {
  const { view, threads, openMatter } = useSupervisor();
  const isLit = useStore(threads.store, (state) => hasNotice(state, matter));
  const isCurrent = useStore(
    view,
    ({ page, threadId }) => page === "chat" && threadId === matter.id,
  );
  const isHighlighted = useStore(
    view,
    ({ highlighted }) => highlighted === matter.id,
  );
  return (
    <li>
      <NavigationRow
        aria-current={isCurrent || undefined}
        className={isHighlighted ? "bg-info-bg" : ""}
        onClick={() => openMatter(matter.id)}
      >
        <MatterMark matter={matter} hasText={false} />
        <SidebarItemTitle hint={matter.title}>
          <span className={isLit ? "font-semibold" : ""}>{matter.title}</span>
        </SidebarItemTitle>
      </NavigationRow>
    </li>
  );
}
