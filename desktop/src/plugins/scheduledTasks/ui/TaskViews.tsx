import { useEffect, useState, type ReactNode } from "react";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { TriggerLogLine, TriggerRow } from "../../../contracts/taskTriggers/types.ts";
import { Callout } from "../../../shared/ui/Callout.tsx";
import { ConfirmIconAction } from "../../../shared/ui/ConfirmIconAction.tsx";
import { ActionButton, Spinner, StatusDot, ToggleSwitch } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActivityIcon, CheckIcon, ClockIcon, HandIcon, PencilIcon, PlayIcon, PlusIcon, RefreshIcon, SparklesIcon, TrashIcon, XIcon,
} from "../../../shared/ui/icons.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { SidebarCreateButton } from "../../../shared/ui/SidebarCreateButton.tsx";
import { SidebarItemTitle } from "../../../shared/ui/SidebarItemTitle.tsx";
import { composerFieldClass } from "../../../shared/ui/inputStyles.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import type { AgentsService } from "../../agents/service.ts";
import type { ProjectService } from "../../project/service.ts";
import type { ListenerState } from "../events/listener.ts";
import type { AssistantState } from "../events/scriptAssistant.ts";
import type { EventTasks } from "../events/service.ts";
import { isEventTrigger, isValidTrigger, mechanism, minutesOf } from "../events/trigger.ts";
import { scheduleText, type TaskTrigger } from "../scheduler/schedule.ts";
import type { RunStatus, ScheduledTask, Scheduler, TaskRun } from "../scheduler/state.ts";
import type { TaskExecutor } from "../service.ts";
import { TaskEditor } from "./TaskEditor.tsx";
import { LogPanel, ScriptPanel } from "./TaskPanels.tsx";
import { formatDuration, formatTime, statusLabel, taskStatusText } from "./taskText.ts";
import { EventFields, ScheduleFields, TriggerRows } from "./TriggerFields.tsx";
import { modeOf } from "./triggerModes.ts";

const historyPage = 30;

/** 交给执行者的任务，执行者不在时不显示（例如实验性功能关闭了）。 */
const isShown = (task: ScheduledTask, executors: readonly string[]) =>
  !task.executor || executors.includes(task.executor);

/** 没有原生宿主时没有监听和写脚本，读到的都是空。 */
const idleListener = createStore<ListenerState>(() => ({ statuses: {}, held: {}, error: "" }));
const idleAssistant = createStore<AssistantState>(() => ({ session: null, writing: null, isWaiting: false, error: "" }));

const useListener = (events: EventTasks | undefined, id: string) =>
  useStore(events?.listener.store ?? idleListener, useShallow((state) => ({ status: state.statuses[id], held: state.held[id] })));

function SidebarMark({ task, events, scheduler }: { readonly task: ScheduledTask; readonly events?: EventTasks; readonly scheduler: Scheduler }) {
  const { status, held } = useListener(events, task.id);
  const isWriting = useStore(events?.assistant.store ?? idleAssistant, (state) => state.writing === task.id);
  const isAsking = useStore(events?.assistant.store ?? idleAssistant, (state) => state.isWaiting && state.session?.taskId === task.id);
  const active = useStore(scheduler.store, (state) => state.runs.find((run) => run.taskId === task.id && (run.status === "running" || run.status === "waiting"))?.status);
  if (isAsking) return <StatusDot tone="warn" label="AI 写脚本时在等你确认" hint="AI 写脚本时在等你确认" />;
  if (active === "waiting") return <StatusDot tone="warn" label="有运行在等你确认" hint="有运行在等你确认" />;
  if (task.enabled && task.paused) return <StatusDot tone="warn" label={task.paused.text} hint={task.paused.text} />;
  if (task.enabled && held) return <StatusDot tone="warn" label={`积了 ${held} 条，等你决定`} hint={`积了 ${held} 条，等你决定`} />;
  if (task.enabled && status?.problem) return <StatusDot tone="danger" label={status.problem} hint={status.problem} />;
  return isWriting || active === "running" ? <Spinner className="ui-icon-14" /> : null;
}

export function TaskSidebar({ scheduler, events }: { readonly scheduler: Scheduler; readonly events?: EventTasks }) {
  const { tasks, selected, executors } = useStore(scheduler.store, useShallow(({ tasks, selected, executors }) => ({ tasks, selected, executors })));
  const visible = tasks.filter((task) => !task.deleted && isShown(task, executors));
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-2" aria-label="自动任务列表">
      <SidebarCreateButton label="新建任务" Icon={PlusIcon} onClick={() => scheduler.store.setState({ editing: null })} />
      {!visible.length && <p className="px-2 py-1 text-ui-sm text-ink-mute">还没有任务</p>}
      <ul className="min-h-0 overflow-y-auto">
        {visible.map((task) => (
          <li key={task.id}>
            <NavigationRow
              aria-current={selected === task.id || undefined}
              onClick={() => scheduler.store.setState({ selected: task.id })}
            >
              <SidebarItemTitle>{task.name}</SidebarItemTitle>
              <SidebarMark task={task} events={events} scheduler={scheduler} />
              <span className="shrink-0 text-ui-sm text-ink-mute">{!task.enabled ? "已停用" : task.paused ? "已暂停" : scheduleText(task.schedule)}</span>
            </NavigationRow>
          </li>
        ))}
      </ul>
      {tasks.some((task) => task.deleted) && (
        <ActionButton tone="secondary" type="button" className="min-h-8 px-3 text-ui-sm" onClick={() => scheduler.store.setState({ selected: "deleted" })}>已删除任务的记录</ActionButton>
      )}
    </section>
  );
}

interface WorkspaceProps {
  readonly executors: readonly TaskExecutor[];
  readonly scheduler: Scheduler;
  readonly project: ProjectService;
  readonly agents: AgentsService;
  readonly openRun: (run: TaskRun) => Promise<void>;
  readonly events?: EventTasks;
}

export function TaskWorkspace(props: WorkspaceProps) {
  const { scheduler, project, agents, executors, events } = props;
  const { tasks, error, selected, editing, executors: available } = useStore(scheduler.store, useShallow(
    ({ tasks, error, selected, editing, executors }) => ({ tasks, error, selected, editing, executors })));
  const task = tasks.find((item) => item.id === selected && !item.deleted && isShown(item, available));
  const listenError = useStore(events?.listener.store ?? idleListener, (state) => state.error);
  const problem = error || listenError;
  return (
    <section aria-label="自动任务" className="flex h-full min-h-0 flex-col">
      {problem ? <p role="alert" className="shrink-0 px-6 pt-4 text-ui-sm text-danger-ink">{problem}</p> : null}
      {task ? <TaskPage key={task.id} task={task} {...props} /> : selected === "deleted" ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl p-6">
            <PageHeader title="已删除任务的运行记录" className="mb-4" />
            <RunHistory {...props} taskIds={tasks.filter((item) => item.deleted).map(({ id }) => id)} />
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <ClockIcon className="ui-icon-32 text-ink-mute" />
          <h1 className="text-ui-xl font-semibold">自动任务</h1>
          <p className="text-ui-sm text-ink-mute">到了时间，或者外面发生了什么事，就让 Agent 去处理。</p>
          <ActionButton tone="primary" type="button" className="min-h-8 px-3 text-ui-sm" onClick={() => scheduler.store.setState({ editing: null })}>新建任务</ActionButton>
        </div>
      )}
      {editing !== undefined && (
        <TaskEditor
          key={`edit-${editing ?? ""}`}
          task={tasks.find((item) => item.id === editing)}
          scheduler={scheduler} project={project} agents={agents} executors={executors} events={events}
          onSaved={(id) => scheduler.store.setState({ selected: id })}
          onClose={() => scheduler.store.setState({ editing: undefined })}
        />
      )}
    </section>
  );
}

const card = "rounded-panel border border-line bg-surface";

function Section({ title, action, children }: { readonly title: string; readonly action?: ReactNode; readonly children: ReactNode }) {
  return (
    <section>
      <PageHeader size="section" title={title} className="mb-2 min-h-7" actions={action} />
      {children}
    </section>
  );
}

/** 只记改过的部分：没动的跟着任务走，AI 这时写好的脚本不会被旧的盖掉。 */
interface Draft {
  readonly schedule?: TaskTrigger;
  readonly prompt?: string;
  readonly header?: string;
}

function TaskPage({ task, scheduler, project, agents, openRun, executors, events }: WorkspaceProps & { readonly task: ScheduledTask }) {
  const { status, held } = useListener(events, task.id);
  const clock = useStore(scheduler.store, (state) => state.clock);
  const isQueued = useStore(scheduler.store, (state) => state.queued.includes(task.id));
  const lastError = useStore(scheduler.store, (state) => state.runs.find((run) => run.taskId === task.id && run.status === "failed")?.error);
  const [draft, setDraft] = useState<Draft>();
  const [aside, setAside] = useState<"ai" | "log" | "none">();
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const assistant = events?.assistant.store ?? idleAssistant;
  const isWriting = useStore(assistant, (state) => state.writing === task.id);
  const isAssisted = useStore(assistant, (state) => state.session?.taskId === task.id);
  const { schedule = task.schedule, prompt = task.prompt } = draft ?? {};
  const isEvent = isEventTrigger(schedule);
  const isPolled = isEventTrigger(task.schedule) && minutesOf(task.schedule) > 0;
  const view = useTriggerView(isEvent ? events : undefined, scheduler, task.id, status?.lastAt);
  const edit = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const invoke = (work: () => Promise<unknown>) => {
    setError("");
    void work().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };
  const save = () => invoke(async () => {
    setSaving(true);
    try {
      const input = { ...task, schedule, prompt: prompt.trim() };
      if (events) await events.save(input, task.id, draft?.header);
      else await scheduler.save(input, task.id);
      setDraft(undefined);
    } finally {
      setSaving(false);
    }
  });
  const shownAside = aside ?? (isAssisted ? "ai" : undefined);
  const toggle = (next: "ai" | "log") => {
    if (shownAside === next) closeAside();
    else setAside(next);
  };
  const closeAside = () => {
    setAside("none");
    // 写完了才结束会话；还在写时只收起面板。
    if (shownAside === "ai" && !isWriting) void events?.assistant.close().catch(() => {});
  };

  return (
    <div className="flex min-h-0 flex-1">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6">
          <PageHeader
            title={task.name}
            description={taskStatusText(task, status, isWriting, clock, isQueued)}
            actions={
              <>
                {isPolled
                  ? <IconButton iconSize="dialog" aria-label="立即检查" data-hint="立即检查" disabled={!task.enabled || status?.isChecking} onClick={() => invoke(() => events!.host.check(task.id))}><RefreshIcon className="ui-icon-16" /></IconButton>
                  : !isEvent && <IconButton iconSize="dialog" aria-label="立即运行" data-hint="立即运行" onClick={() => invoke(() => scheduler.runNow(task.id))}><PlayIcon className="ui-icon-16" /></IconButton>}
                {task.schedule.kind === "script" && events && (
                  <IconButton iconSize="dialog" aria-label="让 AI 修改脚本" data-hint="让 AI 修改脚本" aria-pressed={shownAside === "ai"} onClick={() => toggle("ai")}><SparklesIcon className="ui-icon-16" /></IconButton>
                )}
                <IconButton iconSize="dialog" aria-label="编辑" data-hint="名称、项目、模型和运行限制" onClick={() => scheduler.store.setState({ editing: task.id })}><PencilIcon className="ui-icon-16" /></IconButton>
                <ConfirmIconAction label="删除任务" iconSize="dialog" icon={<TrashIcon className="ui-icon-16" />} confirming={confirming} setConfirming={setConfirming}
                  onConfirm={() => invoke(() => scheduler.change(task.id, { deleted: true }))} />
                <ToggleSwitch label="启用任务" checked={task.enabled} disabled={isWriting || draft !== undefined}
                  onChange={(enabled) => invoke(() => scheduler.change(task.id, { enabled }))} />
              </>
            }
          />
          {error && <Callout tone="danger" title={error} />}
          {task.enabled && status?.problem && <Callout tone="danger" title={`监听没有成功：${status.problem}`}>会继续重试，恢复后自动接着处理。</Callout>}
          {task.enabled && task.paused && (
            <Callout tone="warn" title={task.paused.text} actions={
              <ActionButton tone="primary" size="compact" onClick={() => invoke(() => scheduler.resume(task.id))}>继续</ActionButton>
            }>
              {task.paused.reason === "failures"
                ? `最近一次：${lastError ?? "没有给出原因"}`
                : "如果没想到会这么频繁，先看看运行记录，可能是 Agent 的结果又触发了自己。"}
              {isEventTrigger(task.schedule) && " 之后收到的先存着，继续后接着处理。"}
            </Callout>
          )}
          {task.enabled && !task.paused && held ? (
            <Callout tone="warn" title={`一下子来了 ${held} 条，已停下`} actions={
              <>
                <ActionButton tone="secondary" size="compact" onClick={() => invoke(() => events!.listener.discard(task.id))}>都不处理</ActionButton>
                <ActionButton tone="primary" size="compact" onClick={() => invoke(() => events!.listener.approve(task.id))}>逐条处理</ActionButton>
              </>
            } />
          ) : null}
          <Section title={`触发：${schedule.kind === "script" ? "运行脚本" : modeOf(schedule).name}`} action={isEvent && (
            <IconButton iconSize="compact" aria-label="监听日志" data-hint="监听日志" aria-pressed={shownAside === "log"} onClick={() => toggle("log")}><ActivityIcon className="ui-icon-16" /></IconButton>
          )}>
            {isEventTrigger(schedule) ? (
              <div className={card}>
                <div className="grid gap-3 px-4 py-3">
                  <EventFields trigger={schedule} onChange={(next) => edit({ schedule: next })} header={draft?.header}
                    onHeaderChange={(header) => edit({ header })} readProgram={events?.host.program ?? emptyProgram} isWriting={isWriting} pickFolder={events?.pickFolder} />
                  <p className="text-ui-sm text-ink-mute">{mechanism(schedule)}</p>
                </div>
                {view.rows.length > 0 && (
                  <div className="grid gap-2 border-t border-line px-4 py-3">
                    <span className="text-ui-sm text-ink-soft">{isPolled ? "上次读到" : "最近收到"}</span>
                    <TriggerRows rows={view.rows.slice(0, 5)} />
                  </div>
                )}
              </div>
            ) : <ScheduleFields schedule={schedule} onChange={(next) => edit({ schedule: next })} />}
          </Section>
          <Section title="要求">
            <div className={card}>
              <textarea aria-label="要求" value={prompt} onChange={(event) => edit({ prompt: event.target.value })}
                className={`${composerFieldClass} field-sizing-content block min-h-12 w-full resize-none px-4 py-3 leading-relaxed`} />
              <p className="border-t border-line px-4 py-2 text-ui-sm text-ink-mute" data-hint={task.project || undefined}>
                {task.executor
                  ? executors.find(({ id }) => id === task.executor)?.label ?? task.executor
                  : [basenameOf(task.project), agents.resolve(task.agent)?.displayName ?? task.agent,
                      task.approval === "ask" ? "授权每次问我" : task.approval === "auto-allow" ? "授权自动放行" : ""].filter(Boolean).join(" · ")}
              </p>
            </div>
          </Section>
          {draft && (
            <div className="flex justify-end gap-2">
              <ActionButton tone="secondary" className="min-h-8 px-3 text-ui-sm" disabled={saving} onClick={() => { setDraft(undefined); setError(""); }}>放弃修改</ActionButton>
              <ActionButton tone="primary" className="min-h-8 px-3 text-ui-sm" onClick={save}
                disabled={saving || !prompt.trim() || (isEventTrigger(schedule) && !isValidTrigger(schedule))}>保存</ActionButton>
            </div>
          )}
          <Section title="运行记录"><RunHistory scheduler={scheduler} openRun={openRun} taskIds={[task.id]} /></Section>
        </div>
      </div>
      {shownAside === "log" && <LogPanel log={view.log} onClose={closeAside} />}
      {shownAside === "ai" && events && <ScriptPanel taskId={task.id} assistant={events.assistant} project={project} onClose={closeAside} />}
    </div>
  );
}

const emptyProgram = () => Promise.resolve("");

const emptyView: { readonly rows: readonly TriggerRow[]; readonly log: readonly TriggerLogLine[] } = { rows: [], log: [] };

/** 只在打开这个任务时读，检查完或有新运行时刷新。 */
function useTriggerView(events: EventTasks | undefined, scheduler: Scheduler, id: string, lastAt: number | null | undefined) {
  const [view, setView] = useState(emptyView);
  const latest = useStore(scheduler.store, (state) => state.runs.find((run) => run.taskId === id)?.id);
  useEffect(() => {
    if (!events) return;
    let isActive = true;
    void events.host.view(id).then((next) => { if (isActive) setView(next); }).catch(() => {});
    return () => { isActive = false; };
  }, [events, id, lastAt, latest]);
  return view;
}

const runIcon: Record<RunStatus, ReactNode> = {
  running: <Spinner className="ui-icon-16" />,
  waiting: <HandIcon className="ui-icon-16 text-warn-ink" />,
  success: <CheckIcon className="ui-icon-16 text-ink-mute" />,
  failed: <XIcon className="ui-icon-16 text-danger-ink" />,
  interrupted: <XIcon className="ui-icon-16 text-danger-ink" />,
  missed: <ClockIcon className="ui-icon-16 text-ink-mute" />,
  skipped: <ClockIcon className="ui-icon-16 text-ink-mute" />,
};

function RunHistory({ scheduler, openRun, taskIds }: Pick<WorkspaceProps, "scheduler" | "openRun"> & { readonly taskIds: readonly string[] }) {
  const runs = useStore(scheduler.store, useShallow((state) => state.runs.filter((run) => taskIds.includes(run.taskId))));
  const [limit, setLimit] = useState(historyPage);
  const [error, setError] = useState("");
  const open = (run: TaskRun) => {
    setError("");
    void scheduler.openRunDetails(run.id).then(() => run.session && openRun(run))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };
  if (!runs.length) return <p className="text-ui-sm text-ink-mute">还没有运行过</p>;
  return (
    <>
      {error && <p role="alert" className="mb-2 text-ui-sm text-danger-ink">{error}</p>}
      <ul className={`divide-y divide-line ${card}`}>
        {runs.slice(0, limit).map((run) => {
          const time = formatTime(run.at);
          const detail = run.error ?? (run.result ? run.result.split("\n").find((line) => line.trim()) : undefined);
          return (
            <li key={run.id} id={`scheduled-run-${run.id}`} className="p-1">
              <NavigationRow layout="choice" className="px-3 py-2" aria-label={`${run.event?.title ?? time}，${statusLabel[run.status]}${run.unread ? "，未读" : ""}`} onClick={() => open(run)}>
                <span className="mt-0.5 shrink-0" data-hint={statusLabel[run.status]}>{runIcon[run.status]}</span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-ink ${run.unread ? "font-semibold" : ""}`}>{run.event?.title ?? `${time}${run.isLate ? " · 补跑" : ""}`}</span>
                  <span className={`mt-0.5 block truncate text-ui-sm ${run.status === "failed" ? "text-danger-ink" : run.status === "waiting" ? "text-warn-ink" : "text-ink-mute"}`}>{detail ?? statusLabel[run.status]}</span>
                </span>
                <span className="shrink-0 text-right text-ui-sm text-ink-mute tabular-nums">
                  {run.event && <span className="block">{time}</span>}
                  {run.endedAt !== undefined && <span className="mt-0.5 block">{formatDuration(run.endedAt - run.at)}</span>}
                </span>
              </NavigationRow>
            </li>
          );
        })}
      </ul>
      {runs.length > limit && <ActionButton tone="ghost" className="mt-2 min-h-8 px-3 text-ui-sm" onClick={() => setLimit(limit + historyPage)}>更早的记录</ActionButton>}
    </>
  );
}
