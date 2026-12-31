/** Supervisor 验收页里的三个 Bot：各自的配置、手上的工作、说过的话，和新建时给的建议。 */
import type { BotProposal } from "../../src/plugins/supervisor/bots/advisor.ts";
import type { BotChange } from "../../src/plugins/supervisor/bots/config.ts";
import {
  defaultPace,
  type Bot,
} from "../../src/plugins/supervisor/bots/model.ts";
import type {
  Matter,
  Work,
  WorkSession,
} from "../../src/plugins/supervisor/matters/model.ts";

const day = 86_400_000;
const at = Date.now() - 600_000;
const shop = "D:/dev/商城";
const orders = "D:/dev/订单服务";

const skills = (...ids: readonly string[]) =>
  ids.map((id) => ({ id, isOn: true }));
const bot = (id: string, name: string, extra: Partial<Bot>): Bot => ({
  id,
  name,
  look: { face: "wave", tint: "rose" },
  duty: "",
  takes: [],
  leaves: [],
  folder: "",
  isOpen: true,
  skills: [],
  tools: [],
  sources: [],
  agentId: "chrys",
  rules: [],
  isAuto: true,
  dailyLimit: 60,
  ...defaultPace,
  createdAt: at - 30 * day,
  updatedAt: at,
  ...extra,
});

export const bots: readonly Bot[] = [
  bot("bot-dev", "开发", {
    look: { face: "goggles", tint: "blue" },
    duty: "拆分开发工作，安排会话完成并核对",
    takes: ["跨项目的功能", "分几步做的改造", "涉及多处的缺陷修复"],
    leaves: ["一个会话能改完的小改动", "上线前回归", "合入和发布"],
    skills: skills("split", "review"),
    tools: ["sessions", "works"],
    weak: [
      {
        what: "改对外的接口",
        why: "两次漏改调用它的页面，订单页显示成 0 元",
        at,
      },
    ],
    wish: {
      text: "线上的日志放在哪",
      why: "知道之后，出了问题它能自己先查原因，不用等你贴过来",
      at,
    },
    createdAt: at - 30 * day,
  }),
  bot("bot-qa", "测试", {
    look: { face: "think", tint: "green" },
    duty: "上线前回归和问题复现",
    takes: ["上线前回归", "问题复现", "修复后的复测"],
    leaves: ["修改代码", "补写单元测试"],
    skills: skills("verify", "diagnose"),
    tools: ["sessions", "works", "commands"],
    isTrial: true,
    createdAt: at - 20 * day,
  }),
  bot("bot-write", "文案", {
    duty: "撰写和修改对外发布的文字",
    takes: ["上线公告", "用户故事", "已有稿件的修改"],
    leaves: ["接口文档", "代码注释"],
    folder: "D:/dev/docs/公告",
    skills: [
      ...skills("survey", "write", "revise"),
      {
        id: "own-tone",
        isOn: true,
        own: {
          name: "活动稿的口吻",
          use: "写活动预热和上线公告时",
          text: "先说用户能得到什么，再说怎么参加。\n\n不写“重磅”“震撼”这类词。",
        },
      },
    ],
    tools: ["sessions", "files"],
    sources: ["D:/dev/docs/品牌用语.md"],
    rules: [
      {
        id: "r-title",
        text: "标题不超过 15 个字",
        from: "以后标题都控制在 15 个字以内",
        at: at + 60_000,
      },
      {
        id: "r-name",
        text: "正文第一次提到产品时写全名",
        from: "你写的",
        at: at - 12 * day,
      },
    ],
    createdAt: at - 12 * day,
  }),
];

const session = (
  sessionId: string,
  title: string,
  workspacePath: string,
): WorkSession => ({
  workspacePath,
  agentKey: "chrys",
  agentId: "chrys",
  sessionId,
  title,
});
const work = (id: string, title: string, extra: Partial<Work>): Work => ({
  id,
  title,
  task: title,
  project: shop,
  how: "new",
  reason: "",
  after: [],
  references: [],
  status: "running",
  note: "",
  reply: "",
  seenAt: 0,
  pushes: 0,
  isSent: true,
  ...extra,
});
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
  trace: [],
  approved: { at, basis: "可以，开始吧" },
  next: 9,
  createdAt: at,
  updatedAt: at,
  ...extra,
});
const open = (id: string, text: string) => ({
  id,
  text,
  state: "open" as const,
  note: "",
});
const from = (workId: string) => ({ matterId: "m-launch", workId });

export const botMatters: readonly Matter[] = [
  matter("m-launch", "会员日满减上线", {
    project: shop,
    goal: "会员日当天满 300 减 50 上线，下单、订单页和日报三边金额一致，公告同一天发出",
    criteria: [
      {
        ...open("c1", "三个项目按同一个规则算，测试全部通过"),
        state: "met",
        evidence: {
          kind: "command",
          quote: "31 passed",
          from: "npm test（测试 自己跑的）",
          at,
          by: "测试",
        },
      },
      open("c2", "回归通过，发现的问题都复测过"),
      open("c3", "公告定稿"),
    ],
    works: [
      work("w1", "三个项目加满减", {
        how: "bot",
        bot: { id: "bot-dev", name: "开发" },
        matterId: "m-dev-1",
        project: "",
        criteria: ["c1"],
        status: "closed",
        note: "订单服务、商城和日报都改好了，31 个用例通过",
      }),
      work("w2", "上线前回归", {
        how: "bot",
        bot: { id: "bot-qa", name: "测试" },
        matterId: "m-qa-1",
        project: "",
        criteria: ["c2"],
        after: ["w1"],
        status: "running",
      }),
      work("w3", "上线公告", {
        how: "bot",
        bot: { id: "bot-write", name: "文案" },
        project: "",
        criteria: ["c3"],
        after: ["w2"],
        status: "planned",
        isSent: undefined,
      }),
    ],
    updatedAt: at + 300_000,
  }),
  matter("m-dev-1", "三个项目加满减", {
    owner: "bot-dev",
    parent: from("w1"),
    origin: { kind: "supervisor", text: "会员日满减上线" },
    outcome: "completed",
    result: "三个项目按同一个规则算，31 个用例通过",
    works: [
      work("w1", "订单服务加满减规则", {
        project: orders,
        session: session("s-dev-1", "订单服务加满减规则", orders),
        status: "closed",
      }),
      work("w2", "订单页显示满减", {
        session: session("s-dev-2", "订单页显示满减", shop),
        status: "closed",
      }),
    ],
    updatedAt: at + 100_000,
  }),
  matter("m-qa-1", "上线前回归", {
    owner: "bot-qa",
    parent: from("w2"),
    origin: { kind: "supervisor", text: "会员日满减上线" },
    criteria: [
      open("c1", "下单、订单页和日报的金额对得上"),
      open("c2", "退款不多退"),
    ],
    works: [
      work("w1", "退款和取消的边界", {
        project: orders,
        session: session("s-qa-1", "退款和取消的边界", orders),
        status: "running",
      }),
    ],
    updatedAt: at + 250_000,
  }),
  matter("m-dev-2", "日报差 1 分的问题", {
    owner: "bot-dev",
    project: orders,
    goal: "日报的净额和订单服务对得上",
    criteria: [open("c1", "用昨天的数据重算，差额为 0")],
    waiting: {
      kind: "question",
      text: "订单服务的[[日报差 1 分的问题]]查到了：退款按件取整，日报按单取整。统一按哪种算？",
      category: "计算口径",
      options: [
        {
          label: "都按件取整",
          detail: "和退款到账的金额一致，日报要重算最近 7 天。",
          recommended: true,
        },
        { label: "都按单取整", detail: "日报不用动，部分退款会多退 1 分。" },
      ],
      at: at + 200_000,
    },
    isUnseen: true,
    updatedAt: at + 200_000,
  }),
  matter("m-write-1", "十二月更新公告", {
    owner: "bot-write",
    project: "D:/dev/docs",
    goal: "发给用户的十二月更新公告",
    criteria: [
      {
        ...open("c1", "写清三项更新和怎么用"),
        state: "met",
        evidence: {
          kind: "file",
          quote: "满 300 自动减 50",
          from: "公告/十二月更新.md",
          at,
        },
      },
    ],
    waiting: {
      kind: "review",
      text: "[[十二月更新公告]]写好了，标题给了三个备选，确认没问题我就收尾，行吗？",
      result:
        "公告定稿：D:\\dev\\docs\\公告\\十二月更新.md，三项更新各一段，附三个标题备选。",
      deliverables: [
        {
          target: "D:/dev/docs/公告/十二月更新.md",
          detail: "正文 620 字，标题备选在文末",
        },
      ],
      at: at + 150_000,
    },
    updatedAt: at + 150_000,
  }),
];

/** 「文案」写好的那篇稿子。 */
export const draft = (discount: number) =>
  [
    "# 满 300 减 50，下单自动减",
    "",
    "十二月起，商城有三项更新：",
    "",
    `- **满减**：会员折后满 300 元，自动减 ${discount} 元，每单一次。`,
    "- **退款**：按实际付的金额退。",
    "- **订单页**：优惠单独列一行。",
    "",
    "## 标题备选",
    "",
    "1. 满 300 减 50，下单自动减",
    "2. 十二月起，满 300 立减 50",
    "3. 会员日前，先把优惠用起来",
  ].join("\n");

/** 在「文案」的主对话里说了一句，它记成了规则。 */
export const botChanges: readonly BotChange[] = [
  {
    id: "g-title",
    at: at + 60_000,
    botId: "bot-write",
    threadId: "bot-write",
    basis: "以后标题都控制在 15 个字以内",
    edit: { kind: "rule", after: bots[2]!.rules[0]! },
  },
  {
    // 它在主对话里看出「开发」缺什么，自己补上的。
    id: "g-dev",
    at: at + 60_000,
    botId: "bot-dev",
    threadId: "main",
    by: "supervisor",
    basis: "两次漏改调用接口的页面，补上改完要查一遍谁在用",
    edit: {
      kind: "skill",
      after: {
        id: "own-callers",
        isOn: true,
        own: { name: "查谁在用", use: "改对外的接口时", text: "搜一遍谁在用" },
      },
    },
  },
];

const nothing = { skills: [], rules: [], asks: [], timers: [] };
export const proposals: readonly BotProposal[] = [
  {
    id: "weekly",
    title: "整理周报",
    seen: "近 30 天 4 次",
    name: "周报",
    duty: "汇总各项目的进展，形成周报",
    takes: ["周报", "阶段总结"],
    leaves: ["日报", "对外公告"],
    skills: skills("report"),
    tools: ["sessions", "files"],
    rules: ["篇幅不超过一页"],
    asks: ["引用数据"],
    timers: [
      {
        id: "t-weekly",
        name: "撰写本周周报",
        prompt: "汇总本周各项目的进展，写成周报",
        schedule: {
          kind: "weekly",
          weekdays: [5],
          time: "16:00",
          timeZone: "local",
        },
      },
    ],
    more: {
      ...nothing,
      skills: skills("survey"),
      rules: ["数字写明口径和来源"],
      asks: ["引用数据"],
    },
  },
  {
    id: "deps",
    title: "升级依赖",
    seen: "近 30 天 3 次",
    name: "依赖",
    duty: "跟踪依赖的安全更新，安排会话升级并验证",
    takes: ["安全更新", "大版本升级"],
    leaves: ["业务功能"],
    skills: skills("verify"),
    tools: ["sessions", "works", "commands"],
    rules: ["提交信息使用中文"],
    asks: ["安装依赖"],
    timers: [],
    more: nothing,
  },
  {
    id: "answers",
    title: "回复用户反馈",
    seen: "近 30 天 6 次",
    name: "反馈",
    duty: "查清用户反馈的原因，写出回复",
    takes: ["用户反馈", "客服转来的问题"],
    leaves: ["修改代码"],
    skills: skills("survey", "write"),
    tools: ["sessions", "files"],
    rules: ["先写结论，再写依据"],
    asks: ["提到客户"],
    timers: [],
    more: nothing,
  },
];
