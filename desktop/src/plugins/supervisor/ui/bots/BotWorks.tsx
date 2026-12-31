/** 一个 Bot 的工作：靠不靠得住、缺什么，手上有哪些、从哪来；做完的收在下面。 */
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { Callout } from "../../../../shared/ui/Callout.tsx";
import { EmptyState } from "../../../../shared/ui/EmptyState.tsx";
import { NavigationRow } from "../../../../shared/ui/NavigationRow.tsx";
import { Spinner } from "../../../../shared/ui/controls.tsx";
import {
  CheckIcon,
  ClockIcon,
  FlagIcon,
  MessageCircleIcon,
  TaskListIcon,
  XIcon,
} from "../../../../shared/ui/icons.tsx";
import type { TaskRun } from "../../../scheduledTasks/service.ts";
import type { Bot } from "../../bots/model.ts";
import { isOpen, type Matter } from "../../matters/model.ts";
import { ProgressRing, useMatterStatus, withName } from "../parts.tsx";
import {
  timeText,
  useBot,
  useSchedules,
  useSupervisor,
} from "../supervisorHooks.ts";
import { BotHeader } from "./BotHeader.tsx";
import { BotGaps, BotRecord } from "./BotStanding.tsx";

/** 已完成的先列这么多。 */
const endedLimit = 50;

type Item =
  | { readonly kind: "matter"; readonly at: number; readonly matter: Matter }
  | {
      readonly kind: "run";
      readonly at: number;
      readonly run: TaskRun;
      readonly name: string;
    };

const isRunning = ({ status }: TaskRun) =>
  status === "running" || status === "waiting";

export function BotWorks() {
  const { view } = useSupervisor();
  const botId = useStore(view, (state) => state.botId);
  const error = useStore(view, (state) => state.error);
  const bot = useBot(botId);
  const { active, ended } = useItems(bot);
  return (
    <section
      aria-label={withName("", bot.name, "的工作")}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-base"
    >
      <BotHeader bot={bot} tab="works" />
      {error && (
        <Callout
          tone="danger"
          title={error}
          className="mx-6 mt-3 shrink-0"
          onDismiss={() => view.setState({ error: "" })}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          <div className="-mb-6 empty:hidden">
            <BotRecord bot={bot} />
            <BotGaps bot={bot} />
          </div>
          {!active.length && !ended.length && (
            <EmptyState
              icon={<TaskListIcon />}
              title="还没有工作"
              className="pt-24"
            />
          )}
          <Group title="进行中" items={active} />
          <Group title="已完成" items={ended} />
        </div>
      </div>
    </section>
  );
}

/** 归它的事项，和到点自己做的那几次。 */
function useItems({ id }: Bot) {
  const { matters } = useSupervisor();
  const all = useStore(matters.store, (state) => state.items);
  const { tasks, runs } = useSchedules(id);
  const items: readonly Item[] = [
    ...all
      .filter(({ owner }) => owner === id)
      .map((matter) => ({
        kind: "matter" as const,
        at: matter.updatedAt,
        matter,
      })),
    ...runs.map((run) => ({
      kind: "run" as const,
      at: run.at,
      run,
      name: tasks.find((task) => task.id === run.taskId)?.name ?? "定时任务",
    })),
  ].sort((a, b) => b.at - a.at);
  const isActive = (item: Item) =>
    item.kind === "matter" ? isOpen(item.matter) : isRunning(item.run);
  return {
    active: items.filter(isActive),
    ended: items.filter((item) => !isActive(item)).slice(0, endedLimit),
  };
}

function Group({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly Item[];
}) {
  if (!items.length) return null;
  return (
    <section aria-label={title}>
      <h3 className="mb-1 text-ui-base font-semibold text-ink">
        {title}{" "}
        <span className="font-normal text-ink-mute tabular-nums">
          {items.length}
        </span>
      </h3>
      <ul>
        {items.map((item) =>
          item.kind === "matter" ? (
            <MatterItem key={item.matter.id} matter={item.matter} />
          ) : (
            <RunItem key={item.run.id} run={item.run} name={item.name} />
          ),
        )}
      </ul>
    </section>
  );
}

function ItemRow({
  mark,
  title,
  from,
  note,
  isLit = false,
  at,
  onOpen,
}: {
  readonly mark: ReactNode;
  readonly title: string;
  readonly from: ReactNode;
  readonly note: string;
  readonly isLit?: boolean;
  readonly at: number;
  readonly onOpen: () => void;
}) {
  return (
    <li className="grid min-h-11 grid-cols-[minmax(0,1fr)_minmax(0,9rem)_minmax(0,8rem)_auto] items-center gap-3 border-t border-line text-ui-base first:border-t-0">
      <NavigationRow
        layout="compound"
        className="min-h-10 items-center gap-3 text-ink"
        onClick={onOpen}
      >
        <span className="flex w-4 shrink-0 justify-center text-ink-mute">
          {mark}
        </span>
        <span className="min-w-0 truncate">{title}</span>
      </NavigationRow>
      <span className="flex min-w-0 text-ui-sm text-ink-mute">{from}</span>
      <span
        className={`truncate text-ui-sm ${isLit ? "text-warn-ink" : "text-ink-mute"}`}
      >
        {note}
      </span>
      <span className="text-right text-ui-sm text-ink-mute tabular-nums">
        {timeText(at)}
      </span>
    </li>
  );
}

function MatterItem({ matter }: { readonly matter: Matter }) {
  const { openMatter } = useSupervisor();
  const { part, isLit, text } = useMatterStatus(matter);
  return (
    <ItemRow
      mark={<ProgressRing part={part} isLit={isLit} label={text} />}
      title={matter.title}
      from={<MatterFrom matter={matter} />}
      note={text}
      isLit={isLit}
      at={matter.updatedAt}
      onOpen={() => openMatter(matter.id)}
    />
  );
}

/** 活从哪来：Supervisor 交的写明是哪件事，点了过去。 */
export function MatterFrom({ matter }: { readonly matter: Matter }) {
  const { matters, openMatter } = useSupervisor();
  const parentId = matter.parent?.matterId ?? matter.follows;
  const parent = useStore(matters.store, ({ items }) =>
    items.find(({ id }) => id === parentId),
  );
  if (parent)
    return (
      <NavigationRow
        layout="compound"
        data-hint={`来自：${parent.title}`}
        className="items-center gap-1.5 hover:text-ink"
        onClick={() => openMatter(parent.id)}
      >
        <FlagIcon className="ui-icon-12 shrink-0" />
        <span className="min-w-0 truncate">{parent.title}</span>
      </NavigationRow>
    );
  const { kind } = matter.origin;
  const Icon = kind === "schedule" ? ClockIcon : MessageCircleIcon;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="ui-icon-12 shrink-0" />
      <span className="truncate">
        {kind === "schedule"
          ? "定时任务"
          : kind === "found"
            ? "它发现的"
            : "你交代的"}
      </span>
    </span>
  );
}

const runNotes: Readonly<Record<TaskRun["status"], string>> = {
  running: "正在运行",
  waiting: "待授权",
  success: "已完成",
  failed: "没做成",
  missed: "错过了",
  skipped: "跳过了",
  interrupted: "中断了",
};

function RunItem({
  run,
  name,
}: {
  readonly run: TaskRun;
  readonly name: string;
}) {
  const { place } = useSupervisor();
  const isDone = run.status === "success";
  return (
    <ItemRow
      mark={
        run.status === "running" ? (
          <Spinner className="ui-icon-14" />
        ) : isDone ? (
          <CheckIcon className="ui-icon-14 text-ok-ink" />
        ) : (
          <XIcon className="ui-icon-14" />
        )
      }
      title={name}
      from={
        <span className="flex min-w-0 items-center gap-1.5">
          <ClockIcon className="ui-icon-12 shrink-0" />
          定时任务
        </span>
      }
      note={runNotes[run.status]}
      isLit={run.status === "waiting"}
      at={run.at}
      onOpen={() => void place.openRun(run.id)}
    />
  );
}
