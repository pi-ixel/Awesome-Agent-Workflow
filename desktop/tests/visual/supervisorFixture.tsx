/** Supervisor 验收页：侧栏、跟进项列表、详情和对话，覆盖每种状态与长文字。 */
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import { createEmbeddedSessionView } from "../../src/plugins/project/conversation/ui/EmbeddedSessionView.tsx";
import { createBoard } from "../../src/plugins/taskBoard/board/state.ts";
import { createHomeChat } from "../../src/plugins/supervisor/chat/homeChat.ts";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import { SessionView } from "../../src/plugins/project/conversation/ui/SessionView.tsx";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import { ProjectPreferencesContext } from "../../src/plugins/project/ui/preferencesView.tsx";
import type { SessionStatusViewState } from "../../src/plugins/project/types.ts";
import { createTestProjectPreferences } from "../helpers/projectPreferences.tsx";
import { createFollowUpEngine } from "../../src/plugins/supervisor/followUps/engine.ts";
import { createConsultant } from "../../src/plugins/supervisor/sessions/consult.ts";
import { createWorkflowSource } from "../../src/plugins/supervisor/workflows/source.ts";
import { createSessionFinder } from "../../src/plugins/supervisor/sessions/finder.ts";
import { pathKey } from "../../src/shared/panelPaths.ts";
import type { SessionSearchHit } from "../../src/plugins/host/types.ts";
import {
  createFollowUpStore,
  type FollowUp,
} from "../../src/plugins/supervisor/followUps/state.ts";
import { createOverseer } from "../../src/plugins/supervisor/oversight/overseer.ts";
import { createLedger } from "../../src/plugins/supervisor/ledger/ledger.ts";
import {
  createScheduler,
  type TaskData,
} from "../../src/plugins/scheduledTasks/scheduler/state.ts";
import {
  nextOccurrence,
  scheduleText,
} from "../../src/plugins/scheduledTasks/scheduler/schedule.ts";
import { TaskEditor } from "../../src/plugins/scheduledTasks/ui/TaskViews.tsx";
import { SupervisorSidebar } from "../../src/plugins/supervisor/ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "../../src/plugins/supervisor/ui/SupervisorWorkspace.tsx";
import { SupervisorUiContext } from "../../src/plugins/supervisor/ui/supervisorHooks.ts";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle(
  "theme-warm",
  params.get("theme") !== "dark",
);
const web = "D:/dev/aaw-desktop";
/** Supervisor 自己的工作目录。 */
const home = "C:/Users/me/AppData/Local/aaw/supervisor";
const site = "D:/dev/company-site";
const docs = "D:/dev/docs";
const at = Date.now() - 600_000;
let sequence = 0;
const item = (
  id: string,
  title: string,
  extra: Partial<FollowUp>,
): FollowUp => ({
  id,
  title,
  goal: title,
  criteria: "",
  project: web,
  reason: "",
  origin: "手动新建",
  taskId: null,
  status: "proposed",
  note: "",
  createdAt: at + ++sequence,
  trace: [{ at, kind: "user", text: "新建跟进项" }],
  ...extra,
});
const session = (sessionId: string, workspacePath = web) => ({
  workspacePath,
  agentKey: "chrys",
  agentId: "chrys",
  sessionId,
});
const items: FollowUp[] = params.has("empty")
  ? []
  : [
      item("propose", "修登录页报错", {
        goal: "登录页点提交时报 500",
        criteria: "登录测试通过\n连续提交两次不再报错",
        reason: "报错来自登录接口",
        origin: "你说：把登录页的报错修了，测试通过才算完",
        taskId: "task",
        trace: [{ at, kind: "supervisor", text: "Supervisor 整理成跟进项" }],
        arrangement: {
          workspacePath: web,
          agentId: "chrys",
          sessionId: "h-login",
          title: "修登录页表单校验",
          updatedAt: at - 6 * 86_400_000,
        },
      }),
      item(
        "long",
        "评估把工作流引擎的节点重试策略改成指数退避，同时保证已有工作流的行为不变（需要和引擎组对齐）",
        {
          project: null,
          goal: "在工作流引擎里把固定间隔重试换成指数退避，上限 5 分钟；已有工作流不改配置也能照旧运行，正在跑的不受影响。改动之前先给出对现有 12 个预置工作流的影响结论，拿不准的列出来由引擎组确认。",
          criteria:
            "给出结论和迁移步骤\n已有工作流的重试次数和总时长不变\n引擎测试全部通过\n文档写明新的默认值\n列出需要引擎组确认的事",
        },
      ),
      item("wait", "升级依赖", {
        project: docs,
        status: "attention",
        attention: "waiting",
        note: "会话在等你授权或回答",
        session: session("s-wait", docs),
      }),
      item("flow", "订单列表支持导出表格", {
        project: "D:/dev/orders",
        status: "attention",
        attention: "waiting",
        note: "「写设计」等你确认",
        workflow: { id: "aaw-dev", entry: "dev", name: "AAW 轻量开发" },
        run: { project: "D:/dev/orders", runId: "run-export" },
        reason: "要先定导出格式，再开发和检查",
        trace: [
          { at, kind: "supervisor", text: "Supervisor 整理成跟进项" },
          { at: at + 1000, kind: "user", text: "确认开始" },
          {
            at: at + 1000,
            kind: "system",
            text: "开始，用工作流「AAW 轻量开发」",
          },
          { at: at + 9000, kind: "session", text: "做到「写设计」" },
          { at: at + 90_000, kind: "session", text: "「写设计」等你确认" },
        ],
      }),
      item("ask", "加铂金会员折扣", {
        project: "D:/dev/price",
        status: "attention",
        attention: "waiting",
        isAsking: true,
        note: "铂金会员打几折？现在黄金 9 折、白银 95 折，可选 85 折或 88 折",
        session: session("s-ask", "D:/dev/price"),
      }),
      item("stopped", "清理旧脚本", {
        project: "D:/dev/scripts",
        status: "review",
        result: { text: "删了 4 个没人用的脚本", isReported: false },
        session: session("s-stopped", "D:/dev/scripts"),
      }),
      item("fail", "首页改版", {
        project: "D:/dev/landing",
        status: "attention",
        attention: "failed",
        note: "网络断开",
        session: session("s-fail", "D:/dev/landing"),
      }),
      item("review", "补充技能管理的回归用例", {
        project: "D:/dev/skills",
        status: "review",
        criteria: "新增用例全部通过",
        result: {
          text: "补了 6 个用例，覆盖安装、升级和卸载",
          evidence: "npm test 142 个全部通过",
          isReported: true,
        },
        session: session("s-review", "D:/dev/skills"),
        trace: [
          { at, kind: "user", text: "新建跟进项" },
          { at: at + 1000, kind: "user", text: "确认开始" },
          { at: at + 2000, kind: "system", text: "开始，新建会话" },
          {
            at: at + 3000,
            kind: "user",
            text: "在会话里发消息：卸载也要测",
            isIntervention: true,
          },
          {
            at: at + 3500,
            kind: "session",
            text: "汇报结果：补了 6 个用例，覆盖安装、升级和卸载；npm test 142 个全部通过",
          },
          { at: at + 4000, kind: "session", text: "会话停下，等待验收" },
        ],
      }),
      item("run", "整理接口文档", {
        project: site,
        status: "running",
        note: "已整理 12 个接口，还剩 5 个",
        session: session("s-run", site),
      }),
      item("queue", "接口文档加示例", {
        project: site,
        status: "queued",
        queuedAt: at,
      }),
      item("done", "清理过期缓存", {
        status: "done",
        outcome: "completed",
        result: { text: "已清理 3.2 GB", isReported: true },
      }),
    ];

if (params.has("overseen")) {
  const patch = (id: string, extra: Partial<FollowUp>) => {
    const index = items.findIndex((entry) => entry.id === id);
    items[index] = { ...items[index]!, ...extra };
  };
  const look = (sessionId: string) => ({
    ...session(sessionId),
    id: `look-${sessionId}`,
  });
  patch("stopped", { pendingLook: "stopped" });
  patch("run", { isTakenOver: true });
  patch("fail", {
    attention: "stalled",
    note: "最后一次有动静是 10:24",
    advice:
      "卡在等开发服务器启动，端口 5173 被别的程序占着。建议关掉占用的程序后让它重试。",
    look: look("l-fail"),
  });
  patch("ask", {
    adviceCategory: "折扣比例",
    advice:
      "目标里没写折扣。按黄金 9 折、白银 95 折的间隔看，85 折更顺，建议选 85 折。",
    suggestedReply: "打 85 折",
    look: look("l-ask"),
  });
  patch("review", {
    advice:
      "三条完成标准都对上了，测试记录里是 142 个通过。卸载后的残留目录没有用例覆盖，不影响验收。",
    look: look("l-review"),
    rounds: 1,
  });
  patch("run", {
    decisions: [
      {
        id: "d-answer",
        at: at + 30_000,
        kind: "answer",
        text: "变量叫 discountRate，和现有的 taxRate 一个写法",
        basis: "默认处理：常规的自己定",
        category: "变量命名",
      },
    ],
  });
  items.push(
    item("settled", "订单导出加日期筛选", {
      project: site,
      status: "done",
      outcome: "completed",
      session: session("s-settled", site),
      result: {
        text: "导出可以按下单日期筛选，文件名带上日期范围",
        evidence: "新增 4 个用例，全部测试通过",
        isReported: true,
      },
      decisions: [
        {
          id: "d-settled",
          at: at + 60_000,
          kind: "complete",
          text: "日期筛选做好了：4 个新用例和全部测试都通过，导出的文件也看过",
          basis: "完成标准：测试全部通过",
          category: "测试全过即可验收的改动",
        },
      ],
    }),
  );
}

const chat = createSessionStore();
const activity = createStore(() => ({
  entries: {
    busy: {
      agentKey: "chrys",
      project: web,
      sessionId: "h-busy",
      status: "running",
      unread: false,
      pending: 0,
    },
  },
}));
const opened: string[] = [];
const workspace = createStore(() => ({
  activePath: web,
  selectedPath: null,
  pinnedPaths: [site, docs],
  recentWorkspaces: [],
  projectFolders: {},
}));
const foreground = createProjectForeground();
foreground.view.session.setState({ agentKey: "chrys", isBound: true });
const focusHome = (sessionId: string) => {
  workspace.setState({ activePath: home });
  foreground.view.session.setState({ activeSessionId: sessionId });
};
const project = {
  projects: {
    workspace,
  },
  sessions: {
    activity,
    groups: createStore(() => ({
      byPath: {
        [pathKey(web)]: [
          {
            id: "run",
            title: "登录接口改造",
            status: "completed",
            members: [
              { sessionId: "h-design", title: "设计" },
              { sessionId: "h-code", title: "开发" },
            ],
          },
        ],
      },
    })),
    catalog: createStore(() => ({ agentKey: "chrys", sessionsByPath: {} })),
    openPluginSession: (request: { readonly workspacePath: string }) =>
      Promise.resolve({
        workspacePath: request.workspacePath,
        agentKey: "chrys",
        sessionId: `s-new-${++sequence}`,
      }),
    forkPluginSession: () =>
      Promise.reject(new Error("当前 Agent 不支持会话分支")),
    askSessionCopy: ({ sessionId }: { readonly sessionId: string }) =>
      sessionId === "h-busy"
        ? Promise.reject(new Error("原会话正在运行"))
        : new Promise((resolve) =>
            setTimeout(
              () =>
                resolve(
                  "提交接口在网关超时后会自动重试，所以按订单号去重，第二次直接返回第一次的结果。\n当时没有覆盖换设备重复提交的情况。",
                ),
              300,
            ),
          ),
    pluginSessionReady: () => Promise.resolve(),
    closePluginSession: () => Promise.resolve(),
    lendForeground: () => () => workspace.setState({ activePath: web }),
    openSessionFromEntry: (_path: string, sessionId: string) => {
      opened.push(sessionId);
      focusHome(sessionId);
      return Promise.resolve();
    },
    startNewSession: () => {
      focusHome("h-new");
      return Promise.resolve({ ok: true });
    },
    watchTurns: () => () => {},
    watchEvents: () => () => {},
    readLiveSession: () => undefined,
    backgroundPromptOptions: () => Promise.resolve({ models: [], efforts: [] }),
  },
  conversation: {
    EmbeddedView: createEmbeddedSessionView({
      findStore: () => chat,
      send: () => true,
      cancel: () => {},
    }),
    send: () => true,
    cancel: () => {},
    foreground: foreground.snapshot,
  },
  drafts: { composer: { prefill: () => true } },
} as unknown as ProjectService;
const homeChat = createHomeChat({
  project,
  storage: localStorage,
  selectedAgentKey: () => "chrys",
});
if (!params.has("no-home")) homeChat.state.setState({ home });
/** 真实的主会话视图：和项目会话页同一个组件，只是开在 Supervisor 自己的目录里。 */
const conversationBinding = {
  project: {
    projects: { workspace },
    drafts: {},
    interactions: {
      forms: createStore(() => ({ pending: [] })),
    },
    sessions: {},
    conversation: {
      foreground: foreground.snapshot,
      send: (_owner: unknown, text: string) =>
        foreground.view.session.getState().sendPrompt(text),
      statusView: createStore<SessionStatusViewState>(() => ({ mode: "mini" })),
      setStatusMode: () => {},
    },
  },
  navigation: {
    page: createStore(() => ({
      contextPath: home,
      conversationPage: true,
      overlayOpen: false,
    })),
  },
  isActive: () => true,
} as unknown as ProjectViewBinding;
const preferences = createTestProjectPreferences();
const conversationView = createStore(() => ({
  View: ({
    draftPrompts,
  }: {
    readonly draftPrompts?: readonly { label: string; text: string }[];
  }) => (
    <ProjectViewContext.Provider value={conversationBinding}>
      <ProjectPreferencesContext.Provider value={preferences}>
        <SessionView draftPrompts={draftPrompts} />
      </ProjectPreferencesContext.Provider>
    </ProjectViewContext.Provider>
  ),
}));

const board = createBoard({
  read: () =>
    JSON.stringify({
      version: 1,
      tasks: [
        {
          id: "task",
          title: "修登录页报错",
          notes: "",
          column: "todo",
          order: 0,
          project: web,
          sessions: [],
          startDate: null,
          dueDate: null,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
    }),
  write: () => Promise.resolve(),
});
const isBroken = params.has("broken");
const followUps = createFollowUpStore({
  read: () =>
    isBroken ? '{"items":[{}]}' : JSON.stringify({ version: 1, items }),
  write: () =>
    params.has("unsaved")
      ? Promise.reject(new Error("磁盘已满"))
      : Promise.resolve(),
});
// 读取时运行中的会被当作上次退出时中断；这里要看运行中的样子。
if (!isBroken) followUps.store.setState({ items });
const hit = (
  sessionId: string,
  title: string,
  days: number,
  extra: Partial<SessionSearchHit> = {},
): SessionSearchHit => ({
  agentId: "chrys",
  project: pathKey(web),
  sessionId,
  title,
  isArchived: false,
  updatedAt: new Date(at - days * 86_400_000).toISOString(),
  cwd: null,
  totalTurns: 6,
  snippet: null,
  turn: null,
  editedFiles: [],
  ...extra,
});
const hits = params.has("nosessions")
  ? []
  : [
      hit("h-login", "修登录页表单校验", 6, {
        editedFiles: ["src/login/form.ts"],
      }),
      hit("h-design", "登录接口改造 · 设计", 20),
      hit("h-code", "登录接口改造 · 开发", 19),
      hit("h-busy", "给登录页补测试", 0),
      hit(
        "h-long",
        "把登录、注册、找回密码三个页面的表单校验规则统一到同一份配置里",
        41,
        { isArchived: true },
      ),
    ];
const finder = createSessionFinder({
  search: ({ query, sessionIds }) => {
    const found = hits
      .filter((entry) => !sessionIds || sessionIds.includes(entry.sessionId))
      .filter((entry) => !query || entry.title.includes(query))
      .map((entry) =>
        query
          ? {
              ...entry,
              snippet: `……接口返回 500 是因为${query}时会话已过期，先刷新令牌再重试……`,
              turn: 2,
            }
          : entry,
      );
    return Promise.resolve({ total: found.length, hits: found });
  },
  project,
  projects: () => [{ path: web }],
  items: () => followUps.store.getState().items,
  agent: (id) => ({ key: id, name: "Chrys" }),
  contextUsage: ({ session: id }) =>
    Promise.resolve(id === "h-long" ? null : { capacity: 100, used: 41 }),
  git: {
    status: (root) =>
      Promise.resolve({
        repoRoot: root,
        changes: [{ path: "src/login/form.ts" }],
      } as never),
  },
});
const workflows = createWorkflowSource();
if (!params.has("noworkflows"))
  workflows.attach({
    options: createStore(() => [
      {
        workflowId: "aaw-dev",
        entry: "dev",
        name: "AAW 轻量开发",
        description: "写设计、开发、评审和验证，适合一次独立的功能改动",
      },
      {
        workflowId: "aaw-enterprise",
        entry: "sr",
        name: "AAW 企业开发：从需求开始",
        description: "按企业流程拆分需求、设计、开发和归档",
      },
    ]),
    start: () => Promise.resolve({ runId: "run-new", warnings: [] }),
    resume: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    open: (_project, runId) => void opened.push(runId),
    statusOf: () => undefined,
    subscribe: () => () => {},
    outcome: () => Promise.resolve({ text: "", evidence: "", reason: "" }),
  });
const engine = createFollowUpEngine({
  workflows,
  followUps,
  project,
  agentId: () => "chrys",
  isExiting: () => false,
});
const consultant = createConsultant({
  project,
  readTurns: () =>
    Promise.resolve([
      {
        turn: 4,
        user: "登录接口为什么要重试",
        assistant: "令牌过期时第一次请求会失败，所以先刷新令牌再重试一次。",
        toolCount: 0,
        failedTools: 0,
        editedFiles: [],
      },
    ]),
});
const trigger = (id: string, text: string) => ({
  trigger: { id, text, agentId: "chrys", sessionId: "s" },
});
const ledgerLines = [
  {
    id: "r1",
    at: at - 86_400_000,
    by: "supervisor",
    source: "tool",
    title: "新建任务",
    status: "done",
    isAction: true,
    ...trigger("a", "记一下：周五前把发布说明写完"),
    changes: [
      {
        kind: "task",
        id: "gone",
        title: "写发布说明",
        isNew: true,
        fields: [
          { name: "名称", before: "", after: "写发布说明" },
          { name: "状态", before: "", after: "待办" },
          { name: "截止日", before: "", after: "2026-12-18" },
        ],
      },
    ],
  },
  {
    id: "r2",
    at: at - 60_000,
    by: "supervisor",
    source: "tool",
    title: "修改任务",
    status: "done",
    isAction: true,
    ...trigger("b", "登录页的报错改成今天做，顺便把没用的截图删掉"),
    changes: [
      {
        kind: "task",
        id: "task",
        title: "修登录页报错",
        fields: [{ name: "截止日", before: "2026-12-18", after: "2026-12-14" }],
      },
    ],
  },
  {
    id: "r3",
    at: at - 50_000,
    by: "supervisor",
    source: "seen",
    title: "删除文件：docs/old.png",
    status: "done",
    isAction: true,
    input: '{"path":"docs/old.png"}',
    ...trigger("b", "登录页的报错改成今天做，顺便把没用的截图删掉"),
  },
  {
    id: "r4",
    at: at - 40_000,
    by: "supervisor",
    source: "tool",
    title: "查找会话",
    status: "done",
    ...trigger("b", "登录页的报错改成今天做，顺便把没用的截图删掉"),
  },
  {
    id: "r5",
    at: at - 30_000,
    by: "supervisor",
    source: "self",
    title: "运行 npm test",
    status: "done",
    isAction: true,
    project: web,
    basis: "许可：运行测试",
    output: "142 个全部通过",
    ...trigger("c", "测试现在过不过？"),
  },
].map((entry) => JSON.stringify(entry));
const environments = [
  { key: "opencode/gpt-5", label: "OpenCode · GPT-5" },
  { key: "chrys/glm-4.6", label: "Chrys · GLM-4.6" },
];
const stancePermission = (id: string, index: number, stance: string) => ({
  id,
  action: stance,
  scope: "stance",
  environment: environments[index],
  stance,
  project: null,
  reason: "",
  status: "allowed",
  askedAt: at,
});
const ledger = createLedger({
  append: () =>
    params.has("unsaved")
      ? Promise.reject(new Error("磁盘已满"))
      : Promise.resolve(),
  read: () =>
    Promise.resolve({
      lines: params.has("empty") ? [] : ledgerLines,
      hasMore: false,
    }),
  readPermissions: () =>
    params.has("overseen") && !params.has("ledger")
      ? JSON.stringify({
          version: 1,
          environments,
          permissions: [stancePermission("p-routine", 0, "routine")],
        })
      : params.has("ledger") && !params.has("empty")
        ? JSON.stringify({
            version: 1,
            environments,
            permissions: [
              stancePermission("p-routine", 0, "routine"),
              {
                id: "p-rule-request",
                action: "测试全过即可验收的改动",
                scope: "decision",
                project: null,
                reason: "最近 12 次这类验收你都直接通过了",
                status: "pending",
                askedAt: at,
              },
              {
                id: "p-rule-allow",
                action: "变量命名",
                scope: "decision",
                project: null,
                reason: "来自「会员折扣」",
                status: "allowed",
                askedAt: at,
                decidedAt: at,
              },
              {
                id: "p-rule-ask",
                action: "改动数据库结构",
                scope: "decision",
                isAsk: true,
                project: null,
                reason: "",
                status: "allowed",
                askedAt: at,
                decidedAt: at - 1,
              },
              {
                id: "p1",
                action: "把 supervisor/iteration-2 分支推送到公司仓库",
                project: web,
                reason: "周报里要附上分支链接，推送后同事才能打开",
                status: "pending",
                askedAt: at,
              },
              {
                id: "p2",
                action: "运行测试",
                project: web,
                reason: "",
                status: "allowed",
                askedAt: at,
              },
              {
                id: "p3",
                action: "清空回收站里的旧安装包",
                project: null,
                reason: "",
                status: "allowed",
                isOnce: true,
                askedAt: at,
              },
            ],
          })
        : null,
  writePermissions: () => Promise.resolve(),
});
const overseer = createOverseer({
  followUps,
  engine,
  run: () => new Promise(() => {}),
  cancel: () => {},
  agentId: () => "chrys",
  isExiting: () => false,
  ledger,
  environmentOf: () => environments[0]!,
  read: () =>
    params.has("overseen")
      ? JSON.stringify({
          isOn: true,
          dailyLimit: 30,
          day: new Date().toDateString(),
          used: 3,
        })
      : null,
  write: () => {},
});
void ledger.load();
followUps.store.setState({ page: params.has("brief") ? "brief" : "followUps" });
if (params.has("ledger")) followUps.store.setState({ page: "ledger" });
if (params.has("schedules")) followUps.store.setState({ page: "schedules" });

const rule = {
  executor: "supervisor",
  project: "",
  agent: "",
  notifications: "all" as const,
  enabled: true,
  deleted: false,
  cursor: Date.now(),
};
const runSession = (sessionId: string) => ({
  agentId: "chrys",
  session: { workspacePath: home, agentKey: "chrys", sessionId },
});
const day = 86_400_000;
const schedules: TaskData = params.has("empty")
  ? { tasks: [], runs: [] }
  : {
      tasks: [
        {
          ...rule,
          id: "daily",
          name: "写日报",
          prompt: "写今天的日报，按项目分组",
          schedule: {
            kind: "weekly",
            weekdays: [1, 2, 3, 4, 5],
            time: "18:00",
            timeZone: "local",
          },
        },
        {
          ...rule,
          id: "check",
          name: "检查各项目没提交的改动，列出放了三天以上还没有人处理的分支和文件",
          prompt: "检查没提交的改动",
          schedule: { kind: "daily", time: "09:00", timeZone: "local" },
        },
        {
          ...rule,
          id: "weekly",
          name: "汇总周报",
          prompt: "写本周的周报",
          enabled: false,
          schedule: {
            kind: "weekly",
            weekdays: [5],
            time: "17:30",
            timeZone: "local",
          },
        },
      ],
      runs: [
        {
          id: "run-now",
          taskId: "check",
          at: at + 500_000,
          status: "running",
          ...runSession("run-now"),
        },
        {
          id: "run-late",
          taskId: "daily",
          at: at - day,
          status: "success",
          unread: true,
          isLate: true,
          missedBefore: 2,
          result:
            "### 今日进展与已完成\n\n- **aaw-desktop**：修好登录页报错，连续提交两次不再出现 500；测试全部通过\n- **company-site**：整理了 12 个接口的文档，还剩 5 个\n\n### 进行中与卡点\n\n- 首页改版：执行时网络断开，等你决定是否重试\n\n### 明日计划\n\n1. 补完剩下 5 个接口的文档\n2. 验收技能管理的回归用例",
          ...runSession("run-late"),
        },
        {
          id: "run-wait",
          taskId: "check",
          at: at - day - 3_600_000,
          status: "waiting",
          ...runSession("run-wait"),
        },
        {
          id: "run-failed",
          taskId: "check",
          at: at - 2 * day,
          status: "failed",
          error: "切换 Agent 时中断",
          ...runSession("run-failed"),
        },
      ],
    };
const scheduler = createScheduler({
  read: () => ({ tasks: schedules.tasks, runs: [] }),
  write: () => Promise.resolve(),
  eligible: () => true,
  hasExecutor: () => true,
  run: () => new Promise(() => {}),
  notify: () => {},
});
// 读取时运行中的会被当作上次退出时中断；这里要看运行中的样子。
scheduler.store.setState({ runs: schedules.runs });
if (params.has("detail"))
  followUps.store.setState({ detail: params.get("detail") });

declare global {
  interface Window {
    supervisorFixture: { opened: string[] };
  }
}
window.supervisorFixture = { opened };

createRoot(document.getElementById("root")!).render(
  <SupervisorUiContext
    value={{
      store: followUps.store,
      engine,
      overseer,
      openLookChat: ({ look }) => {
        opened.push(look!.sessionId);
        return Promise.resolve();
      },
      ledger,
      decide: async (id, choice) => {
        await ledger.decide(id, choice);
      },
      scheduledTasks: {
        ...scheduler,
        scheduleText,
        nextAt: (task) =>
          task.enabled
            ? (nextOccurrence(task.schedule, Date.now())?.at ?? null)
            : null,
        TaskEditor: (props) => (
          <TaskEditor
            {...props}
            scheduler={scheduler}
            project={project}
            agents={
              {
                selectedId: "chrys",
                configuration: createStore(() => ({ activeAgentId: "chrys" })),
              } as never
            }
            executors={[]}
          />
        ),
      },
      openRunChat: (run) => homeChat.show(run.session!),
      finder,
      consultant,
      workflows,
      openArranged: ({ sessionId }) => {
        opened.push(sessionId);
        return Promise.resolve();
      },
      project,
      taskBoard: { store: board.store },
      chat: homeChat,
      conversationView,
      openSession: ({ sessionId }) => {
        opened.push(sessionId);
        return Promise.resolve();
      },
      openTask: (id) => opened.push(id),
    }}
  >
    <div className="flex h-dvh bg-base text-ink">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sidebar">
        <SupervisorSidebar />
      </aside>
      <main className="min-w-0 flex-1">
        <SupervisorWorkspace />
      </main>
      <HintTooltip />
    </div>
  </SupervisorUiContext>,
);
