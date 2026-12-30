/** 新建任务：先选什么时候启动，再填几个空；修改时直接进入第二步。 */
import { useEffect, useState, type FormEvent } from "react";
import type { EventTrigger, TriggerRow } from "../../../contracts/taskTriggers/types.ts";
import { listProjects } from "../../../shared/projectList.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { ActionButton, Listbox, Spinner } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IntegerSettingInput, SettingRow, settingsInputClass, settingsTextareaClass } from "../../../shared/ui/SettingsPageParts.tsx";
import { TreeBranch, treeChevronClass } from "../../../shared/ui/TreeMotion.tsx";
import type { AgentsService } from "../../agents/service.ts";
import type { ProjectService } from "../../project/service.ts";
import type { EventTasks } from "../events/service.ts";
import { isEventTrigger, isValidTrigger, mechanism } from "../events/trigger.ts";
import { limitFields, limitKeys, limitsOf, type TaskLimits } from "../scheduler/limits.ts";
import type { TaskTrigger } from "../scheduler/schedule.ts";
import type { Scheduler, TaskInput } from "../scheduler/state.ts";
import type { TaskEditorProps, TaskExecutor } from "../service.ts";
import { EventFields, Field, ScheduleFields, TriggerRows } from "./TriggerFields.tsx";
import { modeOf, timeMode, triggerModes, type TriggerMode } from "./triggerModes.ts";

type EditorProps = TaskEditorProps & {
  readonly onSaved?: (id: string) => void;
  readonly executors: readonly TaskExecutor[];
  readonly scheduler: Scheduler;
  readonly project: ProjectService;
  readonly agents: AgentsService;
  readonly events?: EventTasks;
};

const messageOf = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const noProgram = () => Promise.resolve("");

export function TaskEditor(props: EditorProps) {
  const { task, executor, events, onClose } = props;
  const [saving, setSaving] = useState(false);
  const canPick = !task && !executor && events !== undefined;
  const [mode, setMode] = useState<TriggerMode | undefined>(() => task ? modeOf(task.schedule) : canPick ? undefined : timeMode);
  const close = () => { if (!saving) onClose(); };
  const label = task ? "编辑任务" : "新建任务";
  return (
    <ModalShell label={label} size="form" onDismiss={close} dismissOnBackdrop={!mode}>
      <header className="flex shrink-0 items-center gap-2 px-6 pt-5 pb-3">
        {mode && canPick && (
          <IconButton iconSize="compact" aria-label="重新选择" data-hint="重新选择" disabled={saving} onClick={() => setMode(undefined)}>
            <ArrowLeftIcon className="ui-icon-16" />
          </IconButton>
        )}
        <h2 className="min-w-0 flex-1 text-ui-lg font-semibold">{!mode ? "什么时候启动 Agent？" : canPick ? mode.name : label}</h2>
        <IconButton iconSize="dialog" aria-label="关闭" disabled={saving} onClick={close}><XIcon className="ui-icon-16" /></IconButton>
      </header>
      {mode ? <EditorForm key={mode.id} {...props} mode={mode} saving={saving} setSaving={setSaving} close={close} /> : (
        <ul className="grid min-h-0 gap-1 overflow-y-auto px-4 pb-5">
          {triggerModes.map((item) => (
            <li key={item.id}>
              <NavigationRow layout="launcher" onClick={() => setMode(item)}>
                <item.Icon className="ui-icon-18 shrink-0 text-ink-soft" />
                <span className="min-w-0">
                  <span className="block text-ink">{item.name}</span>
                  <span className="block text-ui-sm text-ink-mute">{item.use}</span>
                </span>
              </NavigationRow>
            </li>
          ))}
        </ul>
      )}
    </ModalShell>
  );
}

function useAgentOptions(project: ProjectService, path: string, agentId: string) {
  type AgentOptions = Awaited<ReturnType<ProjectService["sessions"]["backgroundPromptOptions"]>>;
  const [loaded, setLoaded] = useState<{ key: string; value?: AgentOptions; error?: string }>();
  const key = JSON.stringify([path, agentId]);
  useEffect(() => {
    if (!path) return;
    let isActive = true;
    void project.sessions.backgroundPromptOptions(path, agentId).then((value) => {
      if (isActive) setLoaded({ key, value });
    }).catch((cause: unknown) => {
      if (isActive) setLoaded({ key, error: messageOf(cause) });
    });
    return () => { isActive = false; };
  }, [path, agentId, key, project]);
  const current = loaded?.key === key ? loaded : undefined;
  return { options: current?.value, error: current?.error, isChecking: Boolean(path && !current) };
}

function EditorForm({ mode, task, executor: fixedExecutor, saving, setSaving, close, onSaved, onClose, scheduler, project, agents, executors, events }: EditorProps & {
  readonly mode: TriggerMode;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly close: () => void;
}) {
  const workspace = useRegisteredSnapshot(project.projects.workspace, (state) => state);
  const configuration = useRegisteredSnapshot(agents.configuration, (state) => state);
  const projects = listProjects(workspace);
  const isTime = mode.id === "time";
  /** 新建脚本任务时先问三个问题，脚本由 AI 写。 */
  const isBrief = mode.id === "script" && !task;
  const [trigger, setTrigger] = useState<TaskTrigger>(() => {
    if (!task) return mode.blank;
    return isEventTrigger(task.schedule) ? task.schedule : { ...task.schedule, timeZone: "local" };
  });
  const [header, setHeader] = useState<string>();
  const [source, setSource] = useState("");
  const [condition, setCondition] = useState("");
  const [name, setName] = useState(task?.name ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [path, setPath] = useState(task?.project || projects.paths[0] || "");
  const [executor, setExecutor] = useState(task?.executor ?? fixedExecutor ?? "");
  const [chosenModel, setModel] = useState(task?.model ?? "");
  const [chosenEffort, setEffort] = useState(task?.effort ?? "");
  // 内容来自外部的，默认每次都问人；按时间的沿用会话设置。
  const [approval, setApproval] = useState<string>(task ? task.approval ?? "" : isTime ? "" : "ask");
  // 交给执行者的是要看结果的，默认做完就提醒。
  const [chosenNotifications, setNotifications] = useState<TaskInput["notifications"] | undefined>(task?.notifications);
  const notifications = chosenNotifications ?? (executor ? "all" : "failures");
  const [limits, setLimits] = useState(() => limitsOf(task?.limits));
  const [isLimiting, setIsLimiting] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState("");
  const [trial, setTrial] = useState<{ readonly isRunning?: boolean; readonly rows?: readonly TriggerRow[]; readonly error?: string }>();
  const agentId = configuration?.activeAgentId ?? agents.selectedId;
  const { options, error: optionsError, isChecking } = useAgentOptions(project, executor ? "" : path, agentId);
  // 换了项目或 Agent 后，原来选的模型不一定还有。
  const isSameBinding = task !== undefined && task.project === path && task.agent === agentId;
  const keep = (value: string, list: readonly { value: string }[] | undefined) =>
    !value || !list || isSameBinding && value === (list === options?.models ? task.model : task.effort) || list.some((item) => item.value === value) ? value : "";
  const model = keep(chosenModel, options?.models);
  const effort = keep(chosenEffort, options?.efforts);

  const canTry = isEventTrigger(trigger) && trigger.kind !== "call" && !isBrief;
  const isTriggerReady = !isEventTrigger(trigger) || isValidTrigger(trigger);
  const isReady = isTriggerReady && prompt.trim() !== "" && (name.trim() !== "" || !isTime) &&
    (!isBrief || (source.trim() !== "" && condition.trim() !== "")) &&
    (executor !== "" || (path !== "" && !isChecking && !optionsError));
  const updateTrigger = (next: TaskTrigger) => { setTrigger(next); setTrial(undefined); };

  const fillExample = () => {
    updateTrigger(mode.example);
    setPrompt(mode.prompt);
    setName(mode.title);
    if (isBrief) {
      setSource("Outlook 收件箱");
      setCondition("发件人是客户支持，或标题里有“故障”");
    }
  };
  const tryOnce = async (trigger: EventTrigger) => {
    setTrial({ isRunning: true });
    try {
      setTrial({ rows: await events!.host.tryOnce({ taskId: task?.id, source: trigger, cwd: path, header }) });
    } catch (cause) {
      setTrial({ error: messageOf(cause) });
    }
  };
  const submit = async () => {
    setSaving(true);
    setError("");
    const input: TaskInput = {
      name: name.trim() || (isBrief ? source.trim() : mode.title), prompt: prompt.trim(), schedule: trigger, notifications,
      ...(executor
        ? { executor, project: "", agent: "" }
        : {
            project: path, agent: agentId, model: model || undefined, effort: effort || undefined,
            approval: approval === "ask" || approval === "auto-allow" ? approval : undefined, limits,
          }),
    };
    try {
      const id = events
        ? await events.save(input, task?.id, header, isBrief ? false : undefined)
        : await scheduler.save(input, task?.id);
      onSaved?.(id);
      onClose();
      if (isBrief) void events?.assistant.start(id, `盯着：${source.trim()}\n什么情况触发：${condition.trim()}\n触发后 Agent 会做：${prompt.trim()}`)
        .catch(() => {});
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void submit(); }} autoComplete="off" className="flex min-h-0 flex-col">
      <div className="grid min-h-0 gap-4 overflow-y-auto px-6 py-2 [scrollbar-gutter:stable]">
        {isBrief ? <>
          <Field label="盯着什么">{(id) => (
            <input id={id} className={settingsInputClass} value={source} placeholder="例如：Outlook 收件箱、某个群、某个网页" onChange={(event) => setSource(event.target.value)} />
          )}</Field>
          <Field label="出现什么情况才触发">{(id) => (
            <input id={id} className={settingsInputClass} value={condition} placeholder="例如：发件人是客户支持，或标题里有“故障”" onChange={(event) => setCondition(event.target.value)} />
          )}</Field>
        </> : isEventTrigger(trigger) ? <>
          <EventFields trigger={trigger} onChange={updateTrigger} header={header}
            onHeaderChange={(value) => { setHeader(value); setTrial(undefined); }} readProgram={events?.host.program ?? noProgram} pickFolder={events?.pickFolder} />
          <p className="text-ui-sm text-ink-mute">{mechanism(trigger)}</p>
          <TrialResult trial={trial} />
        </> : <ScheduleFields schedule={trigger} onChange={updateTrigger} />}
        <Field label={isTime ? "让 Agent 做什么" : "触发后让 Agent 做什么"}>{(id) => (
          <textarea id={id} rows={3} required className={settingsTextareaClass} value={prompt} placeholder={`例如：${mode.prompt}`} onChange={(event) => setPrompt(event.target.value)} />
        )}</Field>
        <div className={executor ? "grid" : "grid grid-cols-2 gap-3"}>
          {!executor && <Field label="在哪个项目里做">{() => (
            <Listbox label="项目" fullWidth className="min-h-8 text-ui-sm" value={path || null} disabled={isChecking} placeholder="选择项目"
              options={projects.options(task?.project)}
              onChange={setPath} />
          )}</Field>}
          <Field label="任务名称">{(id) => (
            <input id={id} className={settingsInputClass} required={isTime} value={name} placeholder={mode.title} onChange={(event) => setName(event.target.value)} />
          )}</Field>
        </div>
        {!executor && <div>
          <NavigationRow layout="compound" aria-expanded={isLimiting} aria-controls="task-limits" onClick={() => setIsLimiting(!isLimiting)}
            className="flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-control px-1 text-ui-sm text-ink-mute hover:text-ink">
            <span className="shrink-0">运行限制</span> <ChevronDownIcon className={`ui-icon-14 shrink-0 ${treeChevronClass} ${isLimiting ? "rotate-180" : ""}`} />
            {!isLimiting && <span className="min-w-0 truncate">{limitText(limits, isTime)}</span>}
          </NavigationRow>
          <TreeBranch id="task-limits" open={isLimiting}>
            <div className="mt-2 divide-y divide-line rounded-panel border border-line">
              {limitKeys.filter((key) => key !== "hourlyRuns" || !isTime).map((key) => {
                const { label, unit, help, initial, max } = limitFields[key];
                return (
                  <SettingRow key={key} density="compact" label={label} help={help}>
                    <span className="flex items-center gap-2 text-ui-sm text-ink-mute">
                      <span className="w-20 shrink-0">
                        <IntegerSettingInput label={label} value={limits[key]} min={1} max={max} round={Math.round} emptyValue={initial}
                          onChange={(value) => setLimits((current) => ({ ...current, [key]: value }))} />
                      </span>
                      <span className="w-8 shrink-0">{unit}</span>
                    </span>
                  </SettingRow>
                );
              })}
            </div>
          </TreeBranch>
        </div>}
        <div>
          <NavigationRow layout="compound" aria-expanded={advanced} aria-controls="task-advanced" onClick={() => setAdvanced(!advanced)}
            className="flex min-h-8 items-center gap-1.5 rounded-control px-1 text-ui-sm text-ink-mute hover:text-ink">
            高级 <ChevronDownIcon className={`ui-icon-14 ${treeChevronClass} ${advanced ? "rotate-180" : ""}`} />
          </NavigationRow>
          <TreeBranch id="task-advanced" open={advanced}>
            <div className="mt-2 divide-y divide-line rounded-panel border border-line">
              {!fixedExecutor && isTime && executors.length > 0 && <SettingRow density="compact" label="由谁来做" help="在项目里新开一个会话来做，或交给选中的助手。">
                <Listbox label="由谁来做" appearance="quiet" value={executor} onChange={setExecutor}
                  options={[{ value: "", label: "项目会话" }, ...executors.map(({ id, label }) => ({ value: id, label }))]} />
              </SettingRow>}
              <SettingRow density="compact" label="运行结果通知" help="一次运行结束后要不要弹出系统通知。任务暂停或长时间等你授权时，不受这项影响，都会通知。">
                <Listbox label="运行结果通知" appearance="quiet" value={notifications}
                  options={[{ value: "all", label: "所有运行" }, { value: "failures", label: "仅失败" }, { value: "off", label: "关闭" }]}
                  onChange={(value) => setNotifications(value as TaskInput["notifications"])} />
              </SettingRow>
              {!executor && <SettingRow density="compact" label="Agent 需要授权时" help="Agent 要改文件、运行命令时怎么办。每次问我：停下来等你；自动放行：直接做；跟随会话设置：和你平时的会话一样。">
                <Listbox label="Agent 需要授权时" appearance="quiet" value={approval} onChange={setApproval}
                  options={[{ value: "ask", label: "每次问我" }, { value: "auto-allow", label: "自动放行" }, { value: "", label: "跟随会话设置" }]} />
              </SettingRow>}
              {!executor && <SettingRow density="compact" label="模型" help="这个任务用哪个模型，不影响其他会话。">
                <Listbox label="模型" disabled={isChecking || Boolean(optionsError)} triggerLabel={isChecking ? "正在读取…" : undefined} appearance="quiet" className="max-w-full py-1 text-ui-sm" value={model} onChange={setModel}
                  options={[{ value: "", label: "Agent 默认值" },
                    ...(model && !options?.models.some(({ value }) => value === model) ? [{ value: model, label: model }] : []),
                    ...(options?.models ?? [])]} />
              </SettingRow>}
              {!executor && (options?.efforts.length || effort) ? <SettingRow density="compact" label="强度" help="模型思考的深度。越高越仔细，也更慢、用量更多。">
                <Listbox label="强度" appearance="quiet" value={effort} onChange={setEffort}
                  options={[{ value: "", label: "Agent 默认值" },
                    ...(effort && !options?.efforts.some(({ value }) => value === effort) ? [{ value: effort, label: effort }] : []),
                    ...(options?.efforts ?? [])]} />
              </SettingRow> : null}
            </div>
          </TreeBranch>
        </div>
        {!executor && optionsError && <p role="alert" className="text-ui-sm text-danger-ink">模型选项读取失败：{optionsError}</p>}
      </div>
      <footer className="flex shrink-0 flex-col gap-3 px-6 pt-3 pb-5">
        {error && <p role="alert" className="text-ui-sm text-danger-ink">{error}</p>}
        <div className="flex items-center gap-2">
          {!task && !fixedExecutor && events && <ActionButton tone="ghost" type="button" className="min-h-9 px-3 text-ui-sm" onClick={fillExample}>填入示例</ActionButton>}
          <span className="flex-1" />
          {canTry && events
            ? <ActionButton tone="secondary" type="button" className="min-h-9 px-4 text-ui-sm" disabled={!isTriggerReady || trial?.isRunning === true} onClick={() => void tryOnce(trigger)}>试一次</ActionButton>
            : <ActionButton tone="secondary" type="button" className="min-h-9 px-4 text-ui-sm" onClick={close} disabled={saving}>取消</ActionButton>}
          <ActionButton tone="primary" type="submit" className="min-h-9 px-4 text-ui-sm" disabled={saving || !isReady}>{task ? "保存" : isBrief ? "让 AI 写" : "创建"}</ActionButton>
        </div>
      </footer>
    </form>
  );
}

/** 收起时也看得到现在的限制。 */
const limitText = ({ hourlyRuns, failures, runMinutes, waitMinutes }: TaskLimits, isTime: boolean) =>
  [!isTime && `每小时 ${hourlyRuns} 次`, `连续失败 ${failures} 次暂停`, `最长 ${runMinutes} 分钟`, `等授权 ${waitMinutes} 分钟`].filter(Boolean).join(" · ");

function TrialResult({ trial }: { readonly trial?: { readonly isRunning?: boolean; readonly rows?: readonly TriggerRow[]; readonly error?: string } }) {
  if (!trial) return null;
  return (
    <div className="grid gap-2 rounded-panel border border-line px-4 py-3 text-ui-sm" role="status">
      {trial.isRunning && <span className="flex items-center gap-2 text-ink-mute"><Spinner className="ui-icon-14" />正在试…</span>}
      {trial.error && <span className="wrap-anywhere text-danger-ink">{trial.error}</span>}
      {trial.rows && <>
        <span className="flex items-center gap-2 text-ink">
          <CheckIcon className="ui-icon-14 text-ok" />
          {trial.rows.length ? `读到 ${trial.rows.length} 条。这些不会处理，只处理之后新出现的` : "可以读取，现在没有内容"}
        </span>
        {trial.rows.length > 0 && <TriggerRows rows={trial.rows.slice(0, 5)} />}
      </>}
    </div>
  );
}
