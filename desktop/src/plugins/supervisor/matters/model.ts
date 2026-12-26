/**
 * 事项：用户和 Supervisor 共同推进的一件事。
 *
 * 程序只保存事实、守住规则，下一步做什么由 Supervisor 判断，所以这里没有「流程走到第几步」：
 * 状态由开始没有、在等什么、结束没有推出来，不单独存，免得两边对不上。
 */
import { pathKey } from "../../../shared/panelPaths.ts";

export type MatterStatus =
  /** Supervisor 发现的，用户还没回应。 */
  | "idea"
  /** 目标或标准还没谈清。 */
  | "discussing"
  /** 有会话在做，或 Supervisor 在核对。 */
  | "active"
  /** 要用户决定、授权或验收。 */
  | "waiting"
  | "ended";

export interface SessionRef {
  readonly workspacePath: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly title: string;
}

/** 已经打开、可以说话的会话。 */
export interface WorkSession extends SessionRef {
  readonly agentKey: string;
}

/** 证据取自哪里：命令的输出、文件内容、用户的原话，或只是会话自己说的。 */
export type EvidenceKind = "command" | "file" | "user" | "reply";

export interface Evidence {
  /** 命令在哪个项目里运行：之后同一个项目又改过，就要重新验证。 */
  readonly project?: string;
  readonly kind: EvidenceKind;
  /** 原文里的一段，程序核对过确实有。 */
  readonly quote: string;
  /** 出自哪条命令、哪个文件或哪个会话。 */
  readonly from: string;
  readonly at: number;
}

export interface Criterion {
  readonly id: string;
  readonly text: string;
  readonly state: "open" | "met" | "unmet";
  /** 一句话结论。 */
  readonly note: string;
  readonly evidence?: Evidence;
  readonly checkedAt?: number;
}

export interface MatterDecision {
  readonly id: string;
  readonly text: string;
  /** 出处：用户的原话，或哪个会话。 */
  readonly basis: string;
  readonly at: number;
}

/** 读过、用上了的会话，和它说明了什么。 */
export interface MatterSource {
  readonly session: SessionRef;
  readonly said: string;
  readonly isOwn?: true;
}

export type WorkHow = "new" | "continue" | "fork" | "workflow";

export type WorkStatus =
  /** 事项还没开始，或在等前一项。 */
  | "planned"
  /** 同一个项目里有别的执行会话在改，排着队。 */
  | "queued"
  | "running"
  /** 停下了：做完、提问或告一段落，由 Supervisor 看。 */
  | "idle"
  /** 会话停在等授权或回答的地方。 */
  | "waiting"
  | "failed"
  /** 用户停下的；用户说接着做才继续。 */
  | "stopped"
  /** 不再需要它做什么了。 */
  | "closed";

export interface Outbox {
  readonly text: string;
  /** busy 会话还在回复；viewing 用户正看着它。 */
  readonly reason: "busy" | "viewing";
  readonly at: number;
}

/** 从旧会话问来、带给执行会话的结论。 */
export interface Reference {
  readonly id: string;
  readonly session: SessionRef;
  readonly question: string;
  readonly answer: string;
  readonly source: "copy" | "record";
  readonly at: number;
}

export interface Work {
  readonly id: string;
  readonly title: string;
  /** 交给会话的话。 */
  readonly task: string;
  readonly project: string;
  readonly how: WorkHow;
  /** 接着用或分出自哪个会话。 */
  readonly from?: SessionRef;
  readonly workflow?: {
    readonly id: string;
    readonly entry: string;
    readonly name: string;
  };
  /** 为什么这么安排。 */
  readonly reason: string;
  /** 负责哪几条完成标准；只有一项时不用写。 */
  readonly criteria?: readonly string[];
  /** 没做成，由别的一项接手了；结束了不等于做完。 */
  readonly isReplaced?: true;
  /** 只查看、不改文件，不用排队。 */
  readonly isReadOnly?: true;
  /** 要等哪几项做完。 */
  readonly after: readonly string[];
  readonly references: readonly Reference[];
  readonly status: WorkStatus;
  readonly session?: WorkSession;
  readonly run?: { readonly project: string; readonly runId: string };
  /** 最近一次停下时用的 Agent 和模型；会话关掉后仍按它看能替用户定多少。 */
  readonly environment?: { readonly key: string; readonly label: string };
  /** 交代的内容已经发出；没发出过时重试发的是完整内容。 */
  readonly isSent?: true;
  /** 出错的原因、工作流走到哪一步，或做完的结论。 */
  readonly note: string;
  /** 会话最后的回复，截短。 */
  readonly reply: string;
  readonly outbox?: Outbox;
  /** 用户最后一次在会话里说的话处理到什么时候。 */
  readonly seenAt: number;
  /** 连续推进了几次还没有新的标准做到。 */
  readonly pushes: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
}

export type WaitingKind =
  /** 谈清了，等用户说开始。 */
  | "start"
  | "question"
  | "review"
  /** 执行会话在等授权或回答。 */
  | "session"
  /** 用户停下了会话。 */
  | "stopped"
  | "failed"
  /** 推进几次没有新进展，或今天的自动推进次数用完。 */
  | "limit";

export interface Waiting {
  readonly kind: WaitingKind;
  readonly text: string;
  /** 请用户验收时：做成了什么，他通过后留作结果。 */
  readonly result?: string;
  /** Supervisor 替用户拟好的回答，用户看过、改过后再发。 */
  readonly reply?: string;
  readonly category?: string;
  /** 这次交给用户在账本里的记录，处理后标上结果。 */
  readonly recordId?: string;
  readonly workId?: string;
  /** 用户刚就这件事说过话：他知道了，不再催。 */
  readonly isHeard?: true;
  /** 他回了什么，如“我去办，好了告诉你”；事情还没定，留着给他看。 */
  readonly said?: string;
  readonly at: number;
}

/** 目标或标准的一次改动，可以撤回。 */
export interface MatterChange {
  readonly id: string;
  readonly at: number;
  readonly by: "user" | "supervisor";
  /** 用户的原话，或改动的理由。 */
  readonly basis: string;
  readonly before: MatterTerms;
  readonly after: MatterTerms;
  readonly isUndone?: true;
}

/** 用户确认的内容。 */
export interface MatterTerms {
  readonly title: string;
  readonly goal: string;
  readonly criteria: readonly Criterion[];
}

export interface MatterTrace {
  readonly at: number;
  readonly by: "user" | "supervisor" | "session" | "system";
  readonly text: string;
  readonly workId?: string;
}

export interface MatterOrigin {
  readonly kind: "user" | "task" | "schedule" | "found" | "legacy";
  readonly text: string;
}

export interface Matter extends MatterTerms {
  readonly id: string;
  readonly decisions: readonly MatterDecision[];
  readonly sources: readonly MatterSource[];
  readonly unsure: readonly string[];
  readonly works: readonly Work[];
  readonly origin: MatterOrigin;
  readonly taskId: string | null;
  readonly isIdea?: true;
  /** 用户同意开始的依据。 */
  readonly approved?: { readonly at: number; readonly basis: string };
  readonly waiting?: Waiting;
  readonly outcome?: "completed" | "dropped";
  readonly result: string;
  /** Supervisor 自己结束的，账本里是哪一条；用户重新打开时标上他撤回了。 */
  readonly endRecordId?: string;
  /** 请用户验收、他已经回了话的那一条；随后通过了要改记成直接通过。 */
  readonly answeredRecordId?: string;
  /** 他说了话，但还不知道定没定下来的那个问题；这一轮没有照着办，就接着等他。 */
  readonly asked?: Waiting;
  readonly changes: readonly MatterChange[];
  readonly trace: readonly MatterTrace[];
  /** 有新情况，用户还没打开看过。 */
  readonly isUnseen?: true;
  /** 下一个短编号。 */
  readonly next: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const statusOf = (matter: Matter): MatterStatus =>
  matter.outcome
    ? "ended"
    : matter.waiting
      ? "waiting"
      : matter.approved
        ? "active"
        : matter.isIdea
          ? "idea"
          : "discussing";

export const isOpen = (matter: Matter) => matter.outcome === undefined;

/** 有会话在做、排着队，或有话等着发：不用管它，自己会有下一步。 */
export const hasMovingWork = ({ works }: Pick<Matter, "works">) =>
  works.some(
    ({ status, outbox }) =>
      status === "running" ||
      status === "queued" ||
      status === "waiting" ||
      outbox !== undefined,
  );

export type MatterGroup =
  "waiting" | "idea" | "active" | "discussing" | "ended";
export const groupLabels: Readonly<Record<MatterGroup, string>> = {
  waiting: "等你",
  idea: "想和你聊",
  active: "推进中",
  discussing: "商量中",
  ended: "已结束",
};
export const groups: readonly MatterGroup[] = [
  "waiting",
  "idea",
  "active",
  "discussing",
  "ended",
];

const waitingLabels: Readonly<Record<WaitingKind, string>> = {
  start: "等你确认开始",
  question: "等你回答",
  review: "等你验收",
  session: "会话在等你",
  stopped: "你停下了",
  failed: "出错了",
  limit: "停下找你",
};
export const waitingLabel = (kind: WaitingKind) => waitingLabels[kind];

/** 一句话说现在怎么样；Supervisor 正在看，或看到一半在等用户允许时说这个。 */
export function statusText(
  matter: Matter,
  isThinking = false,
  isAsking = false,
): string {
  const status = statusOf(matter);
  if (status === "ended")
    return matter.outcome === "completed" ? "已完成" : "不做了";
  if (isAsking) return "等你允许";
  if (isThinking) return "Supervisor 在看";
  if (status === "waiting") return waitingLabels[matter.waiting!.kind];
  if (status === "active") {
    const running = matter.works.filter(
      (work) => work.status === "running" || work.status === "waiting",
    ).length;
    if (running) return running > 1 ? `${running} 个会话在做` : "会话在做";
    return matter.works.some(({ status }) => status === "queued")
      ? "排队中"
      : "推进中";
  }
  return groupLabels[status];
}

export const workStatusLabels: Readonly<Record<WorkStatus, string>> = {
  planned: "还没开始",
  queued: "排队中",
  running: "在做",
  idle: "停下了",
  waiting: "等你处理",
  failed: "出错",
  stopped: "你停下了",
  closed: "结束了",
};

export const evidenceLabels: Readonly<Record<EvidenceKind, string>> = {
  command: "命令输出",
  file: "文件内容",
  user: "你说的",
  reply: "只有会话自己说",
};

export const metCount = ({ criteria }: Pick<Matter, "criteria">) =>
  criteria.filter(({ state }) => state === "met").length;

/** 有能检验的证据才算数，会话自己说的不算。 */
export const isProven = (criterion: Criterion) =>
  criterion.state === "met" &&
  criterion.evidence !== undefined &&
  criterion.evidence.kind !== "reply";

const leadChars = 18;
/** 「免运费：券后满 99 元免」拆成短句和细节；冒号前太长的不算短句。 */
export function splitLead(text: string): {
  readonly lead: string;
  readonly rest: string;
} {
  const at = text.search(/[：:]/);
  const lead = text.slice(0, at).trim();
  const rest = text.slice(at + 1).trim();
  return at > 0 && rest && [...lead].length <= leadChars
    ? { lead, rest }
    : { lead: text, rest: "" };
}

export const sameProject = (a: string | null, b: string | null) =>
  a !== null && b !== null && pathKey(a) === pathKey(b);

export const sameSession = (
  a: Pick<SessionRef, "workspacePath" | "sessionId">,
  b: Pick<SessionRef, "workspacePath" | "sessionId">,
) =>
  a.sessionId === b.sessionId &&
  pathKey(a.workspacePath) === pathKey(b.workspacePath);

/** 这一项用着的会话；还没分出来的不算占用原会话。 */
export const sessionOf = (work: Work): SessionRef | undefined =>
  work.session ?? (work.how === "continue" ? work.from : undefined);

export const howText = (work: Pick<Work, "how" | "from" | "workflow">) =>
  work.how === "workflow"
    ? `用工作流「${work.workflow?.name ?? ""}」`
    : work.how === "continue"
      ? `接着用「${work.from?.title ?? "旧会话"}」`
      : work.how === "fork"
        ? `从「${work.from?.title ?? "旧会话"}」分出`
        : "新开会话";

/** 前面几项都做完了，可以开始。 */
export const isReady = (matter: Matter, work: Work) =>
  work.after.every((id) => {
    const previous = matter.works.find((other) => other.id === id);
    return !previous || previous.status === "closed";
  });

/** 这条标准由哪几项负责；只有一项时就是它。 */
export const ownersOf = (
  { works }: Pick<Matter, "works">,
  criterionId: string,
): readonly Work[] =>
  works.length === 1
    ? works
    : works.filter(({ criteria }) => criteria?.includes(criterionId));

/** 没有哪一项负责的标准；没写过分工的旧事项不算。 */
export const unowned = (matter: Pick<Matter, "works" | "criteria">) =>
  matter.works.some(({ criteria }) => criteria?.length)
    ? matter.criteria.filter(({ id }) => !ownersOf(matter, id).length)
    : [];

/** 会话停下之后会怎样，按安排推出来，写给用户看。 */
export function nextSteps(
  { works, criteria }: Pick<Matter, "works" | "criteria">,
  {
    isAuto,
    endsWithUser,
  }: {
    /** 会话停下时 Supervisor 自己去看。 */
    readonly isAuto: boolean;
    /** 做完由用户通过。 */
    readonly endsWithUser: boolean;
  },
): readonly string[] {
  const running = works.filter(
    ({ status }) => status === "running" || status === "waiting",
  );
  const coming = works.filter(
    ({ status }) => status === "planned" || status === "queued",
  );
  const isLeft = criteria.some((item) => !isProven(item));
  return [
    ...(running.length ? [isAuto ? "Supervisor 核对" : "叫你来看"] : []),
    ...(!running.length && !coming.length && isLeft ? ["没做到的接着做"] : []),
    ...(coming.length
      ? [
          `开始「${coming[0]!.title}」${coming.length > 1 ? `等 ${coming.length} 项` : ""}`,
        ]
      : []),
    endsWithUser ? "你验收" : "全部做到就结束",
  ];
}

export const holdsWorkspace = (work: Work) =>
  !work.isReadOnly && (work.status === "running" || work.status === "waiting");

/** 要提醒用户的：自己停下的、已经回过话的不催。 */
export const isPressing = (waiting: Waiting | undefined) =>
  waiting !== undefined && waiting.kind !== "stopped" && !waiting.isHeard;

/**
 * 换了等的事就是有新情况，不用等了提醒也跟着撤；已结束的由结束时自己定。
 * 提示点只跟着这个亮和灭：用户点开看过就灭，有新情况再亮。
 */
export const withNotice = (before: Matter, after: Matter): Matter =>
  after.outcome || before.waiting?.at === after.waiting?.at
    ? after
    : { ...after, isUnseen: isPressing(after.waiting) ? true : undefined };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 数据库里读出来的一条；缺了关键内容的不用。 */
export function parseMatter(value: unknown): Matter | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.title !== "string" ||
    ![
      "criteria",
      "decisions",
      "sources",
      "unsure",
      "works",
      "changes",
      "trace",
    ].every((key) => Array.isArray(value[key]))
  )
    return null;
  return value as unknown as Matter;
}
