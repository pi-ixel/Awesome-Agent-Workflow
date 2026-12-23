import { version as desktopVersion } from "../../../package.json";
import type { Context } from "cordis";
import type {} from "../account/service.ts";
import type { ScheduledTasksService, TaskEditorProps, TaskExecutor } from "./service.ts";
import { createElement, useState } from "react";
import { flushNativeConfiguration, nativeConfigurationStatus } from "../host/service.ts";
import { ClockIcon } from "../../shared/ui/icons.tsx";
import activeScheduledTasksIcon from "../../shared/assets/activity-rail/scheduled-tasks.webp";
import { ToggleSwitch } from "../../shared/ui/controls.tsx";
import { SettingCard, SettingRow } from "../../shared/ui/SettingsPageParts.tsx";
import { createScheduler, type TaskData, type TaskRun } from "./scheduler/state.ts";
import { nextOccurrence, scheduleText } from "./scheduler/schedule.ts";
import { createEventListener } from "./events/listener.ts";
import { createScriptAssistant } from "./events/scriptAssistant.ts";
import { createEventTasks } from "./events/service.ts";
import { eventPrompt, isEventTrigger } from "./events/trigger.ts";
import { TaskEditor } from "./ui/TaskEditor.tsx";
import { TaskSidebar, TaskWorkspace } from "./ui/TaskViews.tsx";

export const name = "scheduledTasks";
export const inject = ["host", "project", "agents", "account", "workbench"];

const upgradeWindowKey = "aaw-desktop/scheduled-tasks.upgrade";
const storageKey = "aaw-desktop/scheduled-tasks.v1";
const trayKey = "aaw-desktop/close-to-tray.v1";
const section = "scheduled-tasks";

export async function apply(ctx: Context) {
  const { host, project, agents, account, workbench } = ctx;
  let disposed = false;
  let sequence = 1_500_000_000;
  let closeToTray = (host.storage.getItem(trayKey) ?? "true") === "true";
  let ownershipError = "";
  let upgradeWindow: { from: number; until: number } | undefined;
  try {
    if (host.isNative() && !host.window.claimScheduledTasks) throw new Error("缺少自动任务宿主接口");
    if (!await (host.window.claimScheduledTasks?.() ?? Promise.resolve(!host.isNative())))
      ownershipError = "自动任务已由另一个 AAW Desktop 窗口管理";
    if (!ownershipError) {
      const record = host.storage.getItem(upgradeWindowKey)?.split("/");
      if (record?.[0] === desktopVersion) {
        const from = Number(record[1]);
        const until = record[2] ? Number(record[2]) : Date.now();
        if (Number.isSafeInteger(from) && from > 0 && Number.isSafeInteger(until) && until >= from) {
          upgradeWindow = { from, until };
          if (!record[2]) host.storage.setItem(upgradeWindowKey, [desktopVersion, from, until].join("/"));
        }
      }
    }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    ownershipError = `无法初始化自动任务，请确认 Desktop 原生程序已更新并重启。${reason}`;
  }
  const notify = (title: string, body: string, extra: Record<string, string>) => {
    if (!host.notifications.isAvailable()) return;
    void (async () => {
      if (!await host.notifications.ensurePermission() || disposed) return;
      await host.notifications.send({ id: ++sequence, title, body, extra });
    })().catch(() => {});
  };
  const executors = new Map<string, TaskExecutor>();
  const executorOf = (id: string | undefined) => id === undefined ? undefined : executors.get(id);
  const scheduler = createScheduler({
    hasExecutor: (id) => executors.has(id),
    upgradeWindow,
    read: () => {
      if (ownershipError) throw new Error(ownershipError);
      if (host.isNative() && nativeConfigurationStatus.getState().error)
        throw new Error(`无法读取自动任务配置。${nativeConfigurationStatus.getState().error}`);
      const raw = host.storage.getItem(storageKey);
      if (!raw) return { tasks: [], runs: [] };
      const data = JSON.parse(raw) as TaskData;
      if (!Array.isArray(data.tasks) || !Array.isArray(data.runs)) throw new Error("定时任务记录损坏");
      project.sessions.excludeSessionsFromCatalog(data.runs.flatMap((run: TaskRun) => run.session ? [run.session] : []));
      return { ...data, tasks: data.tasks.map((task: TaskData["tasks"][number]) => (isEventTrigger(task.schedule) ? task : { ...task, schedule: { ...task.schedule, timeZone: "local" } })) };
    },
    write: async (data) => {
      host.storage.setItem(storageKey, JSON.stringify(data));
      await flushNativeConfiguration();
      const error = nativeConfigurationStatus.getState().error;
      if (error) throw new Error(error);
    },
    eligible: () => account.state.getState().currentUser !== null && !host.exitGate.isExiting(),
    run: (task, observe, run, event, signal) => {
      if (task.executor) {
        const executor = executors.get(task.executor);
        if (!executor) return Promise.reject(new Error("执行者当前不可用"));
        return executor.run(task, run, ({ session, agentId, isWaiting }) => {
          project.sessions.excludeSessionsFromCatalog([session]);
          return observe({ session, agentId, status: isWaiting ? "waiting" : "running" });
        });
      }
      return project.sessions.runBackgroundPrompt(
        { workspacePath: task.project, agentId: task.agent, title: event?.title ?? task.name, text: event ? eventPrompt(task.prompt, event) : task.prompt, model: task.model, effort: task.effort, approval: task.approval, signal },
        (session, waiting) => {
          project.sessions.excludeSessionsFromCatalog([session]);
          return observe({ session, status: waiting ? "waiting" : "running" });
        },
      );
    },
    notify: (task, run) => notify(
      run.status === "success" ? "自动任务已完成" : "自动任务执行失败",
      run.event ? `${task.name}：${run.event.title}` : task.name,
      { scheduledTask: task.id, scheduledRun: run.id },
    ),
    alert: (task, text, run) => notify(task.name, text, { scheduledTask: task.id, ...(run && { scheduledRun: run.id }) }),
  });
  // 另一个窗口在管理时，这里不监听，避免同一件事做两遍。
  const events = host.taskTriggers && !ownershipError ? (() => {
    const listener = createEventListener({
      host: host.taskTriggers,
      scheduler,
      notify: (task, text) => notify(task.name, text, { scheduledTask: task.id }),
    });
    const assistant = createScriptAssistant({ host: host.taskTriggers, project, scheduler });
    return createEventTasks({ host: host.taskTriggers, pickFolder: () => host.dialogs.pickDirectory("选择要监视的文件夹"), scheduler, listener, assistant });
  })() : undefined;
  if (events) ctx.effect(() => {
    void events.listener.sync();
    // 退出登录期间收到的先存着，登录后接着处理。
    const stopAccount = account.state.subscribe((next, previous) => {
      if (next.currentUser !== previous.currentUser) events.listener.resume();
    });
    return () => {
      stopAccount();
      events.listener.dispose();
      void events.assistant.close().catch(() => {});
    };
  }, "scheduledTasks:events");
  ctx.effect(() => workbench.registerExit({
    id: "scheduled-tasks",
    describeWork: (reason) => reason === "idle-update" && scheduler.hasActiveRuns() ? "自动任务正在执行" : null,
    subscribeWork: scheduler.store.subscribe,
    beforeUpdateHandoff(version, startedAt) {
      if (ownershipError) return () => {};
      const previous = host.storage.getItem(upgradeWindowKey);
      host.storage.setItem(upgradeWindowKey, [version, startedAt].join("/"));
      return () => {
        if (previous === null) host.storage.removeItem?.(upgradeWindowKey);
        else host.storage.setItem(upgradeWindowKey, previous);
      };
    },
  }));
  const { dispose, ...service } = scheduler;
  ctx.provide("scheduledTasks", {
    ...service,
    registerExecutor(executor) {
      if (executors.has(executor.id)) throw new Error(`执行者重复登记：${executor.id}`);
      executors.set(executor.id, executor);
      scheduler.store.setState({ executors: [...executors.keys()] });
      void scheduler.tick().catch(() => {});
      return () => {
        executors.delete(executor.id);
        scheduler.store.setState({ executors: [...executors.keys()] });
      };
    },
    scheduleText,
    nextAt: (task) => task.enabled && !task.deleted && !task.paused
      ? nextOccurrence(task.schedule, Math.max(scheduler.store.getState().clock, task.cursor))?.at ?? null
      : null,
    TaskEditor: (props: TaskEditorProps) => createElement(TaskEditor, { ...props, scheduler, project, agents, executors: [...executors.values()] }),
  } satisfies ScheduledTasksService);
  /** 打开任务页，停在这次运行上。 */
  const showTask = (id: string, runId?: string) => {
    const isDeleted = scheduler.store.getState().tasks.find((task) => task.id === id)?.deleted ?? true;
    scheduler.store.setState({ selected: isDeleted ? "deleted" : id });
    workbench.navigation.getState().openSidebar(section);
    if (!runId) return;
    void scheduler.openRunDetails(runId).catch(() => {});
    window.requestAnimationFrame(() => document.getElementById(`scheduled-run-${runId}`)?.scrollIntoView({ block: "nearest" }));
  };
  const releaseOrigin = project.sessions.registerSessionOrigin?.(({ sessionId, agentKey }) => {
    const { tasks, runs } = scheduler.store.getState();
    const run = runs.find(({ session }) => session?.sessionId === sessionId && session?.agentKey === agentKey);
    const task = run && tasks.find(({ id }) => id === run.taskId);
    // 交给执行者的会话在执行者自己的页面上显示。
    if (!run || task?.executor) return undefined;
    return {
      title: run.event?.title ?? task?.name ?? "自动任务",
      source: task && !task.deleted ? `自动任务“${task.name}”` : "自动任务",
      back: () => showTask(run.taskId, run.id),
    };
  });
  if (releaseOrigin) ctx.effect(() => releaseOrigin, "scheduledTasks:session-origin");
  const openRun = async (run: TaskRun) => {
    const executor = executorOf(scheduler.store.getState().tasks.find(({ id }) => id === run.taskId)?.executor);
    if (executor) return executor.show(run);
    const { session } = run;
    if (!session) return;
    if (workbench.navigationGuard.pending() && !await workbench.navigationGuard.confirm()) return;
    await project.sessions.openSessionFromEntry(session.workspacePath, session.sessionId, session.agentKey)
      .catch(async () => {
        const selected = agents.selectionKey(project.projects.workspace.getState().toolPaths);
        if (selected !== session.agentKey) throw new Error("请切换到运行此任务的 Agent，再打开会话");
        await project.sessions.openSessionFromEntry(session.workspacePath, session.sessionId);
      });
    workbench.navigation.getState().openSidebar(null);
  };
  ctx.effect(() => workbench.register("sidebar", {
    id: section,
    label: "自动任务",
    order: 20,
    Icon: ClockIcon,
    activeIconSrc: activeScheduledTasksIcon,
    View: () => createElement(TaskSidebar, { scheduler, events }),
    WorkArea: () => createElement(TaskWorkspace, { scheduler, project, agents, openRun, events, executors: [...executors.values()] }),
    unread: {
      getCount() {
        const { tasks, runs } = scheduler.store.getState();
        // 交给执行者的由执行者那边提醒，这里不重复计数。
        const owners = new Map(tasks.filter((task) => !task.executor).map((task) => [task.id, task.agent]));
        const handed = new Set(tasks.filter((task) => task.executor).map((task) => task.id));
        return runs.filter((run) => run.unread && !handed.has(run.taskId) && (run.agentId ?? owners.get(run.taskId)) === agents.selectedId).length;
      },
      subscribe(listener) {
        const stopRuns = scheduler.store.subscribe((next, previous) => {
          if (next.runs !== previous.runs || next.tasks !== previous.tasks) listener();
        });
        const stopSelection = agents.subscribeSelection(listener);
        return () => { stopRuns(); stopSelection(); };
      },
    },
  }));
  const setCloseToTray = host.window.setCloseToTray?.bind(host.window);
  if (setCloseToTray) {
    ctx.effect(() => workbench.register("settings", {
      id: "scheduled-tasks",
      group: "agent",
      order: 46,
      label: "自动任务",
      Icon: ClockIcon,
      View: function TraySettings() {
        const [enabled, setEnabled] = useState(closeToTray);
        const [saving, setSaving] = useState(false);
        const [error, setError] = useState("");
        const label = "关闭窗口时留在托盘";
        return createElement(SettingCard, { label: "系统托盘", children:
          createElement(SettingRow, {
            label,
            desc: "开启后，点击窗口右上角的 × 会收进系统托盘，自动任务继续运行。右键托盘图标可完全退出。",
            footer: error ? createElement("p", { role: "alert", className: "text-ui-caption text-danger-ink" }, error) : undefined,
            footerAlign: "start",
          }, createElement(ToggleSwitch, {
              label, checked: enabled, pending: saving,
              onChange: (value) => {
                setSaving(true);
                setError("");
                void setCloseToTray(value).then(async () => {
                  host.storage.setItem(trayKey, String(value));
                  await flushNativeConfiguration();
                  const writeError = nativeConfigurationStatus.getState().error;
                  if (writeError) {
                    host.storage.setItem(trayKey, String(closeToTray));
                    await setCloseToTray(closeToTray);
                    throw new Error(writeError);
                  }
                  closeToTray = value;
                  setEnabled(value);
                }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setSaving(false));
              },
          })),
        });
      },
    }));
    if (closeToTray) void setCloseToTray(true).catch(() => { closeToTray = false; });
  }
  ctx.effect(() => {
    const tick = () => { void scheduler.tick().catch(() => {}); };
    tick();
    const startBrowserTimer = () => {
      const timer = window.setInterval(tick, 5_000);
      return () => window.clearInterval(timer);
    };
    const timer = host.isNative() && host.window.listenForScheduledTasksTick
      ? host.window.listenForScheduledTasksTick(tick)
      : Promise.resolve(startBrowserTimer());
    void timer.catch(() => scheduler.store.setState({ error: "无法启动自动任务计时器" }));
    const registration = host.notifications.isAvailable()
      ? host.notifications.listen(({ actionId, extra }) => {
          const id = extra?.scheduledTask;
          if (actionId !== "tap" || typeof id !== "string") return;
          void host.window.showAndFocus().then(() => {
            if (disposed) return;
            const { tasks, runs } = scheduler.store.getState();
            const executor = executorOf(tasks.find((task) => task.id === id)?.executor);
            const tapped = runs.find((run) => run.id === extra?.scheduledRun);
            if (executor && tapped) return executor.show(tapped);
            showTask(id, typeof extra?.scheduledRun === "string" ? extra.scheduledRun : undefined);
          }).catch(() => {});
        })
      : undefined;
    void registration?.catch(() => {});
    return () => {
      disposed = true;
      void timer.then((stop) => stop()).catch(() => {});
      dispose();
      void registration?.then((unlisten) => unlisten()).catch(() => {});
    };
  }, "scheduledTasks:resources");
}
