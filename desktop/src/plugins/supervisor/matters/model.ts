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
  /** 文件的完整路径；from 可能是相对项目的。 */
  readonly path?: string;
  /** Bot 核对过、原样带上来的，写是哪个 Bot。 */
  readonly by?: string;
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
  /** 交给 Bot 的那一份里，对应原来那件事的哪一条。 */
  readonly of?: string;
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

/** 由谁来做：新开的、接着用的、分出来的会话，工作流，或交给 Bot。 */
export type WorkHow = "new" | "continue" | "fork" | "workflow" | "bot";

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

/** design 在想怎么查；look 照设计查，只能看；try 照设计查，可以跑命令。 */
export type CritiqueStep = "design" | "look" | "try";

export interface Work {
  readonly id: string;
  readonly title: string;
  /** 交给会话的话。 */
  readonly task: string;
  /** 交给 Bot 的可以和项目无关，这时为空。 */
  readonly project: string;
  readonly how: WorkHow;
  /** 交给哪个 Bot；名字留着，它被删掉后还看得懂。 */
  readonly bot?: { readonly id: string; readonly name: string };
  /** 在那个 Bot 那边是哪件事，开始之后才有。 */
  readonly matterId?: string;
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
  /** 交付之前另找来挑错的，没参与做，也不负责哪条标准。 */
  readonly isCritique?: true;
  /** 挑错走到哪一步。 */
  readonly critiqueStep?: CritiqueStep;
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
  /** 打回重做：第几次，和最近一次差在哪，写给用户看。 */
  readonly rework?: {
    readonly count: number;
    readonly why: string;
    readonly at: number;
  };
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
  | "limit"
  /** Bot 做完交回了，等交代它的那件事来核对。 */
  | "handed"
  /** Bot 拿不准，在问交代它的那件事。 */
  | "upward";

/** 等的是交代它的一方，不是用户。 */
export const isUpward = (kind: WaitingKind) =>
  kind === "handed" || kind === "upward";

/** 汇报里的单条交付或改动项，让用户不翻会话也能看清改了哪。 */
export interface WaitingDeliverable {
  /** 改动的文件、模块或入口路径。 */
  readonly target: string;
  /** 做了什么改动或产出。 */
  readonly detail: string;
}

/** 待决策时的一个备选方案，便于在汇报箱里直接比较和拍板。 */
export interface WaitingOption {
  /** 方案名，例如「方案 A：DOM 浮层叠加」。 */
  readonly label: string;
  /** 做法、优缺点、成本或影响。 */
  readonly detail: string;
  /** Supervisor 推荐这一项。 */
  readonly recommended?: true;
}

export interface Waiting {
  readonly kind: WaitingKind;
  readonly text: string;
  /** 请用户验收时：做成了什么，他通过后留作结果。 */
  readonly result?: string;
  /** 核心改动与交付清单。 */
  readonly deliverables?: readonly WaitingDeliverable[];
  /** 备选方案对比（待决策时提供）。 */
  readonly options?: readonly WaitingOption[];
  /** 需要用户留意、默认取舍或体验确认的入口与风险。 */
  readonly attention?: string;
  /** 另外挑过错的，每一条怎么处理的；没查完先给他看的，还差哪些。平时的活没有。 */
  readonly checked?: string;
  readonly category?: string;
  /** 这次交给用户在账本里的记录，处理后标上结果。 */
  readonly recordId?: string;
  readonly workId?: string;
  /** 用户刚就这件事说过话：他知道了，不再催。 */
  readonly isHeard?: true;
  /** 他回了什么，如“我去办，好了告诉你”；事情还没定，留着给他看。 */
  readonly said?: string;
  /** 交回时：做完之后还要别人接着做什么。 */
  readonly next?: string;
  /** 交回之前用户已经看过、通过了。 */
  readonly isAccepted?: true;
  readonly at: number;
}

/** 目标或标准的一次改动，留着改之前和之后的。 */
export interface MatterChange {
  readonly id: string;
  readonly at: number;
  readonly by: "user" | "supervisor";
  /** 用户的原话，或改动的理由。 */
  readonly basis: string;
  readonly before: MatterTerms;
  readonly after: MatterTerms;
}

/** 用户确认的内容。 */
export interface MatterTerms {
  readonly title: string;
  readonly goal: string;
  readonly criteria: readonly Criterion[];
}

/** 出了错很难收回的几种：算钱、删改数据、权限、发到外面。 */
export type MatterRisk = "money" | "data" | "access" | "sent";

export interface MatterTrace {
  readonly at: number;
  readonly by: "user" | "supervisor" | "session" | "system";
  readonly text: string;
  readonly workId?: string;
}

export interface MatterOrigin {
  /** supervisor 是 Supervisor 交给 Bot 的。 */
  readonly kind:
    "user" | "task" | "schedule" | "found" | "legacy" | "supervisor";
  readonly text: string;
}

export interface Matter extends MatterTerms {
  readonly id: string;
  /** 归哪个 Bot 管；没有时归 Supervisor。 */
  readonly owner?: string;
  /** 从哪件事的哪一份交来的；用户直接交代的没有。 */
  readonly parent?: { readonly matterId: string; readonly workId: string };
  /** 接着哪件做：Bot 做完了用户直接交代的那件，后续由 Supervisor 安排成这件。 */
  readonly follows?: string;
  readonly decisions: readonly MatterDecision[];
  readonly sources: readonly MatterSource[];
  readonly unsure: readonly string[];
  /** 出了错很难收回的是哪一种；平时的活没有。 */
  readonly risk?: MatterRisk;
  /** 用户说不用挑错、直接交。 */
  readonly isDirect?: true;
  /** 请用户看过几次；Bot 直接交给用户的，再请一次说明上次没通过。 */
  readonly reviews?: number;
  /** 用户直接交代给 Bot 的，他看过没通过几次、最近一次差在哪。 */
  readonly rework?: { readonly count: number; readonly why: string };
  readonly works: readonly Work[];
  readonly origin: MatterOrigin;
  readonly taskId: string | null;
  /** 还没安排执行会话时，归在哪个项目；安排了之后看执行会话。 */
  readonly project?: string;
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

const waitingLabels: Readonly<Record<WaitingKind, string>> = {
  start: "待确认",
  question: "待回答",
  review: "待验收",
  session: "待授权",
  stopped: "已停止",
  failed: "出错了",
  limit: "待继续",
  handed: "待核对",
  upward: "待答复",
};
export const waitingLabel = (kind: WaitingKind) => waitingLabels[kind];

/** 他知道了、说以后再定的：不催，也不亮。 */
const shelvedLabel = "已搁置";

/** 一句话说现在怎么样；Supervisor 正在看，或看到一半在等用户允许时说这个。 */
export function statusText(
  matter: Matter,
  isThinking = false,
  isAsking = false,
): string {
  if (matter.outcome)
    return matter.outcome === "completed" ? "已完成" : "已取消";
  if (isAsking) return waitingLabels.session;
  if (isThinking) return "核对中";
  const { waiting } = matter;
  if (waiting)
    return waiting.isHeard ? shelvedLabel : waitingLabels[waiting.kind];
  if (!matter.approved) return matter.isIdea ? "待讨论" : "商量中";
  const running = matter.works.filter(
    ({ status }) => status === "running" || status === "waiting",
  );
  if (running.length && running.every(({ isCritique }) => isCritique))
    return "交付前审查中";
  const round = Math.max(0, ...running.map(({ rework }) => rework?.count ?? 0));
  if (round) return `第 ${round} 次返工中`;
  const names = [...new Set(running.flatMap(({ bot }) => bot?.name ?? []))];
  const sessions = running.filter(({ bot }) => !bot).length;
  if (names.length)
    return `${names.join("、")}${sessions ? `和 ${sessions} 个会话` : ""}执行中`;
  if (sessions) return `${sessions} 个会话执行中`;
  return matter.works.some(({ status }) => status === "queued")
    ? "排队中"
    : "推进中";
}

/** 一项正在做的说给用户听：在做什么；又改一次的，说为什么。 */
export function workDoingText({
  title,
  bot,
  isCritique,
  critiqueStep,
  rework,
}: Pick<Work, "title" | "bot" | "isCritique" | "critiqueStep" | "rework">): {
  readonly title: string;
  readonly reason: string;
} {
  if (isCritique)
    return {
      title: `交付前审查：${critiqueStep === "design" ? "制定审查方案" : "按方案逐项审查"}`,
      reason:
        "此项工作出错后难以挽回，由未参与的会话独立审查，通常需要几分钟。回复“直接交”可跳过",
    };
  return {
    title: `${bot ? `${bot.name}：` : ""}${title}${rework ? `，第 ${rework.count} 次返工` : ""}`,
    reason: rework?.why ?? "",
  };
}

/** 这件事归在哪个项目：第一项安排在哪做；还没安排时看记下时写的。 */
export const projectOf = ({
  works,
  project,
}: Pick<Matter, "works" | "project">): string | null =>
  works.find((work) => work.project)?.project ?? project ?? null;

/** 这件事牵涉到的项目，先后按安排；交给 Bot 的那几份也算。 */
export function projectsOf(
  { works, project }: Pick<Matter, "works" | "project">,
  all: readonly Pick<Matter, "id" | "works" | "project">[],
): readonly string[] {
  const own = works.flatMap((work) => {
    const child = all.find(({ id }) => id === work.matterId);
    return [work.project, ...(child ? projectsOf(child, []) : [])];
  });
  return [...new Set([...own, project].filter((path) => !!path))] as string[];
}

/** 做到了几条；结束了的算全做完。 */
export function progressOf({
  criteria,
  outcome,
}: Pick<Matter, "criteria" | "outcome">) {
  const total = criteria.length;
  const done =
    outcome === "completed" ? total : criteria.filter(isProven).length;
  return { done, total };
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

export const sameProject = (a: string | null, b: string | null) =>
  Boolean(a) && Boolean(b) && pathKey(a!) === pathKey(b!);

export const sameSession = (
  a: Pick<SessionRef, "workspacePath" | "sessionId">,
  b: Pick<SessionRef, "workspacePath" | "sessionId">,
) =>
  a.sessionId === b.sessionId &&
  pathKey(a.workspacePath) === pathKey(b.workspacePath);

/** 这一项用着的会话；还没分出来的不算占用原会话。 */
export const sessionOf = (work: Work): SessionRef | undefined =>
  work.session ?? (work.how === "continue" ? work.from : undefined);

export const howText = (
  work: Pick<Work, "how" | "from" | "workflow" | "bot">,
) =>
  work.how === "bot"
    ? `交给「${work.bot?.name ?? "Bot"}」`
    : work.how === "workflow"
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
): readonly Work[] => {
  const makers = works.filter(({ isCritique }) => !isCritique);
  return makers.length === 1
    ? makers
    : makers.filter(({ criteria }) => criteria?.includes(criterionId));
};

/** 没有哪一项负责的标准；没写过分工的旧事项不算。 */
export const unowned = (matter: Pick<Matter, "works" | "criteria">) =>
  matter.works.some(({ criteria }) => criteria?.length)
    ? matter.criteria.filter(({ id }) => !ownersOf(matter, id).length)
    : [];

/** 占着项目的：交给 Bot 的由它开的会话占，它那一份不占。 */
export const holdsWorkspace = (work: Work) =>
  !work.isReadOnly &&
  work.how !== "bot" &&
  (work.status === "running" || work.status === "waiting");

/** 要提醒用户的：自己停下的、已经回过话的、等交代它的一方的都不催。 */
export const isPressing = (waiting: Waiting | undefined) =>
  waiting !== undefined &&
  waiting.kind !== "stopped" &&
  !isUpward(waiting.kind) &&
  !waiting.isHeard;

/** 归 Supervisor 管的，和某个 Bot 管的。 */
/**
 * 用户交代的每一件，不管谁在办；Supervisor 转给 Bot 的那几份算在原来那件里，不另列。
 * 原来那件已经结束、那一份又重新打开的，没有地方可归，自己列出来。
 */
export const listed = (items: readonly Matter[]): readonly Matter[] =>
  items.filter((matter) => listedAs(matter, items) === matter);
/** 列表里代表它的是哪一件：自己，或它归的那件。 */
export function listedAs(matter: Matter, items: readonly Matter[]): Matter {
  const { parent } = matter;
  if (!parent) return matter;
  const from = items.find(({ id }) => id === parent.matterId);
  return from && (isOpen(from) || !isOpen(matter))
    ? listedAs(from, items)
    : matter;
}

export const isOwnedBy = (
  { owner }: Pick<Matter, "owner">,
  botId: string,
): boolean => (owner ?? "main") === botId;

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
