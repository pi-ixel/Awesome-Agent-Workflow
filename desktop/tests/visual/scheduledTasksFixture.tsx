/** 自动任务：真实的界面、调度和领取逻辑，只有宿主和会话是假的。 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import type {
  EventTrigger,
  PendingTaskEvent,
  TaskTriggersHost,
  TriggerStatus,
} from "../../src/contracts/taskTriggers/types.ts";
import type { AgentsService } from "../../src/plugins/agents/service.ts";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import { emptyWorkspace } from "../../src/plugins/project/workspace/types.ts";
import { createEventListener } from "../../src/plugins/scheduledTasks/events/listener.ts";
import { createScriptAssistant } from "../../src/plugins/scheduledTasks/events/scriptAssistant.ts";
import { createEventTasks } from "../../src/plugins/scheduledTasks/events/service.ts";
import {
  createScheduler,
  type ScheduledTask,
  type TaskRun,
} from "../../src/plugins/scheduledTasks/scheduler/state.ts";
import type { TaskTrigger } from "../../src/plugins/scheduledTasks/scheduler/schedule.ts";
import {
  TaskSidebar,
  TaskWorkspace,
} from "../../src/plugins/scheduledTasks/ui/TaskViews.tsx";
import { bindSecondaryWindowAppearance } from "../../src/plugins/workbench/appearance/windowAppearance.ts";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
bindSecondaryWindowAppearance(document.documentElement, {
  theme: params.get("theme"),
});

const now = Date.now();
const minute = 60_000;
const task = (
  id: string,
  name: string,
  schedule: TaskTrigger,
  prompt: string,
  change: Partial<ScheduledTask> = {},
): ScheduledTask => ({
  id,
  name,
  prompt,
  schedule,
  project: "D:/work/payment",
  agent: "chrys",
  enabled: true,
  deleted: false,
  cursor: now,
  armedAt: now,
  approval: "ask",
  notifications: "failures",
  ...change,
});
const run = (
  id: string,
  taskId: string,
  title: string,
  ago: number,
  change: Partial<TaskRun>,
): TaskRun => ({
  id,
  taskId,
  at: now - ago * minute,
  status: "success",
  event: { seq: ago, title },
  endedAt: now - ago * minute + 134_000,
  ...change,
});

const scheduler = createScheduler({
  read: () => ({
    tasks: params.has("empty")
      ? []
      : [
          task(
            "tickets",
            "新工单先排查",
            {
              kind: "http",
              url: "https://tickets.example.com/api/tickets?status=open",
              key: "id",
              minutes: 10,
              hasHeader: true,
            },
            "看懂工单描述，在代码里找到相关位置，写出可能的原因和处理建议。不要改代码。",
          ),
          task(
            "issues",
            "新 Issue 先分析",
            {
              kind: "command",
              command: "gh issue list --json number,title,url",
              key: "number",
              minutes: 5,
            },
            "先判断是缺陷还是需求。",
          ),
          task(
            "build",
            "构建失败自动排查",
            { kind: "call", name: "build-failed" },
            "读取失败日志，找到第一个真正的错误并在本地复现。",
            params.has("paused")
              ? {
                  paused: {
                    reason: "rate",
                    text: "一小时内运行了 10 次，已暂停",
                  },
                }
              : {},
          ),
          task(
            "bills",
            "新对账单自动核对",
            { kind: "folder", folder: "C:\\对账", pattern: "*对账*.xlsx" },
            "打开新的对账单，逐笔核对金额。",
          ),
          task(
            "mail",
            "客户邮件先整理",
            {
              kind: "script",
              script: "# minutes: 5\n$items | ConvertTo-Json -Compress",
              minutes: 5,
            },
            "提取客户遇到的问题。",
          ),
          task(
            "daily",
            "每日早报",
            { kind: "daily", time: "09:00", timeZone: "local" },
            "汇总昨天的会话和提交。",
            { approval: undefined },
          ),
        ],
    runs: [
      run("r1", "tickets", "支付回调偶发超时", 12, {
        unread: true,
        result: "回调里同步写了三张表，锁等待超过 3 秒。",
      }),
      run("r2", "tickets", "退款金额显示为 0", 75, {
        result: "前端把分当成了元，见 RefundCard.tsx。",
      }),
      run("r3", "tickets", "导出报表失败", 60 * 26, {
        status: "failed",
        error: "Agent 连接断开",
      }),
    ],
  }),
  write: () => Promise.resolve(),
  eligible: () => true,
  run: async (_task, observe) => {
    await observe({
      status: "running",
      session: {
        sessionId: crypto.randomUUID(),
        agentKey: "chrys",
        workspacePath: "D:/work/payment",
      },
    });
    await new Promise((done) => setTimeout(done, 300));
    return "已经看过，原因写在会话里。";
  },
  notify: () => {},
});

let events: PendingTaskEvent[] = [];
let seq = 1000;
let announceEvents = () => {};
let announceStatus: (status: TriggerStatus) => void = () => {};
const drafts = new Map<string, string>();
const problems: Record<string, string> = {
  issues: "命令退出码 4：需要先运行 gh auth login",
};
const calls: { readonly name: string; readonly value: unknown }[] = [];
const statusOf = (taskId: string, minutes: number): TriggerStatus => ({
  taskId,
  isChecking: false,
  lastAt: now - 3 * minute,
  nextAt: minutes ? now + (minutes - 3) * minute : null,
  problem: problems[taskId] ?? null,
});
const minutesOf = (source: EventTrigger) =>
  "minutes" in source ? source.minutes : 0;
const host: TaskTriggersHost = {
  sync: (watches) => {
    calls.push({ name: "sync", value: watches.map(({ taskId }) => taskId) });
    return Promise.resolve(
      watches.map(({ taskId, source }) => statusOf(taskId, minutesOf(source))),
    );
  },
  check: (taskId) => {
    calls.push({ name: "check", value: taskId });
    announceStatus({ ...statusOf(taskId, 10), lastAt: Date.now() });
    return Promise.resolve(true);
  },
  tryOnce: ({ source }) =>
    source.kind === "command"
      ? Promise.reject(new Error("命令退出码 1：gh 不是可识别的命令"))
      : Promise.resolve([
          { id: "1", title: "支付回调偶发超时", isEvent: false },
          { id: "2", title: "退款金额显示为 0", isEvent: false },
        ]),
  view: () =>
    Promise.resolve({
      rows: [
        { id: "3", title: "支付回调偶发超时", isEvent: true },
        { id: "2", title: "登录页白屏", isEvent: false },
      ],
      log: [
        { at: now - 13 * minute, text: "读到 2 条，没有新的", tone: "info" },
        {
          at: now - 12 * minute,
          text: "新的：支付回调偶发超时",
          tone: "event",
        },
        { at: now - 3 * minute, text: "请求失败：503", tone: "error" },
      ],
    }),
  pending: () => {
    const heads = new Map<string, PendingTaskEvent>();
    for (const event of events)
      heads.set(event.taskId, {
        ...(heads.get(event.taskId) ?? event),
        waiting: events.filter(({ taskId }) => taskId === event.taskId).length,
      });
    return Promise.resolve([...heads.values()]);
  },
  finish: (seqs) => {
    events = events.filter((event) => !seqs.includes(event.seq));
    return Promise.resolve();
  },
  discard: (taskId) => {
    events = events.filter((event) => event.taskId !== taskId);
    return Promise.resolve();
  },
  setHeader: (taskId, header) => {
    calls.push({ name: "setHeader", value: [taskId, header] });
    return Promise.resolve();
  },
  forget: (taskId) => {
    calls.push({ name: "forget", value: taskId });
    return Promise.resolve();
  },
  draft: (taskId, script) => {
    if (script !== undefined) drafts.set(taskId, script);
    return Promise.resolve({
      folder: `D:/drafts/${taskId}`,
      script: drafts.get(taskId) ?? "",
    });
  },
  program: () => Promise.resolve("aaw"),
  listenStatus: (receive) => {
    announceStatus = receive;
    return Promise.resolve(() => {});
  },
  listenEvents: (receive) => {
    announceEvents = receive;
    return Promise.resolve(() => {});
  },
};

let receiveTurn: (event: {
  readonly type: "started" | "ended";
}) => void = () => {};
const sent: string[] = [];
const project = {
  projects: {
    workspace: createStore(() => ({
      ...emptyWorkspace,
      activePath: "D:/work/payment",
      pinnedPaths: ["D:/work/console", "D:/demo/console"],
    })),
  },
  sessions: {
      activity: createStore(() => ({ entries: {}, unreadReplies: {} })),
    backgroundPromptOptions: () => Promise.resolve({ models: [], efforts: [] }),
    openPluginSession: ({ cwd }: { cwd: string }) =>
      Promise.resolve({
        sessionId: "script-session",
        agentKey: "chrys",
        workspacePath: cwd,
      }),
    closePluginSession: () => Promise.resolve(),
    watchTurns: (_target: unknown, receive: typeof receiveTurn) => {
      receiveTurn = receive;
      return () => {};
    },
  },
  conversation: {
    send: (_target: unknown, text: string) => {
      sent.push(text);
      receiveTurn({ type: "started" });
      return true;
    },
    EmbeddedView: ({
      header,
      headerActions,
      emptyText,
    }: {
      header: React.ReactNode;
      headerActions: React.ReactNode;
      emptyText: string;
    }) => (
      <>
        <header className="flex min-h-10 items-center justify-between border-b border-line px-4">
          {header}
          {headerActions}
        </header>
        <p className="p-4 text-ui-sm text-ink-mute">{emptyText}</p>
      </>
    ),
  },
} as unknown as ProjectService;
const agents = {
  selectedId: "chrys",
  resolve: () => ({ displayName: "Chrys" }),
} as unknown as AgentsService;

const listener = createEventListener({ host, scheduler, notify: () => {} });
const assistant = createScriptAssistant({ host, project, scheduler });
const tasks = createEventTasks({ host, scheduler, listener, assistant });

const fixture = {
  calls,
  sent,
  tasks: () => scheduler.store.getState().tasks,
  push(taskId: string, titles: readonly string[]) {
    events.push(
      ...titles.map((title) => ({
        seq: ++seq,
        taskId,
        title,
        data: null,
        at: Date.now(),
        waiting: 1,
      })),
    );
    announceEvents();
  },
  finishScript(taskId: string, script: string) {
    drafts.set(taskId, script);
    receiveTurn({ type: "ended" });
  },
};
declare global {
  interface Window {
    tasksFixture: typeof fixture;
  }
}
window.tasksFixture = fixture;

scheduler.store.setState({ selected: params.get("task") });
void listener.sync();

createRoot(document.getElementById("root")!).render(
  <main className="flex h-screen bg-surface text-ink">
    <HintTooltip />
    <div className="flex w-64 shrink-0 flex-col bg-sidebar">
      <TaskSidebar scheduler={scheduler} events={tasks} />
    </div>
    <div className="min-w-0 flex-1">
      <TaskWorkspace
        scheduler={scheduler}
        project={project}
        agents={agents}
        openRun={() => Promise.resolve()}
        executors={[]}
        events={tasks}
      />
    </div>
  </main>,
);
