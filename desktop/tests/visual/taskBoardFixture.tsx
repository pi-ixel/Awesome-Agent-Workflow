/** 任务看板验收页：侧栏 + 看板 / 日历 / 时间线，带各种会话状态、日期与长标题。 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import {
  createBoard,
  type BoardData,
  type BoardTask,
} from "../../src/plugins/taskBoard/board/state.ts";
import {
  BoardSidebar,
  BoardWorkspace,
} from "../../src/plugins/taskBoard/ui/BoardViews.tsx";
import { createAssistantController } from "../../src/plugins/taskBoard/assistant/session.ts";
import { createEmbeddedSessionView } from "../../src/plugins/project/conversation/ui/EmbeddedSessionView.tsx";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import { addDays, toDateKey } from "../../src/plugins/taskBoard/board/dates.ts";
import type {
  ProjectService,
  SessionTurnEvent,
} from "../../src/plugins/project/service.ts";
import type { ToolRunner } from "../../src/plugins/taskBoard/types.ts";
import type { SessionActivity } from "../../src/plugins/project/types.ts";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle(
  "theme-warm",
  params.get("theme") !== "dark",
);
const repo = "D:/dev/aaw-desktop";
// 日期按今天算，三种到期提示每天都能看到。
const today = toDateKey(new Date());
const day = (offset: number) => addDays(today, offset);
const site = "D:/dev/company-site";
const link = (
  sessionId: string,
  title: string,
  linkedAt: number,
  workspacePath = repo,
) => ({
  workspacePath,
  agentKey: "chrys",
  sessionId,
  title,
  linkedAt,
});
const task = (
  id: string,
  column: BoardTask["column"],
  order: number,
  title: string,
  extra: Partial<BoardTask> = {},
): BoardTask => ({
  id,
  column,
  order,
  title,
  notes: "",
  project: repo,
  sessions: [],
  startDate: null,
  dueDate: null,
  createdAt: order,
  updatedAt: order,
  ...extra,
});
const tasks: BoardTask[] = params.has("empty")
  ? []
  : [
      task("a", "todo", 0, "整理 0.1.76 发布说明", {
        notes: "合并 #590 之后的修复，按功能分组",
        dueDate: day(0),
      }),
      task(
        "b",
        "todo",
        1,
        "评估把工作流引擎的节点重试策略改成指数退避，同时保证已有工作流的行为不变（需要和引擎组对齐）",
        { project: site, dueDate: day(1) },
      ),
      task("c", "todo", 2, "买咖啡豆", { project: null }),
      task("d", "doing", 0, "修复登录窗口在多显示器下的定位", {
        notes: "主屏缩放 150%，副屏 100%",
        sessions: [link("s-run", "修复登录窗口定位", 3)],
        startDate: day(-3),
        dueDate: day(4),
      }),
      task("e", "doing", 1, "给会话轨迹加导出", {
        sessions: [link("s-wait", "轨迹导出", 4)],
        dueDate: day(-2),
      }),
      task("f", "doing", 2, "首页改版", {
        project: site,
        sessions: [
          link("s-fail", "首页改版", 5, site),
          link("s-old", "首页改版（旧）", 1, site),
        ],
        startDate: day(2),
        dueDate: day(9),
      }),
      task("g", "doing", 3, "补充技能管理的回归用例", {
        sessions: [link("s-unread", "技能回归用例", 6)],
        dueDate: day(6),
      }),
      task("h", "done", 0, "升级 Tauri 到 2.9", {
        sessions: [link("s-done", "升级 Tauri", 2)],
        startDate: day(-8),
        dueDate: day(-4),
      }),
      task("i", "done", 1, "清理过期的远程项目缓存"),
    ];
let saved: BoardData = { version: 1, tasks };
const board = createBoard({
  read: () => JSON.stringify(saved),
  write: (data) => {
    saved = data;
    return Promise.resolve();
  },
});
const sent: unknown[] = [];
declare global {
  interface Window {
    taskBoardFixture: { board: typeof board; sent: unknown[] };
  }
}
window.taskBoardFixture = { board, sent };
const entry = (
  sessionId: string,
  project: string,
  status: SessionActivity["status"],
  unread = false,
): [string, SessionActivity] => [
  sessionId,
  {
    agentKey: "chrys",
    project,
    sessionId,
    status,
    unread,
    pending: 0,
    externallyManaged: true,
  },
];
const activity = createStore(() => ({
  entries: Object.fromEntries([
    entry("s-run", repo, "running"),
    entry("s-wait", repo, "waiting"),
    entry("s-fail", site, "failed"),
    entry("s-unread", repo, "completed", true),
    entry("s-done", repo, "completed"),
  ]),
  unreadReplies: {},
}));
const catalog = createStore(() => ({
  agentKey: "chrys",
  sessionsByPath: {
    [repo]: [
      { id: "s-x", title: "排查启动变慢", updatedAt: null },
      { id: "s-run", title: "修复登录窗口定位", updatedAt: null },
    ],
  },
  statusByPath: {},
}));
const workspace = createStore(() => ({
  activePath: repo,
  selectedPath: null,
  pinnedPaths: [site],
  recentWorkspaces: [{ path: repo, lastOpenedAt: "" }],
  projectFolders: {},
}));
const assistantSessionStore = createSessionStore();
let callBoardTool: ToolRunner = () => Promise.resolve("");
const assistantTurnListeners = new Set<(event: SessionTurnEvent) => void>();
const EmbeddedView = createEmbeddedSessionView({
  findStore: () => assistantSessionStore,
  send: (_target, text) => {
    assistantSessionStore.setState((state) => ({
      items: [
        ...state.items,
        {
          id: `u-${state.items.length + 1}`,
          kind: "user",
          text,
          createdAt: new Date().toISOString(),
        },
        {
          id: `t-${state.items.length + 2}`,
          kind: "tool",
          toolCallId: `tc-${state.items.length + 2}`,
          toolName: "board_create_task",
          title: "board_create_task",
          toolKind: "other",
          status: "completed",
          rawInput: { title: "补齐发布检查清单" },
          rawOutput: null,
          inputSummary: "",
          resultSummary: "已新建任务「补齐发布检查清单」",
          startedAt: Date.now(),
          endedAt: Date.now(),
        },
        {
          id: `a-${state.items.length + 3}`,
          kind: "assistant",
          text: "已帮你新建 1 条待办 **补齐发布检查清单**，并排到明天截止。",
          isStreaming: false,
          createdAt: new Date().toISOString(),
        },
      ],
    }));
    void callBoardTool("board_create_task", {});
    return true;
  },
  cancel: () => {},
});

const project = {
  projects: { workspace },
  sessions: {
    activity,
    catalog,
    preloadSessionList: () => Promise.resolve(),
    openPluginSession: () =>
      Promise.resolve({
        workspacePath: repo,
        agentKey: "chrys",
        sessionId: "assistant-fixture",
      }),
    closePluginSession: () => {
      assistantSessionStore.setState({ items: [], isAgentRunning: false });
      return Promise.resolve();
    },
    watchEvents: () => () => {},
    watchTurns: (
      _target: unknown,
      listener: (event: SessionTurnEvent) => void,
    ) => {
      assistantTurnListeners.add(listener);
      return () => assistantTurnListeners.delete(listener);
    },
    backgroundPromptOptions: () =>
      Promise.resolve({
        models: [{ value: "glm-5", label: "GLM-5" }],
        efforts: [],
      }),
  },
  conversation: {
    EmbeddedView,
    send: (
      _target: unknown,
      text: string,
      _attachments?: unknown,
      options?: { display?: unknown },
    ) => {
      for (const listener of assistantTurnListeners)
        listener({ type: "started" });
      assistantSessionStore.setState((state) => ({
        items: [
          ...state.items,
          {
            id: `u-${state.items.length + 1}`,
            kind: "user",
            text,
            display: options?.display as never,
            createdAt: new Date().toISOString(),
          },
          {
            id: `t-${state.items.length + 2}`,
            kind: "tool",
            toolCallId: `tc-${state.items.length + 2}`,
            toolName: "board_list_tasks",
            title: "board_list_tasks",
            toolKind: "other",
            status: "completed",
            rawInput: { column: "open" },
            rawOutput: null,
            inputSummary: "",
            resultSummary: "共 7 条未完成任务",
            startedAt: Date.now(),
            endedAt: Date.now(),
          },
          {
            id: `a-${state.items.length + 3}`,
            kind: "assistant",
            text: "今天优先处理这 3 件事：\n\n1. **给会话轨迹加导出**（逾期 2 天 · 会话待处理）\n2. **首页改版**（会话出错，建议先看失败原因）\n3. **整理 0.1.76 发布说明**（今天到期）",
            isStreaming: false,
            createdAt: new Date().toISOString(),
          },
        ],
        isAgentRunning: false,
      }));
      void callBoardTool("board_create_task", {}).then(() => {
        for (const listener of assistantTurnListeners)
          listener({
            type: "ended",
            outcome: "completed",
            stopReason: null,
            error: null,
          });
      });
      return true;
    },
    cancel: () => {},
  },
} as unknown as ProjectService;

const assistant = createAssistantController({
  board,
  project,
  bindBoardTools: (run) => {
    callBoardTool = run;
    return Promise.resolve({
      server: { type: "http", name: "board", url: "", headers: [] },
      release: () => Promise.resolve(),
    });
  },
  runTool: async (_name, _args, _target, onMutated) => {
    const id = await board.create({
      title: "补齐发布检查清单",
      project: repo,
      dueDate: day(1),
    });
    onMutated([id]);
    return "";
  },
});
// 默认是打开了 Supervisor 的样子；no-supervisor 看关闭时。
board.store.setState({ hasSupervisor: !params.has("no-supervisor") });
const view = params.get("view");
if (view === "calendar" || view === "timeline") board.store.setState({ view });
if (params.get("calendar") === "week")
  board.store.setState({ calendarMode: "week" });
if (params.get("filter") === "site")
  board.store.setState({ filter: { kind: "project", path: site } });
if (params.get("assistant") === "1")
  board.store.setState({ assistantOpen: true });

if (!params.has("empty"))
  board.store.setState({
    followUps: {
      e: { id: "follow-e", label: "等你处理", isOpen: true },
      g: { id: "follow-g", label: "待你验收", isOpen: true },
      h: { id: "follow-h", label: "已完成", isOpen: false },
    },
  });

createRoot(document.getElementById("root")!).render(
  <div className="flex h-dvh bg-base text-ink">
    <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sidebar">
      <BoardSidebar board={board} project={project} />
    </aside>
    <main className="min-w-0 flex-1">
      <BoardWorkspace
        board={board}
        project={project}
        assistant={assistant}
        supervisor={{
          handOver: (taskId) => {
            board.store.setState(({ followUps }) => ({
              followUps: {
                ...followUps,
                [taskId]: { id: taskId, label: "等你确认", isOpen: true },
              },
            }));
            return Promise.resolve();
          },
          openFollowUp: (id) => {
            sent.push({ followUp: id });
          },
        }}
        dispatch={(taskId, workspacePath) => {
          const task = board.store
            .getState()
            .tasks.find((item) => item.id === taskId)!;
          const path = task.project ?? workspacePath!;
          sent.push({
            taskId,
            workspacePath: path,
            prompt: [task.title, task.notes].filter(Boolean).join("\n\n"),
          });
          return board.link(
            taskId,
            {
              workspacePath: path,
              agentKey: "chrys",
              sessionId: `s-new-${sent.length}`,
              title: "新会话",
            },
            true,
          );
        }}
        openSession={(target) => {
          sent.push({ open: target.sessionId });
          return Promise.resolve();
        }}
      />
    </main>
    <HintTooltip />
  </div>,
);
