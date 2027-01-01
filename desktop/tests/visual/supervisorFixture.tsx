/** Supervisor 验收页：侧栏、首页、事项、设置和运行记录，覆盖每种状态与长文字。 */
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { createStore } from "zustand";
import { HintTooltip } from "../../src/shared/ui/controls/HintTooltip.tsx";
import type {
  PendingConversationProps,
  ProjectConversationViewProps,
  ProjectService,
  SessionDoing,
} from "../../src/plugins/project/service.ts";
import { createBoard } from "../../src/plugins/taskBoard/board/state.ts";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import { PendingConversation } from "../../src/plugins/project/conversation/ui/PendingConversation.tsx";
import { SessionView } from "../../src/plugins/project/conversation/ui/SessionView.tsx";
import { registerToolLabel } from "../../src/plugins/project/conversation/ui/workflowToolLabel.ts";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import { ProjectPreferencesContext } from "../../src/plugins/project/ui/preferencesView.tsx";
import type {
  SessionItem,
  UserMessageItem,
} from "../../src/plugins/project/conversation/types.ts";
import type { ComposerPrefillListener } from "../../src/plugins/project/composer/types.ts";
import type { SessionStatusViewState } from "../../src/plugins/project/types.ts";
import type { Breach } from "../../src/plugins/supervisor/bots/breaches.ts";
import { createBotConfig } from "../../src/plugins/supervisor/bots/config.ts";
import { createBotLifecycle } from "../../src/plugins/supervisor/bots/lifecycle.ts";
import { createStanding } from "../../src/plugins/supervisor/bots/standing.ts";
import { mainBot } from "../../src/plugins/supervisor/bots/model.ts";
import { createBots } from "../../src/plugins/supervisor/bots/store.ts";
import { createChat } from "../../src/plugins/supervisor/chat/chat.ts";
import {
  asksOf,
  createLedger,
} from "../../src/plugins/supervisor/ledger/ledger.ts";
import { ownToolTitle } from "../../src/plugins/supervisor/ledger/recorder.ts";
import { createMatterActions } from "../../src/plugins/supervisor/matters/actions.ts";
import {
  statusOf,
  type Matter,
  type Work,
} from "../../src/plugins/supervisor/matters/model.ts";
import { createMatterStore } from "../../src/plugins/supervisor/matters/store.ts";
import {
  createRuns,
  type RunRecord,
} from "../../src/plugins/supervisor/runs/runs.ts";
import {
  createSettings,
  defaultSettings,
} from "../../src/plugins/supervisor/settings/settings.ts";
import { executorOf } from "../../src/plugins/supervisor/schedules/executor.ts";
import { createMemoryDocs } from "../../src/plugins/supervisor/storage/docs.ts";
import {
  createThreads,
  type Segment,
} from "../../src/plugins/supervisor/threads/threads.ts";
import { createWorkflowSource } from "../../src/plugins/supervisor/workflows/source.ts";
import { createWorkRunner } from "../../src/plugins/supervisor/works/runner.ts";
import { createPlans } from "../../src/plugins/supervisor/bots/plans.ts";
import { createCreation } from "../../src/plugins/supervisor/ui/create/creation.ts";
import {
  ideas,
  planThread,
  releasePlan,
  revisedPlan,
} from "./supervisorPlanSample.ts";
import {
  ProgressTab,
  ProjectLead,
  RunTab,
} from "../../src/plugins/supervisor/ui/panels.tsx";
import {
  createPlace,
  progressPanel,
  runPanel,
} from "../../src/plugins/supervisor/ui/place.ts";
import { createView } from "../../src/plugins/supervisor/ui/view.ts";
import type { DocumentsService } from "../../src/plugins/documents/service.ts";
import { ConversationDocumentContext } from "../../src/plugins/project/conversation/ui/documentView.ts";
import type { WorkbenchService } from "../../src/plugins/workbench/service.ts";
import ContentArea from "../../src/plugins/workbench/ui/ContentArea.tsx";
import { WorkbenchContext } from "../../src/plugins/workbench/ui/bindings/react.ts";
import { IconButton } from "../../src/shared/ui/IconButton.tsx";
import { BotIcon, FlagIcon, RefreshIcon } from "../../src/shared/ui/icons.tsx";
import { createSupervisorFrame } from "./supervisorFrame.tsx";
import {
  createScheduler,
  type TaskData,
} from "../../src/plugins/scheduledTasks/scheduler/state.ts";
import {
  nextOccurrence,
  scheduleText,
} from "../../src/plugins/scheduledTasks/scheduler/schedule.ts";
import { TaskEditor } from "../../src/plugins/scheduledTasks/ui/TaskEditor.tsx";
import { SupervisorSidebar } from "../../src/plugins/supervisor/ui/SupervisorSidebar.tsx";
import { SupervisorWorkspace } from "../../src/plugins/supervisor/ui/SupervisorWorkspace.tsx";
import {
  SupervisorUiContext,
  type SupervisorUi,
} from "../../src/plugins/supervisor/ui/supervisorHooks.ts";
import { createApprovalStore } from "../../src/plugins/project/interactions/approvalStore.ts";
import { describeRequest } from "../../src/plugins/project/interactions/sessionRequest.ts";
import { createSessionRequestDialog } from "../../src/plugins/project/interactions/ui/SessionRequestDialog.tsx";
import { createTestProjectPreferences } from "../helpers/projectPreferences.tsx";
import { fakeProject } from "../plugins/supervisor/harness.ts";
import {
  botChanges,
  trialChange,
  trialReply,
  botMatters,
  bots as botSamples,
  draft,
} from "./supervisorBotSamples.ts";
import "../../src/shared/styles/index.css";

const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle(
  "theme-warm",
  params.get("theme") !== "dark",
);
/** Supervisor 自己的工作目录。 */
const home = "C:/Users/me/AppData/Local/aaw/supervisor";
const web = "D:/dev/商城";
const api = "D:/dev/订单服务";
const docsPath = "D:/dev/docs";
const at = Date.now() - 600_000;
const day = 86_400_000;
let sequence = 0;
const work = (id: string, title: string, extra: Partial<Work>): Work => ({
  id,
  title,
  task: title,
  project: web,
  how: "new",
  reason: "",
  after: [],
  references: [],
  status: "planned",
  note: "",
  reply: "",
  seenAt: 0,
  pushes: 0,
  ...extra,
});
const session = (sessionId: string, title: string, workspacePath = web) => ({
  workspacePath,
  agentKey: "chrys",
  agentId: "chrys",
  sessionId,
  title,
});
const criterion = (id: string, text: string) => ({
  id,
  text,
  state: "open" as const,
  note: "",
});
const approved = { at, basis: "可以，开始吧" };
const matter = (id: string, title: string, extra: Partial<Matter>): Matter => ({
  id,
  title,
  goal: title,
  criteria: [],
  decisions: [],
  sources: [],
  unsure: [],
  works: [],
  origin: { kind: "user", text: title },
  taskId: null,
  result: "",
  changes: [],
  trace: [{ at, by: "supervisor", text: "记下这件事" }],
  next: 9,
  createdAt: at - ++sequence,
  updatedAt: at - ++sequence * 1000,
  ...extra,
});
const promo: Matter = matter("m-promo", "大促满减", {
  goal: "双十二全场满 300 减 50，退款不多退",
  approved,
  taskId: "task",
  criteria: [
    {
      id: "c1",
      text: "满 300 减 50，和优惠券可以一起用",
      state: "met",
      note: "两个接口的用例都覆盖了叠加优惠券",
      evidence: {
        kind: "command",
        project: api,
        quote: "✓ 满 300 减 50\n✓ 与优惠券叠加\n24 passed",
        from: "npm test（订单服务）",
        at,
      },
      checkedAt: at,
    },
    {
      id: "c2",
      text: "退款按实付金额退",
      state: "met",
      note: "会话说做了，没有看到测试输出，已经让它补跑",
      evidence: { kind: "reply", quote: "退款已经改好了", from: "改退款", at },
      checkedAt: at,
    },
    {
      id: "c3",
      text: "两个项目的测试全部通过",
      state: "unmet",
      note: "商城还有 2 个快照测试没过",
      checkedAt: at,
    },
    criterion("c4", "活动结束后自动恢复原价，不用再发版"),
  ],
  decisions: [
    {
      id: "d1",
      text: "满减在优惠券之后算",
      basis: "你说：先扣券再算满减，去年就是这么定的",
      at,
    },
  ],
  sources: [
    {
      session: session("h-last", "去年双十一的满减实现"),
      said: "金额按分存，折扣在订单服务算，商城只负责展示",
    },
  ],
  unsure: ["预售商品要不要参加"],
  works: [
    work("w1", "订单服务加满减规则", {
      project: api,
      how: "continue",
      from: session("s-order", "去年双十一的满减实现", api),
      session: session("s-order", "去年双十一的满减实现", api),
      reason: "去年的满减就是这个会话做的，规则和测试都熟",
      criteria: ["c1", "c2", "c3"],
      status: "closed",
      note: "规则和测试都改好了，24 个用例通过",
      isSent: true,
    }),
    work("w2", "商城下单页和购物车显示满减", {
      session: session("s-web", "商城显示满减"),
      criteria: ["c3"],
      status: "running",
      note: "在改购物车的合计",
      isSent: true,
      outbox: {
        text: "用户刚说赠品不算进满减的金额，合计里要减掉",
        reason: "viewing",
        at,
      },
    }),
    work("w3", "活动结束自动恢复", {
      how: "workflow",
      workflow: { id: "aaw-dev", entry: "dev", name: "AAW 轻量开发" },
      criteria: ["c4"],
      after: ["w1", "w2"],
    }),
  ],
  changes: [
    {
      id: "g1",
      at,
      by: "user",
      basis: "你在会话里说：赠品不算进满减",
      before: {
        title: "大促满减",
        goal: "双十二期间全场满 300 减 50",
        criteria: [criterion("c1", "满 300 减 50")],
      },
      after: {
        title: "大促满减",
        goal: "双十二期间全场满 300 减 50，下单、改单和退款都按同一个规则算，退款不多退",
        criteria: [
          criterion("c1", "满 300 减 50，和优惠券可以一起用"),
          criterion("c2", "退款按实付金额退"),
        ],
      },
    },
  ],
  trace: [
    { at: at - 5000, by: "supervisor", text: "记下这件事" },
    { at: at - 4000, by: "user", text: "同意开始：可以，开始吧" },
    { at: at - 3000, by: "session", text: "「订单服务加满减规则」停下了" },
    { at: at - 2000, by: "supervisor", text: "核对：1 条做到，1 条缺证据" },
  ],
});
const matters: readonly Matter[] = params.has("empty")
  ? []
  : [
      promo,
      matter(
        "m-start",
        "把工作流引擎的节点重试策略改成指数退避，已有工作流的行为不变（需要和引擎组对齐）",
        {
          project: web,
          goal: "失败后隔得越来越久再试，最长等 5 分钟，已有的工作流不变",
          criteria: [
            criterion("c1", "已有工作流的重试次数和总时长不变"),
            criterion("c2", "引擎测试全部通过"),
          ],
          waiting: {
            kind: "start",
            text: "目标和标准都清楚了，要开始吗？",
            at,
          },
        },
      ),
      matter("m-heard", "把 SDK 推到内部仓库", {
        project: api,
        approved,
        criteria: [criterion("c1", "内部仓库的 master 收到这次提交")],
        waiting: {
          kind: "question",
          text: "订单服务的[[SDK 推到内部仓库]]被拒绝了，要你在内部仓库上开通写权限，开好了说一声，我接着推。",
          said: "权限我去开通，开通后重新推",
          isHeard: true,
          at,
        },
      }),
      matter("m-long", "优惠券", {
        goal: "下单能用券，订单页、退款和日报的金额都对得上",
        approved,
        criteria: [
          ...[
            "用券门槛：按商品原价判断，会员价低于门槛也能用",
            "抵扣顺序：先扣会员优惠再抵券，实抵不超过会员价，不抵运费",
            "免运费：券后商品实付满 99 元免，不满收 10 元",
            "下单返回：用券时是 coupon: { name, discount }，没用券是 null",
            "订单页：会员优惠下面显示券名和负的实抵金额，没抵扣不显示",
            "部分退款：按商品实付分摊，不退运费、不返券",
            "三个项目的测试都通过",
          ].map((text, index) => ({
            id: `c${index + 1}`,
            text,
            state: "met" as const,
            note: "两个边界都验证过",
            evidence: {
              kind: "command" as const,
              quote: "20 passed",
              from: "npm test（订单服务）",
              at,
            },
            checkedAt: at,
          })),
          {
            id: "c8",
            text: "日报：新增优惠券总额，原价减优惠减券加运费等于实付，不平时报错",
            state: "unmet",
            note: "差 1 分时没有报错",
            checkedAt: at,
          },
          criterion(
            "c9",
            "整单取消：没发货的才能取消，全额退，运费也退；已经退过的钱不能再退一次",
          ),
        ],
        decisions: [
          {
            id: "d1",
            text: "退款零头算在第一件上",
            basis:
              "对了，退款的零头别留到最后那件了，算在第一件上，这样客服好解释。",
            at,
          },
        ],
        sources: [
          {
            session: session("h-coupon", "优惠券怎么算", api),
            said: "一单一券，先会员再扣券",
          },
        ],
        works: [
          work("w1", "下单用券与运费", {
            project: api,
            how: "continue",
            from: session("s-coupon", "优惠券怎么算", api),
            session: session("s-coupon", "优惠券怎么算", api),
            reason: "用券规则是它定的",
            criteria: ["c1", "c2", "c3", "c4", "c5", "c6", "c7"],
            status: "closed",
            note: "下单 8 项测试通过，单券和包邮的边界都复核过，保留了现有的下单改动",
          }),
          work("w2", "日报汇总优惠券", {
            project: docsPath,
            session: session("s-daily", "日报汇总优惠券", docsPath),
            criteria: ["c8"],
            status: "running",
            note: "在补差 1 分时的报错",
            startedAt: at,
            rework: {
              count: 2,
              why: "差 1 分时没有报错，财务会以为账是平的",
              at,
            },
          }),
          work("w3", "整单取消", {
            project: api,
            status: "queued",
            criteria: ["c9"],
          }),
          work("w4", "核对接口文档", {
            project: api,
            after: ["w3"],
            criteria: ["c9"],
          }),
        ],
      }),
      matter("m-ask", "加铂金会员折扣", {
        project: web,
        goal: "铂金会员下单也能打折，比黄金更低",
        approved,
        criteria: [criterion("c1", "铂金会员按折扣下单")],
        waiting: {
          kind: "question",
          text: "商城的[[铂金会员折扣]]，黄金现在 9 折、白银 95 折，铂金档位还没定过折扣力度，等你拍板后我让会话继续：",
          options: [
            {
              label: "85 折（梯度一致）",
              detail:
                "与白银 95 折、黄金 9 折保持每档 5% 阶梯，营销口径清晰；预计整体毛利下降约 0.4%。",
              recommended: true,
            },
            {
              label: "88 折（更保守）",
              detail:
                "兼顾高客单价毛利空间，但与黄金 9 折差距偏小，会员升级感知较弱。",
            },
          ],
          category: "折扣力度",
          at,
        },
        isUnseen: true,
      }),
      matter("m-review", "补充技能管理的回归用例", {
        project: docsPath,
        goal: "覆盖技能安装、版本升级与卸载清理三条核心链路，避免发版回归",
        approved,
        criteria: [
          {
            id: "c1",
            text: "安装、升级与卸载三条主链路新增用例全部通过",
            state: "met",
            note: "全量单测 142/142 通过，无跳过用例",
            evidence: {
              kind: "command",
              quote:
                "PASS tests/skills/install.test.ts (6 tests)\nPASS tests/skills/upgrade.test.ts (4 tests)\nTest Files  18 passed (18) · Tests  142 passed (142)",
              from: "npm test",
              at,
            },
            checkedAt: at,
          },
          {
            id: "c2",
            text: "非法报错：安装包的来源填错时直接报错，不写入任何文件",
            state: "met",
            note: "三种错误的来源都报错，目录没有变化",
            evidence: {
              kind: "command",
              quote: "Error: 不支持的来源 ftp",
              from: "node --input-type=module -e \" import { install } from 'file:///D:/dev/docs/packages/skills/src/install/index.js'; import { rollback } from 'file:///D:/dev/docs/packages/skills/src/rollback.js'; … （Supervisor 自己跑的）",
              at,
            },
            checkedAt: at,
          },
        ],
        waiting: {
          kind: "review",
          text: "三条链路的回归用例都已补齐并跑通全量测试，确认没问题我就帮你收尾，行吗？",
          result:
            "补齐技能安装、升级和卸载 6 条回归用例，覆盖失败回滚与残留文件清理。",
          deliverables: [
            {
              target: "tests/skills/install.test.ts",
              detail: "新增首次安装、重装覆盖与损坏压缩包回滚 3 条用例",
            },
            {
              target: "tests/skills/upgrade.test.ts",
              detail: "新增跨版本升级配置保留与卸载残留校验 3 条用例",
            },
            {
              target: "技能来源：校验、报错和清理以及对应的接口文档",
              detail: "来源填错时直接报错，不写入任何文件",
            },
          ],
          checked:
            "另外挑出 1 处：中途断开会留下半个目录。已经改好，断开后重装能接上",
          attention:
            "用例使用本地临时目录模拟技能源，未覆盖真实内网代理超时场景；如需补代理超时用例请点「提修改意见」。",
          at,
        },
      }),
      matter("m-session", "升级依赖", {
        goal: "三个项目的依赖都升到没有已知漏洞的版本",
        approved,
        works: [
          work("w1", "升级依赖", {
            project: docsPath,
            session: session("s-wait", "升级依赖", docsPath),
            status: "waiting",
          }),
        ],
        waiting: {
          kind: "session",
          text: "「升级依赖」的会话在等你授权或回答",
          workId: "w1",
          at,
        },
      }),
      matter("m-failed", "首页改版", {
        approved,
        works: [
          work("w1", "改首页", {
            session: session("s-fail", "改首页"),
            status: "failed",
            note: "网络断开",
          }),
        ],
        waiting: {
          kind: "failed",
          text: "会话连续两次因为网络断开没做完",
          workId: "w1",
          at,
        },
      }),
      matter("m-talk", "整理接口文档", {
        project: docsPath,
        trace: [{ at, by: "supervisor", text: "找到两份旧文档，等你挑一份" }],
      }),
      matter("m-done", "清理过期缓存", {
        approved,
        outcome: "completed",
        criteria: [
          {
            id: "c1",
            text: "只删 30 天前的",
            state: "met",
            note: "",
            evidence: {
              kind: "file",
              quote: "maxAge: 30",
              from: "clean.ts",
              at,
            },
          },
        ],
        result: "删了 3.2 GB 三十天以前的缓存，最近的都留着",
        works: [
          work("w1", "清理缓存", {
            session: session("s-clean", "清理缓存"),
            status: "closed",
            note: "删了 3.2 GB",
          }),
        ],
      }),
    ];
/** 一个 Bot 都还没建的样子，用 nobots 看。 */
const team = params.has("empty") || params.has("nobots") ? [] : botSamples;
const allMatters: readonly Matter[] = team.length
  ? [...matters, ...botMatters]
  : matters;
const runRecord = (id: string, extra: Partial<RunRecord>): RunRecord => ({
  id,
  threadId: "main",
  matterId: null,
  matterTitle: "",
  trigger: { kind: "user", text: "满减做到哪了" },
  startedAt: at,
  endedAt: at + 42_000,
  outcome: "completed",
  error: "",
  version: "a1b2c3",
  agent: "Chrys",
  sessionId: "s-main",
  steps: [
    {
      at,
      name: "session_find",
      title: "查找会话",
      input: '{"query":"满减"}',
      output: "找到 3 个会话",
    },
    {
      at: at + 1000,
      name: "session_read",
      title: "读会话",
      input: '{"id":"h-last"}',
      output: "没有这个会话",
      isFailed: true,
    },
  ],
  reply: "满减还差两条标准：退款的测试没有跑，商城有 2 个快照没过。",
  ...extra,
});
const runRecords = params.has("empty")
  ? []
  : [
      runRecord("r1", {}),
      runRecord("r2", {
        threadId: "m-promo",
        matterId: "m-promo",
        matterTitle: promo.title,
        trigger: { kind: "work", text: "「订单服务加满减规则」停下了，来核对" },
        startedAt: at - 60_000,
        endedAt: at + 120_000,
      }),
      runRecord("r3", {
        threadId: "run-1",
        trigger: { kind: "schedule", text: "写日报" },
        startedAt: at - 120_000,
        endedAt: at - 60_000,
        outcome: "failed",
        error: "网络断开",
        reply: "",
      }),
      ...team.slice(0, 1).map(({ id, name }) =>
        runRecord("r4", {
          threadId: "m-dev-2",
          matterId: "m-dev-2",
          matterTitle: "日报差 1 分的问题",
          bot: { id, name },
          trigger: {
            kind: "user",
            text: "昨天的日报和订单服务差 1 分，查一下",
          },
          startedAt: at - 30_000,
          endedAt: at + 20_000,
          reply: "查到了：退款按件取整，日报按单取整。",
        }),
      ),
    ];
const segment = (sessionId: string, extra: Partial<Segment> = {}): Segment => ({
  agentId: "chrys",
  agentKey: "chrys",
  sessionId,
  at,
  reason: "",
  hasTalked: true,
  ...extra,
});

const store = createMemoryDocs();
await store.put(
  "matter",
  allMatters.map((item) => ({
    id: item.id,
    state: statusOf(item),
    at: item.updatedAt,
    data: item,
  })),
);
if (params.has("broken"))
  await store.put("matter", [
    { id: "bad", state: "active", at, data: { id: "bad" } },
  ]);
await store.put(
  "run",
  runRecords.map((record) => ({
    id: record.id,
    owner: record.threadId,
    at: record.startedAt,
    data: record,
  })),
);
await store.put(
  "bot",
  team.map((bot) => ({
    id: bot.id,
    at: bot.createdAt,
    // trial=2：实习期里已经看过两次、都没有要改的。
    data:
      bot.isTrial && params.get("trial")
        ? { ...bot, trial: { ok: Number(params.get("trial")), at: 1, from: 0 } }
        : bot,
  })),
);
await store.put(
  "botChange",
  (team.length
    ? [...botChanges, ...(params.has("trial") ? [trialChange] : [])]
    : []
  ).map((change) => ({
    id: change.id,
    owner: change.botId,
    at: change.at,
    data: change,
  })),
);
await store.put(
  "thread",
  [
    ...team.map(({ id, name }) => ({
      id,
      title: name,
      segments: [
        segment(
          `s-${id}`,
          id === "bot-qa" && !params.has("trial")
            ? { hasTalked: undefined }
            : {},
        ),
      ],
      updatedAt: at,
    })),
    {
      id: "main",
      title: "主对话",
      segments: params.has("empty")
        ? [segment("s-main", { hasTalked: undefined })]
        : [
            segment("s-before", { at: at - 3 * day }),
            segment("s-main", { reason: "agent" }),
          ],
      updatedAt: at,
    },
    ...allMatters.map(({ id, title }) => ({
      id,
      title,
      segments: [
        segment(`s-${id}`, id === "m-talk" ? { hasTalked: undefined } : {}),
      ],
      ...(id === "m-talk"
        ? {
            seed: {
              from: "主对话",
              at,
              turns: [
                {
                  user: "接口文档有好几份，帮我合成一份",
                  assistant:
                    "找到两份：`docs/api.md` 是八月的，`README` 里那份更新，退款接口两边写得不一样。**以代码为准合成一份**，旧的删掉。这样做吗？",
                },
                { user: "可以，先记下来", assistant: "" },
              ],
            },
          }
        : {}),
      updatedAt: at,
    })),
    ...(params.has("plan")
      ? [
          {
            id: planThread,
            title: "新建 Bot",
            segments: [segment(`s-${planThread}`)],
            updatedAt: at,
          },
        ]
      : []),
  ].map((thread) => ({ id: thread.id, at, data: thread })),
);

const fake = fakeProject();
/** 「升级依赖」的会话停在一次授权上。 */
const approvals = createApprovalStore();
const decided: string[] = [];
const filled: string[] = [];
void approvals
  .getState()
  .offerPermission({
    sessionId: "s-wait",
    toolCall: {
      toolCallId: "t-install",
      kind: "execute",
      title: "npm install",
      rawInput: { command: "npm install --save-dev vitest" },
    },
    options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ],
  })
  .then((outcome) => decided.push(JSON.stringify(outcome)));
/** 各个会话这一轮做到哪了。 */
const doings: Readonly<Record<string, SessionDoing>> = {
  "s-web": {
    said: "购物车的合计改好了，接着看下单页。",
    step: "修改 checkout.tsx",
    since: Date.now() - 12 * 60_000,
  },
  "s-daily": {
    said: "对不平时会报错了，再把差 1 分的情况加进测试。",
    step: "跑测试",
    since: Date.now() - 3 * 60_000,
  },
  "s-m-promo": {
    said: "",
    step: "核对会话做的结果",
    since: Date.now() - 20_000,
  },
  "s-qa-1": {
    said: "整单取消的金额对得上，接着看部分退款。",
    step: "跑测试",
    since: Date.now() - 4 * 60_000,
  },
};
const opened: string[] = [];
const saved: string[] = [];
const workspace = createStore(() => ({
  activePath: web,
  selectedPath: null,
  pinnedPaths: [api, docsPath],
  recentWorkspaces: [],
  privatePaths: [home],
  projectFolders: {},
}));
const foreground = createProjectForeground();
foreground.view.session.setState({
  agentKey: "chrys",
  isBound: true,
  availableModels: [
    { modelId: "quick", name: "快一点的模型" },
    { modelId: "strong", name: "强一点的模型" },
  ],
  currentModelId: "quick",
});
registerToolLabel(ownToolTitle);
/** 各段对话里说过的话；没写的只说过一轮。 */
const say = (id: string, text: string, ago = 600_000): UserMessageItem => ({
  kind: "user",
  id,
  text,
  createdAt: new Date(Date.now() - ago).toISOString(),
});
const answer = (id: string, text: string): SessionItem => ({
  kind: "assistant",
  id,
  text,
  isStreaming: false,
  createdAt: new Date(Date.now() - 590_000).toISOString(),
});
const talks: Readonly<Record<string, readonly SessionItem[]>> = {
  "s-main": params.has("empty")
    ? []
    : [
        say("u1", "商城要加铂金会员，和黄金、白银一样打折。"),
        answer(
          "a1",
          "[[加铂金会员折扣]]这件记下了，我先看看现在的折扣是怎么算的。",
        ),
        say("u2", "满减做到哪了？"),
        answer(
          "a2",
          "[[大促满减]]的下单接口改好了，商城的购物车还在改。报告在 `docs/promo.md`。",
        ),
      ],
  "s-m-promo": [
    {
      ...say("u1", "赠品不算进满减的金额。\n\n怎么做事的说明"),
      // 每段的第一句话都附着给它看的说明。
      display: {
        source: "supervisor",
        visible: "赠品不算进满减的金额。",
        foldLabel: "Supervisor 工作说明",
      },
    },
    answer("a1", "明白，赠品不算进去。购物车的合计跟着改，已经告诉它了。"),
  ],
  "s-bot-write": [
    say("u1", "十二月的更新公告写一篇，三项更新都写上。", 1_200_000),
    answer(
      "a1",
      "写好了：D:\\dev\\docs\\公告\\十二月更新.md。三项更新各一段，文末有三个标题备选。",
    ),
    say("u2", "标题太长了，以后标题都控制在 15 个字以内。"),
    answer(
      "a2",
      "记下了，以后标题不超过 15 个字。这篇改成《会员日满 300 减 50》。",
    ),
  ],
  "s-bot-qa": params.has("trial")
    ? [
        say("u1", "跑一遍下单和退款。先说没过的，过了的一句带过。"),
        answer("a1", trialReply),
      ]
    : [],
  [`s-${planThread}`]: [
    say(
      "u1",
      "想要一个管发版的。商城和订单服务每次发版都是我盯着，检查、打包、发、看有没有出问题、写说明，一套下来半天就没了。",
    ),
    answer(
      "a1",
      "好啊，这块步骤多，每次又差不多，单独建一个挺合适。我照着最近五次发版写了一版。\n\n画线的几处我拿不准，不对就直接在上面改；有两处空着，得你来写。",
    ),
  ],
  "s-m-dev-2": [
    say("u1", "昨天的日报和订单服务差 1 分，查一下。"),
    answer("a1", "查到了：退款按件取整，日报按单取整，部分退款时就会差 1 分。"),
  ],
  "s-m-qa-1": [
    say("u1", "退款的边界多看几种。"),
    answer("a1", "好，部分退款、整单取消和跨门槛退款都会跑一遍。"),
  ],
  "s-m-review": [
    say("u1", "技能管理的回归用例补一下。"),
    answer(
      "a1",
      "aaw-desktop 的补充技能管理的回归用例补好了，安装、升级和卸载都覆盖了。你看一眼，没问题我就收尾，行吗？",
    ),
  ],
};
let said = 100;
/** 又有了一条，前面的步骤就都做完了。 */
const talk = (item: SessionItem, isAgentRunning: boolean) =>
  foreground.view.session.setState((state) => ({
    items: [
      ...state.items.map((one) =>
        one.kind === "tool" && one.status === "in_progress"
          ? { ...one, status: "completed" as const, endedAt: Date.now() }
          : one,
      ),
      item,
    ],
    isAgentRunning,
  }));
const userSays = (text: string) => talk(say(`u${++said}`, text, 0), true);
/** 离开时各段对话停在哪。 */
const left = new Map<
  string,
  { readonly items: SessionItem[]; readonly isAgentRunning: boolean }
>();
const focusHome = (sessionId: string) => {
  const { activeSessionId, items, isAgentRunning } =
    foreground.view.session.getState();
  if (activeSessionId)
    left.set(activeSessionId, { items: [...items], isAgentRunning });
  workspace.setState({ activePath: home });
  foreground.view.session.setState({
    activeSessionId: sessionId,
    items: [...(talks[sessionId] ?? [])],
    isAgentRunning: false,
    ...left.get(sessionId),
  });
};
/** 连接 Agent 要等多久由用例定：`connecting` 时一直等到 `connect()`。 */
let connect = () => {};
const connected = params.has("connecting")
  ? new Promise<void>((resolve) => {
      connect = resolve;
    })
  : Promise.resolve();
const prefills = new Set<ComposerPrefillListener>();
const project = {
  projects: { workspace },
  sessions: {
    ...fake.service.sessions,
    openPluginSession: async (
      request: Parameters<typeof fake.service.sessions.openPluginSession>[0],
    ) => {
      await connected;
      return fake.service.sessions.openPluginSession(request);
    },
    lendForeground: () => () => workspace.setState({ activePath: web }),
    placeForeground: () => {},
    openSessionFromEntry: (_path: string, sessionId: string) => {
      opened.push(sessionId);
      focusHome(sessionId);
      return Promise.resolve();
    },
  },
  conversation: {
    ...fake.service.conversation,
    foreground: foreground.snapshot,
    readDoing: ({ sessionId }: { readonly sessionId: string | null }) =>
      doings[sessionId ?? ""],
    readRequest: ({ sessionId }: { readonly sessionId: string | null }) => {
      const [item] = approvals.getState().pending;
      return sessionId === "s-wait" && item ? describeRequest(item) : undefined;
    },
    RequestDialog: createSessionRequestDialog(() => approvals),
  },
  drafts: {
    composer: {
      prefill: (text: string) => {
        filled.push(text);
        for (const listener of prefills) listener(text, []);
        return true;
      },
    },
  },
} as unknown as ProjectService;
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
      send: (_owner: unknown, text: string) => userSays(text),
      enqueue: (_owner: unknown, text: string) => userSays(text),
      switchModel: (_owner: unknown, pendingModelId: string) =>
        foreground.view.session.setState({ pendingModelId }),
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
const pendingComposer = {
  imageDrafts: {
    load: () => Promise.resolve({}),
    save: () => Promise.resolve(),
  },
  subscribePrefill: (listener: ComposerPrefillListener) => {
    prefills.add(listener);
    return () => prefills.delete(listener);
  },
};
/** 应用外框在后面才建好。 */
const documents: { current?: DocumentsService } = {};
const openPath: { current?: WorkbenchService["openPath"] } = {};
const slashEntries = createStore(() => [
  {
    id: "workflow:review:start",
    label: "评审改动",
    description: "按设计、实现、测试三步评审",
    submit: () => Promise.resolve(),
  },
]);
const extension = {
  activityTitle: "AAW 工作流",
  activities: createStore(() => ({ workspacePath: null, items: [] })),
  slashGroup: "工作流入口",
  slashEntries,
  quickAction: createStore(() => null),
  SessionBanner: () => null,
} as unknown as NonNullable<ProjectConversationViewProps["extension"]>;
const conversationView = createStore(() => ({
  Reconnect: () => (
    <IconButton aria-label="断开并重连" data-hint="断开并重连">
      <RefreshIcon className="ui-icon-16" />
    </IconButton>
  ),
  View: ({
    draftPrompts,
    lead,
    tail,
    inserts,
    isPlain,
    files,
    extension,
    draftOwner,
    placeholder,
    composerDecoration,
    approvalNote,
  }: ProjectConversationViewProps) => (
    <ProjectViewContext.Provider value={conversationBinding}>
      <ProjectPreferencesContext.Provider value={preferences}>
        <ConversationDocumentContext.Provider
          value={{
            openPath: (_project, path, ...rest) =>
              openPath.current!(files!.projectFor(path), path, ...rest),
          }}
        >
          <SessionView
            extension={extension ?? undefined}
            fileCandidates={documents.current}
            fileProjects={files?.projects}
            draftPrompts={draftPrompts}
            lead={lead}
            tail={tail}
            inserts={inserts}
            isPlain={isPlain}
            draftOwner={draftOwner}
            placeholder={placeholder}
            composerDecoration={composerDecoration}
            approvalNote={approvalNote}
          />
        </ConversationDocumentContext.Provider>
      </ProjectPreferencesContext.Provider>
    </ProjectViewContext.Provider>
  ),
  Pending: (props: PendingConversationProps) => (
    <ProjectPreferencesContext.Provider value={preferences}>
      <PendingConversation
        {...props}
        composer={pendingComposer}
        annotationDrafts={{ getState: () => ({ drafts: {} }) as never }}
      />
    </ProjectPreferencesContext.Provider>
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
const matterStore = createMatterStore({
  docs: params.has("unsaved")
    ? { ...store, put: () => Promise.reject(new Error("磁盘已满")) }
    : store,
});
await matterStore.load();
const runner = createWorkRunner({
  matters: matterStore,
  project,
  workflows: createWorkflowSource(),
  agentId: () => "chrys",
  blockedReason: () => undefined,
  changesSince: () => Promise.resolve(null),
  isViewing: () => false,
  watchViewing: () => () => {},
  onEvent: () => {},
  isExiting: () => false,
} as unknown as Parameters<typeof createWorkRunner>[0]);
const actions = createMatterActions({ matters: matterStore, runner });
/** 未启用写入文件、运行命令，却用了。 */
const breaches = createStore<readonly Breach[]>(() =>
  params.has("breach")
    ? [
        {
          threadId: params.get("thread") ?? "main",
          at: Date.now(),
          text: "写入了文件：docs/公告/会员日满减.md",
        },
        {
          threadId: params.get("thread") ?? "main",
          at: Date.now(),
          text: "运行了命令：npm run build -- --mode production",
        },
      ]
    : [],
);
const threads = createThreads({
  docs: store,
  project,
  records: {
    read: ({ scopes }) =>
      Promise.resolve([
        {
          turns: [
            {
              turn: 1,
              user: scopes[0]?.includes("before")
                ? "去年双十一的满减是怎么做的"
                : "满减做到哪了",
              assistant:
                "订单服务已经改好，**24 个用例全部通过**。\n\n- 退款的测试还没跑，已经让会话补\n- 商城有 2 个快照没过，它在改",
              toolCount: 0,
              failedTools: 0,
            },
          ],
        },
      ] as never),
  },
  directory: (id) => Promise.resolve(id ? `${home}/threads/${id}` : home),
  agentId: () => "chrys",
  agentKeyOf: (id) => id,
  agentName: () => "Chrys",
  contextPercent: () => Promise.resolve(10),
  preamble: () => "",
  news: () => "",
  scopeOf: ({ sessionId }) => sessionId,
});
await threads.load();
// 打不开时停在存下的内容上，写明原因。
if (params.has("offline")) {
  fake.flags.openError = "连接 Agent 失败：没有找到 chrys";
  fake.flags.resumeError = "";
}
const view = createView(
  JSON.stringify({
    page: params.get("page") ?? "chat",
    threadId: params.get("thread") ?? "main",
    botId: params.get("bot") ?? "main",
  }),
);
const settings = createSettings({
  read: () =>
    JSON.stringify({
      ...defaultSettings,
      agentId: "chrys",
      rules: "提交信息用中文\n测试都跑全量；改了接口要写进文档",
      disabled: ["report"],
      excluded: [docsPath],
    }),
  write: () => Promise.resolve(),
});
const chat = createChat({
  project,
  storage: localStorage,
  threads,
  view,
  home: () => home,
  persist: () => {},
});
const runs = createRuns({
  docs: store,
  matterOf: () => undefined,
  version: () => "a1b2c3",
  agentOf: () => "Chrys",
});
/** Bot 记的一行，写明是谁。 */
const byDev = { bot: { id: "bot-dev", name: "开发" } };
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
  {
    id: "r6",
    at: at - 26_000,
    by: "supervisor",
    source: "tool",
    title: "请示",
    status: "done",
    isAction: true,
    decision: "ask_user",
    category: "业务规则",
    environment: "OpenCode · GPT-5",
    outcome: "replied",
    said: "可以叠加，但是一单最多用两张",
    input: JSON.stringify({
      text: "**优惠券**能不能和满减叠加？建议不叠加，去年也没有开。",
      reply: "不叠加",
    }),
    ...trigger("d", "满减和优惠券的关系理一下"),
  },
  {
    id: "r7",
    at: at - 25_000,
    by: "supervisor",
    source: "tool",
    title: "请示",
    status: "done",
    isAction: true,
    decision: "ask_user",
    category: "界面文案",
    outcome: "followed",
    said: "用「满减优惠」",
    input: JSON.stringify({
      text: "购物车那一行叫「满减优惠」还是「活动优惠」？",
      reply: "用「满减优惠」",
    }),
    ...trigger("d", "满减和优惠券的关系理一下"),
  },
  {
    id: "r8",
    at: at - 24_000,
    by: "supervisor",
    source: "tool",
    title: "交代一句",
    status: "done",
    isAction: true,
    decision: "continue",
    category: "变量命名",
    basis: "项目里都这么叫",
    outcome: "corrected",
    said: "应该叫 discountAmount，和接口一致",
    input: JSON.stringify({ text: "变量就叫 total", basis: "项目里都这么叫" }),
    ...trigger("d", "满减和优惠券的关系理一下"),
  },
  {
    id: "r8b",
    at: at - 23_500,
    by: "supervisor",
    source: "tool",
    title: "交代一句",
    status: "done",
    isAction: true,
    decision: "continue",
    category: "数据口径",
    basis: "日报按下单当天归账",
    input: JSON.stringify({
      text: "没有流水的日期也列出来，记 0",
      basis: "日报按下单当天归账",
    }),
    trigger: {
      id: "e",
      text: "「日报汇总优惠券」停下了，来核对",
      matterId: "m-long",
    },
  },
  {
    id: "r9",
    at: at - 23_000,
    by: "supervisor",
    source: "tool",
    title: "请示",
    status: "done",
    isAction: true,
    decision: "ask_user",
    category: "业务规则",
    input: JSON.stringify({ text: "预售商品要不要参加满减？" }),
    ...trigger("d", "满减和优惠券的关系理一下"),
  },
  ...(team.length
    ? [
        {
          id: "r10",
          at: at - 22_000,
          by: "supervisor",
          source: "tool",
          title: "请示",
          status: "done",
          isAction: true,
          decision: "ask_user",
          category: "计算口径",
          outcome: "followed",
          said: "按下单当天归账",
          ...byDev,
          input: JSON.stringify({
            text: "跨天的退款记在哪天的日报里？",
            reply: "按下单当天归账",
          }),
          trigger: {
            id: "f",
            text: "昨天的日报和订单服务差 1 分，查一下",
            matterId: "m-dev-2",
          },
        },
      ]
    : []),
].map((entry) => JSON.stringify(entry));
const asks = ["功能取舍", "结果验收", "修改接口", "修改表结构", "安装依赖"].map(
  (action, index) => ({
    id: `p-ask-${index}`,
    action,
    isAsk: true,
    project: null,
    reason: "",
    status: "allowed",
    askedAt: at,
    decidedAt: at,
  }),
);
const permissions = [
  ...(team.length
    ? [
        {
          ...asks[0]!,
          id: "p-ask-write",
          action: "提到客户",
          bot: "bot-write",
          reason: "你说：文里提到客户名字的，先问我",
        },
        {
          id: "p-dev",
          action: "删除订单服务里三个过期的迁移脚本",
          project: api,
          reason: "日报重算时会误读旧表",
          status: "pending",
          askedAt: at,
          bot: "bot-dev",
        },
        {
          id: "p-qa",
          action: "清空测试库",
          project: api,
          reason: "",
          status: "allowed",
          isOnce: true,
          sessionId: "s-m-qa-1",
          askedAt: at - day,
          decidedAt: at - day,
          bot: "bot-qa",
        },
      ]
    : []),
  ...asks.reverse(),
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
];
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
    params.has("empty")
      ? null
      : JSON.stringify({
          version: 2,
          permissions: permissions.filter(
            ({ status }) => status !== "pending" || params.has("pending"),
          ),
        }),
  writePermissions: () => Promise.resolve(),
});
void ledger.load();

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
        ...team.slice(2).map(({ id }) => ({
          ...rule,
          id: "write-weekly",
          executor: executorOf(id),
          name: "汇总本周发布",
          prompt: "把这周发布的内容汇总成一篇",
          schedule: {
            kind: "weekly" as const,
            weekdays: [5],
            time: "17:00",
            timeZone: "local" as const,
          },
        })),
      ],
      runs: [
        ...team.slice(2).map(() => ({
          id: "run-write",
          taskId: "write-weekly",
          at: at - 2 * day,
          status: "success" as const,
          unread: true as const,
          result:
            "本周发布了三项更新：\n\n- 会员日满减\n- 订单页显示会员优惠\n- 退款进度可以查",
          ...runSession("run-write"),
        })),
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

declare global {
  interface Window {
    supervisorFixture: {
      opened: string[];
      saved: string[];
      sent: typeof fake.sent;
      decided: string[];
      filled: string[];
      actions: typeof actions;
      /** 连上 Agent（配合 `connecting`）。 */
      connect: () => void;
      /** 在开着的对话里，它用一个工具。 */
      work: (toolName: string) => void;
      /** 在开着的对话里，它回一句。 */
      reply: (text: string) => void;
    };
  }
}
window.supervisorFixture = {
  opened,
  saved,
  sent: fake.sent,
  decided,
  filled,
  actions,
  connect: () => connect(),
  work: (toolName) =>
    talk(
      {
        kind: "tool",
        id: `t${++said}`,
        toolCallId: `t${said}`,
        updateOrder: said,
        toolName,
        title: toolName,
        toolKind: null,
        status: "in_progress",
        rawInput: {},
        rawOutput: null,
        inputSummary: "",
        resultSummary: "",
        startedAt: Date.now(),
        endedAt: null,
      },
      true,
    ),
  reply: (text) => {
    talk(answer(`a${++said}`, text), false);
    const { activeSessionId } = foreground.view.session.getState();
    if (activeSessionId)
      fake.emit(activeSessionId, {
        type: "ended",
        outcome: "completed",
        stopReason: null,
        error: null,
      });
  },
};

const agents = {
  selectedId: "chrys",
  configuration: createStore(() => ({
    activeAgentId: "chrys",
    agents: [{ id: "mine", name: "我的 Agent" }],
    discoveredAgents: [],
  })),
  executableConfiguration: (id: string) => ({
    value: "",
    probing: false,
    ...(id === "claude" ? { error: "没有找到" } : { detectedPath: id }),
    probe: () => Promise.resolve(),
  }),
  listBuiltins: () => [
    { id: "chrys", displayName: "Chrys" },
    { id: "codex", displayName: "Codex" },
    { id: "claude", displayName: "Claude Code" },
  ],
  resolve: (id: string) => ({ id, displayName: "Chrys" }),
  scan: () => Promise.resolve(),
} as never;

// ---- Bot ----

const bots = createBots({
  docs: store,
  legacy: () => settings.store.getState(),
});
await bots.load();
const config = createBotConfig({
  docs: store,
  bots,
  setAsk: async (botId, before, after) => {
    const bot = botId === mainBot ? undefined : botId;
    const old = asksOf(ledger.store.getState().permissions, bot).find(
      ({ action }) => action === before,
    );
    if (old && after) return void (await ledger.rename(old.id, after));
    if (old) await ledger.revoke(old.id);
    if (after)
      await ledger.allow({
        action: after,
        isAsk: true,
        project: null,
        ...(bot ? { bot } : {}),
      });
  },
  removeTimer: (id) => scheduler.change(id, { deleted: true }),
});
await config.load();
const lifecycle = createBotLifecycle({
  bots,
  ledger,
  scheduledTasks: { ...scheduler, registerExecutor: () => () => {} },
  matters: matterStore,
  actions,
  threads,
  executorFor: ({ id, name }) => ({ id: executorOf(id), name }) as never,
});
const plans = createPlans({ docs: store, lifecycle, scheduleText });
if (params.has("plan")) await plans.put(releasePlan);
const creation = createCreation({
  threads,
  plans,
  lifecycle,
  bots: bots.others,
  openThread: (threadId) => view.setState({ page: "chat", threadId }),
  send: (threadId, text) => chat.sendSoon(threadId, text),
  advisor: {
    recent: () =>
      params.has("reading")
        ? new Promise(() => {})
        : Promise.resolve(params.has("empty") ? [] : ideas),
    known: () => undefined,
  },
});

let discount = 50;
const frame = createSupervisorFrame((path) =>
  path.endsWith("十二月更新.md")
    ? draft(discount)
    : `# ${path.split(/[\\/]/).at(-1)}\n\n内容`,
);
const { workbench } = frame;
documents.current = frame.documents;
/** 它把稿子改了。 */
Object.assign(window, {
  revisePlan: () => plans.put(revisedPlan),
  /** 用户在对话里说可以，它自己建的。 */
  makePlan: () => plans.make(planThread),
  reviseDraft: () => {
    discount = 60;
    frame.changed();
  },
});
const place = createPlace({
  workbench,
  project,
  scheduledTasks: scheduler,
  matters: matterStore,
  threads,
  view,
  home: () => home,
});
openPath.current = workbench.openPath;
workbench.navigation.getState().openView("project-overview", web);
workbench.navigation.getState().openSidebar("supervisor");
if (params.has("collapsed"))
  workbench.navigation.getState().toggleSidebarCollapsed();

const ui: SupervisorUi = {
  view,
  matters: matterStore,
  actions,
  runner,
  threads,
  bots,
  config,
  breaches,
  navigation: workbench.navigation,
  place,
  slash: createStore(() => ({ extension })),
  lifecycle,
  standing: createStanding({
    bots,
    matters: () => matterStore.store.getState().items,
  }),
  creation,
  plans,
  fileActions: {
    verify: (_root, path) => Promise.resolve({ path, kind: "file" }),
    open: place.openPath,
    openUrl: place.openPath,
  },
  pickFolder: () => Promise.resolve("D:/dev/docs/周报"),
  pickFiles: () => Promise.resolve(["D:/dev/docs/发布说明.md"]),
  waker: {
    store: createStore(() => ({
      looking: params.has("thinking") ? ["m-promo"] : [],
      pending: [],
    })),
    wake: () => {},
    usedToday: () => 4,
  },
  chat,
  settings,
  ledger,
  runs,
  runsVersion: createStore(() => 0),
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
        agents={agents}
        executors={[]}
      />
    ),
  },
  project,
  agents,
  board: {
    tasks: createStore(() => board.store.getState().tasks),
    openTask: (id) => void opened.push(id),
  },
  conversationView,
  home: () => home,
  openThread: (threadId) => view.setState({ page: "chat", threadId }),
  openMatter: (threadId) => view.setState({ page: "chat", threadId }),
  openRunChat: (run) => {
    opened.push(run.session!.sessionId);
    return Promise.resolve();
  },
  openSession: ({ sessionId }) => {
    opened.push(sessionId);
    return Promise.resolve();
  },
  openSource: ({ sessionId }) => {
    opened.push(sessionId);
    return Promise.resolve();
  },
  decide: async (id, choice) => {
    await ledger.decide(id, choice);
  },
  saveFile: (_name, contents) => {
    saved.push(contents);
    return Promise.resolve(true);
  },
};
const wrap = (View: ComponentType) => () => (
  <SupervisorUiContext value={ui}>
    <View />
  </SupervisorUiContext>
);
workbench.register("sidebar", {
  id: "supervisor",
  label: "Supervisor",
  Icon: BotIcon,
  View: wrap(SupervisorSidebar),
  WorkArea: wrap(SupervisorWorkspace),
  frame: place.frame,
  PanelLead: wrap(ProjectLead),
});
workbench.register("panels", {
  id: progressPanel,
  launcher: {
    label: "进展",
    description: "目标、完成标准、证据和执行会话",
    Icon: FlagIcon,
    order: -30,
    availability: {
      subscribe: place.store.subscribe,
      available: () => view.getState().threadId.startsWith("m-"),
    },
  },
  View: wrap(ProgressTab),
});
workbench.register("panels", {
  id: runPanel,
  present: () => ({ title: "任务结果" }),
  View: (props) => (
    <SupervisorUiContext value={ui}>
      <RunTab {...props} />
    </SupervisorUiContext>
  ),
});
Object.assign(window, { place, workbench });

createRoot(document.getElementById("root")!).render(
  <WorkbenchContext.Provider value={workbench}>
    <div className="flex h-dvh bg-base text-ink">
      <aside className="flex w-64 shrink-0 flex-col border-r border-line bg-sidebar">
        <SupervisorUiContext value={ui}>
          <SupervisorSidebar />
        </SupervisorUiContext>
      </aside>
      <main className="min-w-0 flex-1">
        <ContentArea />
      </main>
      <HintTooltip />
    </div>
  </WorkbenchContext.Provider>,
);
