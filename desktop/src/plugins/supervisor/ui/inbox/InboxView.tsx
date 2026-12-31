/**
 * 汇报箱：Supervisor 和所有 Bot 共用一个，等用户处理的都在这里，不挤进主对话。
 * 先展开第一件，处理完接着展开下一件，其余只留要他定的那句话。
 * 按谁、类型、项目、时间筛；处理过的收成一行，也能翻回去看。
 */
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { IconButton } from "../../../../shared/ui/IconButton.tsx";
import { SegmentedControl } from "../../../../shared/ui/controls/SegmentedControl.tsx";
import {
  ActionButton,
  Listbox,
  MultiListbox,
} from "../../../../shared/ui/controls.tsx";
import { MessageCircleIcon, XIcon } from "../../../../shared/ui/icons.tsx";
import { mainBot } from "../../bots/model.ts";
import { mainThread } from "../../threads/threads.ts";
import { BotFace } from "../fox/BotFace.tsx";
import { iconClass } from "../parts.tsx";
import {
  useBot,
  useGo,
  useProjects,
  useSupervisor,
} from "../supervisorHooks.ts";
import {
  DoneRow,
  MatterAskCard,
  PermissionCard,
  ReportCard,
  type CardFold,
} from "./cards.tsx";
import {
  inboxKinds,
  isFiltering,
  kindLabels,
  matches,
  noFilter,
  startOfDay,
  useInboxItems,
  type InboxFilter,
  type InboxItem,
} from "./items.ts";

const spans = [
  { value: "", label: "全部时间" },
  { value: "0", label: "今天" },
  { value: "6", label: "近 7 天" },
  { value: "29", label: "近 30 天" },
] as const;
const kindOptions = inboxKinds.map((value) => ({
  value,
  label: kindLabels[value],
}));
const filterClass = "min-h-8 min-w-0! py-1 text-ui-sm";
const weekdays = "日一二三四五六";
const dayMs = 86_400_000;

function dayName(day: number): string {
  const today = startOfDay(Date.now());
  if (day === today) return "今天";
  if (day === startOfDay(today - dayMs / 2)) return "昨天";
  const date = new Date(day);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 周${weekdays[date.getDay()]}`;
}

export function InboxView() {
  const { view, ledger } = useSupervisor();
  const pageError = useStore(view, (state) => state.error);
  const hasMore = useStore(ledger.store, (state) => state.hasMore);
  const { open, done } = useInboxItems();
  const [isAll, setAll] = useState(false);
  const [filter, setFilter] = useState(noFilter);
  const change = (patch: Partial<InboxFilter>) =>
    setFilter((current) => ({ ...current, ...patch }));
  const all = isAll ? [...open, ...done] : open;
  const shown = all
    .filter((item) => matches(item, filter))
    .sort((a, b) => b.at - a.at);
  const foldOf = useFolds(shown);
  const days = [...new Set(shown.map(({ at }) => startOfDay(at)))];
  return (
    <section
      aria-label="汇报箱"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-base"
    >
      <header className="shrink-0 border-b border-line px-6 py-2">
        <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="shrink-0 text-ui-base font-semibold text-ink">
            汇报箱
          </h2>
          {(open.length > 0 || done.length > 0) && (
            <Filters
              filter={filter}
              items={[...open, ...done]}
              onChange={change}
              onClear={() => setFilter(noFilter)}
            />
          )}
          <div className="ml-auto">
            <SegmentedControl
              groupLabel="范围"
              value={isAll ? "all" : "open"}
              onChange={(value) => setAll(value === "all")}
              options={[
                {
                  value: "open",
                  label: open.length ? `未处理 ${open.length}` : "未处理",
                },
                { value: "all", label: "全部" },
              ]}
            />
          </div>
        </div>
      </header>
      {pageError && (
        <Callout
          tone="danger"
          title={pageError}
          className="mx-6 mt-4 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      {shown.length ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          <div className="mx-auto w-full max-w-5xl">
            {days.map((day) => (
              <section key={day} aria-label={dayName(day)}>
                <h3 className="sticky top-0 z-10 bg-base pt-4 pb-2 text-ui-sm text-ink-mute">
                  {dayName(day)}
                </h3>
                <div className="flex flex-col gap-3">
                  {shown
                    .filter(({ at }) => startOfDay(at) === day)
                    .map((item) => (
                      <Item key={item.id} item={item} fold={foldOf(item.id)} />
                    ))}
                </div>
              </section>
            ))}
            {isAll && hasMore && (
              <div className="mt-5 flex justify-center">
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() => void ledger.loadMore()}
                >
                  更早的
                </ActionButton>
              </div>
            )}
          </div>
        </div>
      ) : (
        <Empty
          isFiltered={isFiltering(filter)}
          onClear={() => setFilter(noFilter)}
        />
      )}
    </section>
  );
}

/**
 * 默认展开的只有一件。正在看的那件不因为来了新的就收起来，
 * 处理掉了才轮到它下面那件；他自己点开、收起过的照他的。
 */
function useFolds(shown: readonly InboxItem[]): (id: string) => CardFold {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [lead, setLead] = useState<{
    id: string;
    at: number;
    isNext: boolean;
  }>();
  const open = shown.filter(({ type }) => type !== "done");
  if (!open.some(({ id }) => id === lead?.id)) {
    const next = (lead && open.find(({ at }) => at <= lead.at)) ?? open[0];
    if (next?.id !== lead?.id)
      setLead(next && { id: next.id, at: next.at, isNext: lead !== undefined });
  }
  return (id) => {
    const isOpen = toggled.get(id) ?? id === lead?.id;
    return {
      isOpen,
      isNext: id === lead?.id && lead.isNext && !toggled.has(id),
      onToggle: () => setToggled((map) => new Map(map).set(id, !isOpen)),
    };
  };
}

function Item({
  item,
  fold,
}: {
  readonly item: InboxItem;
  readonly fold: CardFold;
}) {
  switch (item.type) {
    case "matter":
      return (
        <MatterAskCard matter={item.matter} botId={item.botId} fold={fold} />
      );
    case "permission":
      return (
        <PermissionCard item={item.permission} botId={item.botId} fold={fold} />
      );
    case "run":
      return (
        <ReportCard
          item={item.run}
          name={item.name}
          botId={item.botId}
          fold={fold}
        />
      );
    case "done":
      return <DoneRow item={item} />;
  }
}

/** 只有一种可选的筛选不列：还没建 Bot 时，不用问是谁的。 */
function Filters({
  filter,
  items,
  onChange,
  onClear,
}: {
  readonly filter: InboxFilter;
  readonly items: readonly InboxItem[];
  readonly onChange: (patch: Partial<InboxFilter>) => void;
  readonly onClear: () => void;
}) {
  const { bots } = useSupervisor();
  const projects = useProjects();
  const all = useStore(bots.store, (state) => state.bots);
  const people = useMemo(
    () =>
      all.map(({ id, name, look }) => ({
        value: id,
        label: name,
        icon: <BotFace look={look} size="tiny" />,
      })),
    [all],
  );
  const paths = [
    ...new Map(
      items.flatMap(({ project }) =>
        project ? [[projects.name(project), project] as const] : [],
      ),
    ),
  ].map(([label, value]) => ({ value, label }));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {people.length > 1 && (
        <MultiListbox
          label="谁的"
          values={filter.who}
          onChange={(who) => onChange({ who })}
          emptyLabel="全部 Bot"
          unit="个 Bot"
          className={filterClass}
          options={people}
        />
      )}
      <MultiListbox
        label="类型"
        values={filter.what}
        onChange={(what) => onChange({ what })}
        emptyLabel="全部类型"
        unit="种类型"
        className={filterClass}
        options={kindOptions}
      />
      {(paths.length > 1 || filter.project) && (
        <Listbox
          label="项目"
          value={filter.project}
          onChange={(project) => onChange({ project })}
          className={filterClass}
          options={[{ value: "", label: "全部项目" }, ...paths]}
        />
      )}
      <Listbox
        label="时间"
        value={filter.days}
        onChange={(days) => onChange({ days })}
        className={filterClass}
        options={spans}
      />
      {isFiltering(filter) && (
        <IconButton
          iconSize="compact"
          aria-label="清除筛选"
          data-hint="清除筛选"
          className={iconClass}
          onClick={onClear}
        >
          <XIcon className="ui-icon-14" />
        </IconButton>
      )}
    </div>
  );
}

function Empty({
  isFiltered,
  onClear,
}: {
  readonly isFiltered: boolean;
  readonly onClear: () => void;
}) {
  const go = useGo();
  const main = useBot(mainBot);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <BotFace look={main.look} size="settings" />
      <p className="text-ui-base font-semibold text-ink">
        {isFiltered ? "没有符合条件的" : "都处理完了"}
      </p>
      {isFiltered ? (
        <ActionButton tone="secondary" size="compact" onClick={onClear}>
          清除筛选
        </ActionButton>
      ) : (
        <ActionButton
          tone="secondary"
          size="compact"
          leadingIcon={<MessageCircleIcon className="ui-icon-14" />}
          onClick={() => go.thread(mainThread)}
        >
          去主对话
        </ActionButton>
      )}
    </div>
  );
}
