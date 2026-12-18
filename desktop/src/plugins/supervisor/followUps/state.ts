/**
 * 跟进项：Supervisor 手上每件事的记录，应用级保存，与看板待办分开，互相只存关联。
 *
 * - 先写盘再更新界面，逐个排队执行：写盘失败时这次改动不生效，不用回滚；
 * - 会话已经发生的变化是事实，写盘失败也照样显示，下次保存时一起写入；
 * - 过程记录只追加。
 */
import { createStore } from "zustand/vanilla";
import { pathKey } from "../../../shared/panelPaths.ts";

export type FollowUpStatus =
  /** 已整理好，等人点「开始」。 */
  | "proposed"
  /** 已确认，同项目还有别的工作在进行。 */
  | "queued"
  | "running"
  /** 会话在等授权或回答、出错，或内容没有发出。 */
  | "attention"
  /** 会话停下了，等人看结果。 */
  | "review"
  | "paused"
  | "done";

export type Attention =
  | "waiting"
  | "failed"
  | "unsent"
  /** 会话还在跑，但很久没有动静。 */
  | "stalled";

/** Supervisor 为什么要看一眼。 */
export type LookReason = "stopped" | "failed" | "stalled";

/** 人自己新建、没有别的来由时写的。 */
export const manualOrigin = "手动新建";

/** 人没插手时，Supervisor 最多连续让会话接着做几次。 */
export const maxRounds = 2;

/** 这条记录由谁产生：Supervisor、人、会话、程序。 */
export type TraceKind = "supervisor" | "user" | "session" | "system";

export interface TraceEntry {
  readonly at: number;
  readonly kind: TraceKind;
  readonly text: string;
  /** 派发之后人插手：停止、追加消息、暂停、改内容。只记事实。 */
  readonly isIntervention?: true;
}

export interface FollowUpSession {
  readonly workspacePath: string;
  readonly agentKey: string;
  readonly agentId: string;
  readonly sessionId: string;
}

/** 安排来做这件事的旧会话：在原会话里接着做，或从它分出一个新会话。 */
export interface ArrangedSession {
  readonly workspacePath: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly title: string;
  /** 安排时它最后活动的时间。 */
  readonly updatedAt?: number;
  /** 分出一个新会话来做，原会话保持原样。 */
  readonly isFork?: true;
}

/** 安排来做这件事的工作流：从哪个起点开始。 */
export interface ArrangedWorkflow {
  readonly id: string;
  readonly entry: string;
  readonly name: string;
}

/** 开始后由工作流跑的那一次。 */
export interface FollowUpRun {
  readonly project: string;
  readonly runId: string;
}

/** 从旧会话得到、带给执行会话的一个结论。 */
export interface Reference {
  readonly id: string;
  readonly session: ArrangedSession;
  readonly question: string;
  readonly answer: string;
  /** 问会话的副本得到的，还是从会话记录里找到的。 */
  readonly source: "copy" | "record";
  readonly at: number;
}

export interface FollowUpResult {
  readonly text: string;
  readonly evidence?: string;
  /** 工作流交出的结果；会话的取自它最后一条回复。 */
  readonly isReported: boolean;
}

/** Supervisor 替人做的决定：结束这件事，或回答会话的提问。人可以撤回或纠正。 */
export interface Decision {
  /** 账本里那条记录的 ID。 */
  readonly id: string;
  readonly at: number;
  readonly kind: "complete" | "answer";
  /** 结束时的结论，或发给会话的回答。 */
  readonly text: string;
  /** 凭什么：许可、人的原话或目标原文。 */
  readonly basis: string;
  /** 这类事是什么，一句话。 */
  readonly category: string;
  readonly outcome?: "withdrawn" | "corrected";
}

/** 整理跟进项时读过的一个会话，和它说明了什么。 */
export interface Source {
  readonly title: string;
  readonly said: string;
  /** 用户和 Supervisor 自己的对话。 */
  readonly isOwn?: true;
}

/** Supervisor 看过会话后，对一条完成标准的核对。 */
export interface Check {
  /** 核对的是哪一条；完成标准改过后对不上的不再算。 */
  readonly criterion: string;
  readonly isMet: boolean;
  /** 凭什么这么说：测试结果、看过的输出或代码。 */
  readonly evidence: string;
}

/** 完成标准逐条拆开；一行一条，去掉列表符号。 */
export const criteriaOf = (text: string): readonly string[] =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*·•]|\d+[.、)])\s*/, "").trim())
    .filter(Boolean);

/** 每条完成标准和它最近的核对；没核对过的没有 check。 */
export const checklistOf = (
  item: Pick<FollowUp, "criteria" | "approved" | "checks">,
): readonly { readonly criterion: string; readonly check?: Check }[] =>
  criteriaOf(item.approved?.criteria || item.criteria).map((criterion) => {
    const check = item.checks?.find((entry) => entry.criterion === criterion);
    return check ? { criterion, check } : { criterion };
  });

/** 过程里记下的工作流结果。 */
export const resultText = ({
  text,
  evidence,
}: Pick<FollowUpResult, "text" | "evidence">) =>
  `汇报结果：${text}${evidence ? `；${evidence}` : ""}`;

export interface FollowUp {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly criteria: string;
  readonly project: string | null;
  /** 为什么这么安排。 */
  readonly reason: string;
  /** Supervisor 整理时读过的会话、各自说明了什么，给人确认时核对。 */
  readonly sources?: readonly Source[];
  /** Supervisor 整理时还拿不准、没找到的。 */
  readonly unsure?: string;
  /** Supervisor 看过会话后逐条核对完成标准的结果。 */
  readonly checks?: readonly Check[];
  /** 用哪个旧会话；没有旧会话也没有工作流时新建会话。 */
  readonly arrangement?: ArrangedSession;
  /** 用哪个工作流；与 arrangement 只有一个。 */
  readonly workflow?: ArrangedWorkflow;
  /** 从旧会话问来的结论，开始时一起交给执行的会话。 */
  readonly references?: readonly Reference[];
  /** 由什么引起，如人当时说的话。 */
  readonly origin: string;
  readonly taskId: string | null;
  readonly status: FollowUpStatus;
  readonly attention?: Attention;
  /** 应用退出时中断：继续或放弃之前仍占着项目。 */
  readonly isInterrupted?: true;
  /** 工作流停在说不清做没做完的一步：要到运行里处理，重试没有用。 */
  readonly isStuck?: true;
  readonly outcome?: "completed" | "dropped";
  /** 工作流做到哪一步，或出错、没发出、没能照安排开始的原因。 */
  readonly note: string;
  readonly result?: FollowUpResult;
  /** 授权依据：人点「开始」时确认的内容。 */
  readonly approved?: {
    readonly at: number;
    readonly goal: string;
    readonly criteria: string;
  };
  readonly session?: FollowUpSession;
  /** 工作流的这次运行；有它就没有 session。 */
  readonly run?: FollowUpRun;
  /** 目标已经发到会话里，或交给了工作流；没发过时重试发的是完整内容。 */
  readonly isSent?: true;
  /** 这次开始运行的时间。 */
  readonly startedAt?: number;
  /** 开始排队的时间，先排的先开始。 */
  readonly queuedAt?: number;
  /** 等 Supervisor 看一眼或正在看；看完才提醒人。状态一变就作废。 */
  readonly pendingLook?: LookReason;
  /** Supervisor 看过之后给人的说明和建议。状态一变就作废。 */
  readonly advice?: string;
  /** Supervisor 替人拟好的回答，人看过、改过后再发。和 advice 一起作废。 */
  readonly suggestedReply?: string;
  /** 交给人时要人定的是哪类事，人可以一键授权以后它自己定。和 advice 一起作废。 */
  readonly adviceCategory?: string;
  /** 交给人的那次决定在账本里的 ID：人处理后标上结果。和 advice 一起作废。 */
  readonly adviceRecord?: string;
  /** Supervisor 已经连续让会话接着做了几次。 */
  readonly rounds?: number;
  /** 人在会话里接手了：Supervisor 不再插手，直到人交还。 */
  readonly isTakenOver?: true;
  /** 最近一次看它的那段对话。 */
  readonly look?: FollowUpSession & { readonly id: string };
  /** Supervisor 替人做过的决定，旧的在前。 */
  readonly decisions?: readonly Decision[];
  /** 人写好、等会话这一轮停下再发的话。 */
  readonly pendingReply?: string;
  readonly trace: readonly TraceEntry[];
  readonly createdAt: number;
}

export interface FollowUpData {
  readonly version: 1;
  readonly items: readonly FollowUp[];
}

export type FollowUpGroup = "need" | "active" | "done";

export const groupOf = ({
  status,
  pendingLook,
}: Pick<FollowUp, "status" | "pendingLook">): FollowUpGroup =>
  status === "done"
    ? "done"
    : status === "running" || status === "queued" || pendingLook
      ? "active"
      : "need";

export function statusText(item: FollowUp): string {
  if (item.pendingLook) return "Supervisor 在看";
  switch (item.status) {
    case "proposed":
      return "等你确认";
    case "queued":
      return "排队中";
    case "running":
      return "运行中";
    case "attention":
      return item.attention === "waiting"
        ? "等你处理"
        : item.attention === "stalled"
          ? "没有动静"
          : item.attention === "failed"
            ? "出错"
            : "未发出";
    case "review":
      // 工作流交出的是结果；会话停下时说的可能是结果，也可能是在问你。
      return item.result?.isReported
        ? "待你验收"
        : item.result?.text
          ? "待你查看"
          : "已停下";
    case "paused":
      return item.isInterrupted ? "已中断" : "已暂停";
    case "done":
      return item.outcome === "completed" ? "已完成" : "已放弃";
  }
}

/** 要你动手的数量；你自己暂停的不催。 */
export const needsYou = (item: FollowUp) =>
  groupOf(item) === "need" &&
  (item.status !== "paused" || item.isInterrupted === true);

export const sameProject = (a: string | null, b: string | null) =>
  a !== null && b !== null && pathKey(a) === pathKey(b);

export const sameSession = (
  a: Pick<FollowUpSession, "workspacePath" | "agentKey" | "sessionId">,
  b: Pick<FollowUpSession, "workspacePath" | "agentKey" | "sessionId">,
) =>
  a.sessionId === b.sessionId &&
  a.agentKey === b.agentKey &&
  pathKey(a.workspacePath) === pathKey(b.workspacePath);

/** 这条跟进项用的（或安排好要用的）会话；还没分出来的不占用原会话。 */
export const arrangementOf = (
  item: Pick<FollowUp, "session" | "arrangement">,
): Omit<ArrangedSession, "title"> | undefined =>
  item.session ?? (item.arrangement?.isFork ? undefined : item.arrangement);

export const sameArranged = (
  a: Omit<ArrangedSession, "title"> | undefined,
  b: Omit<ArrangedSession, "title"> | undefined,
) =>
  a !== undefined &&
  b !== undefined &&
  a.sessionId === b.sessionId &&
  a.agentId === b.agentId &&
  pathKey(a.workspacePath) === pathKey(b.workspacePath);

/** 安排没有变：同一个会话、同一种用法。 */
export const sameArrangement = (
  a: ArrangedSession | null | undefined,
  b: ArrangedSession | null | undefined,
) => a?.sessionId === b?.sessionId && a?.isFork === b?.isFork;

export type Plan = Pick<FollowUp, "arrangement" | "workflow">;

export const samePlan = (a: Plan, b: Plan) =>
  sameArrangement(a.arrangement, b.arrangement) &&
  a.workflow?.id === b.workflow?.id &&
  a.workflow?.entry === b.workflow?.entry;

/** 打算怎么做：用工作流、用旧会话，还是新建会话。 */
export const planText = ({ arrangement, workflow }: Plan) =>
  workflow
    ? `用工作流「${workflow.name}」`
    : arrangement
      ? `${arrangement.isFork ? "从" : "接着用"}「${arrangement.title}」${arrangement.isFork ? "分出新会话" : ""}`
      : "新建会话";

/** 已经有会话或运行在做了：项目和安排不能再换。 */
export const isStarted = (item: Pick<FollowUp, "session" | "run">) =>
  Boolean(item.session ?? item.run);

/** 会话停着等人说话：不用打开会话就能回它。 */
export const canReply = (item: FollowUp) =>
  item.session !== undefined && !item.run && item.status === "review";

/** 待办关联的跟进项：先取没结束的，再取最近的。 */
export function followUpOfTask(
  items: readonly FollowUp[],
  taskId: string,
): FollowUp | undefined {
  const linked = items
    .filter((item) => item.taskId === taskId)
    .sort((a, b) => b.createdAt - a.createdAt);
  return linked.find((item) => item.status !== "done") ?? linked[0];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const oneOf = <T extends string>(
  value: unknown,
  options: readonly T[],
): T | undefined => options.find((option) => option === value);

const statuses = [
  "proposed",
  "queued",
  "running",
  "attention",
  "review",
  "paused",
  "done",
] as const satisfies readonly FollowUpStatus[];

function parseSession(value: unknown): FollowUpSession | undefined {
  if (!isRecord(value)) return undefined;
  const session = {
    workspacePath: text(value.workspacePath),
    agentKey: text(value.agentKey),
    agentId: text(value.agentId),
    sessionId: text(value.sessionId),
  };
  return Object.values(session).every(Boolean) ? session : undefined;
}

function parseArrangement(value: unknown): ArrangedSession | undefined {
  if (!isRecord(value)) return undefined;
  const session = {
    workspacePath: text(value.workspacePath),
    agentId: text(value.agentId),
    sessionId: text(value.sessionId),
    title: text(value.title),
  };
  if (!Object.values(session).every(Boolean)) return undefined;
  const updatedAt = time(value.updatedAt);
  return {
    ...session,
    ...(updatedAt ? { updatedAt } : {}),
    ...(value.isFork === true ? { isFork: true } : {}),
  };
}

function parseWorkflow(value: unknown): ArrangedWorkflow | undefined {
  if (!isRecord(value)) return undefined;
  const workflow = {
    id: text(value.id),
    entry: text(value.entry),
    name: text(value.name),
  };
  return Object.values(workflow).every(Boolean) ? workflow : undefined;
}

function parseRun(value: unknown): FollowUpRun | undefined {
  if (!isRecord(value)) return undefined;
  const run = { project: text(value.project), runId: text(value.runId) };
  return Object.values(run).every(Boolean) ? run : undefined;
}

function parseReference(value: unknown): Reference[] {
  if (!isRecord(value)) return [];
  const session = parseArrangement(value.session);
  const reference = {
    id: text(value.id),
    question: text(value.question),
    answer: text(value.answer),
  };
  return session && Object.values(reference).every(Boolean)
    ? [
        {
          ...reference,
          session,
          source: value.source === "record" ? "record" : "copy",
          at: time(value.at),
        },
      ]
    : [];
}

function parseSource(value: unknown): Source[] {
  if (!isRecord(value)) return [];
  const title = text(value.title);
  return title
    ? [
        {
          title,
          said: text(value.said),
          ...(value.isOwn === true ? { isOwn: true } : {}),
        },
      ]
    : [];
}

function parseCheck(value: unknown): Check[] {
  if (!isRecord(value)) return [];
  const criterion = text(value.criterion);
  return criterion
    ? [
        {
          criterion,
          isMet: value.isMet === true,
          evidence: text(value.evidence),
        },
      ]
    : [];
}

/** 以前的依据是一段文字：「会话：说明了什么」各一行，其余算拿不准的。 */
function legacyBasis(value: unknown): Pick<FollowUp, "sources" | "unsure"> {
  const lines = text(value)
    .split("\n")
    .map((line) => line.replace(/^\s*[-*·•]\s*/, "").trim())
    .filter(Boolean);
  const sources = lines.flatMap((line) => {
    const match = /^([^：:]{1,60})[：:](.+)$/.exec(line);
    return match && !/拿不准|没找到|不确定/.test(match[1]!)
      ? [{ title: match[1]!.trim(), said: match[2]!.trim() }]
      : [];
  });
  const unsure = lines
    .filter((line) => !sources.some(({ title }) => line.startsWith(title)))
    .map((line) =>
      line.replace(/^(?:还?拿不准的?|没找到的?|不确定的?)[：:]\s*/, ""),
    )
    .join("\n");
  return {
    ...(sources.length ? { sources } : {}),
    ...(unsure ? { unsure } : {}),
  };
}

function parseDecision(value: unknown): Decision[] {
  if (!isRecord(value)) return [];
  const kind = oneOf(value.kind, ["complete", "answer"] as const);
  const outcome = oneOf(value.outcome, ["withdrawn", "corrected"] as const);
  const id = text(value.id);
  return kind && id
    ? [
        {
          id,
          at: time(value.at),
          kind,
          text: text(value.text),
          basis: text(value.basis),
          category: text(value.category),
          ...(outcome ? { outcome } : {}),
        },
      ]
    : [];
}

function parseItem(value: unknown, index: number): FollowUp {
  const broken = (reason: string): never => {
    throw new Error(`第 ${index + 1} 条记录${reason}`);
  };
  if (!isRecord(value)) return broken("格式不对");
  const id = text(value.id) || broken("缺少 id");
  const title = text(value.title) || broken("缺少名称");
  // 以前的记录里，会话提了问停下时记为“等你回答”：现在和别的停下一样，问题就是它最后说的。
  const wasAsking = value.isAsking === true && value.status === "attention";
  const status = wasAsking
    ? "review"
    : (oneOf(value.status, statuses) ?? broken("缺少状态"));
  if (!Array.isArray(value.trace)) return broken("缺少过程记录");
  const { approved } = value;
  const result = wasAsking
    ? { text: value.note, isReported: false }
    : value.result;
  const session = parseSession(value.session);
  const arrangement = parseArrangement(value.arrangement);
  const workflow = parseWorkflow(value.workflow);
  const run = parseRun(value.run);
  const look = parseSession(value.look);
  const lookId = isRecord(value.look) ? text(value.look.id) : "";
  // 以前因为会话提问要看的，现在算停下。
  const pendingLook = oneOf(
    value.pendingLook === "asking" ? "stopped" : value.pendingLook,
    ["stopped", "failed", "stalled"] as const,
  );
  const references = Array.isArray(value.references)
    ? value.references.flatMap(parseReference)
    : [];
  const decisions = Array.isArray(value.decisions)
    ? value.decisions.flatMap(parseDecision)
    : [];
  const sources = Array.isArray(value.sources)
    ? value.sources.flatMap(parseSource)
    : [];
  const checks = Array.isArray(value.checks)
    ? value.checks.flatMap(parseCheck)
    : [];
  return {
    id,
    title,
    status,
    goal: text(value.goal),
    criteria: text(value.criteria),
    project: text(value.project) || null,
    reason: text(value.reason),
    ...(sources.length || text(value.unsure)
      ? {
          ...(sources.length ? { sources } : {}),
          ...(text(value.unsure) ? { unsure: text(value.unsure) } : {}),
        }
      : legacyBasis(value.basis)),
    ...(checks.length ? { checks } : {}),
    origin: text(value.origin),
    taskId: text(value.taskId) || null,
    note: text(value.note),
    createdAt: time(value.createdAt),
    ...(status === "attention"
      ? {
          attention:
            oneOf(value.attention, [
              "waiting",
              "failed",
              "unsent",
              "stalled",
            ] as const) ?? "failed",
        }
      : {}),
    ...(status === "attention" && value.isStuck === true
      ? { isStuck: true }
      : {}),
    ...(status === "paused" && value.isInterrupted === true
      ? { isInterrupted: true }
      : {}),
    ...(status === "done"
      ? {
          outcome:
            oneOf(value.outcome, ["completed", "dropped"] as const) ??
            "dropped",
        }
      : {}),
    ...(isRecord(result)
      ? {
          result: {
            text: text(result.text),
            isReported: result.isReported === true,
            ...(text(result.evidence)
              ? { evidence: text(result.evidence) }
              : {}),
          },
        }
      : {}),
    ...(isRecord(approved)
      ? {
          approved: {
            at: time(approved.at),
            goal: text(approved.goal),
            criteria: text(approved.criteria),
          },
        }
      : {}),
    ...(arrangement ? { arrangement } : {}),
    ...(workflow ? { workflow } : {}),
    ...(references.length ? { references } : {}),
    ...(session ? { session } : {}),
    ...(run ? { run } : {}),
    ...(value.isSent === true ? { isSent: true } : {}),
    ...(pendingLook ? { pendingLook } : {}),
    ...(text(value.advice) ? { advice: text(value.advice) } : {}),
    ...(text(value.suggestedReply)
      ? { suggestedReply: text(value.suggestedReply) }
      : {}),
    ...(text(value.adviceCategory)
      ? { adviceCategory: text(value.adviceCategory) }
      : {}),
    ...(text(value.adviceRecord)
      ? { adviceRecord: text(value.adviceRecord) }
      : {}),
    ...(time(value.rounds) ? { rounds: time(value.rounds) } : {}),
    ...(value.isTakenOver === true ? { isTakenOver: true } : {}),
    ...(look && lookId ? { look: { ...look, id: lookId } } : {}),
    ...(decisions.length ? { decisions } : {}),
    ...(text(value.pendingReply)
      ? { pendingReply: text(value.pendingReply) }
      : {}),
    ...(status === "running" ? { startedAt: time(value.startedAt) } : {}),
    ...(status === "queued" ? { queuedAt: time(value.queuedAt) } : {}),
    trace: value.trace.filter(isRecord).map((entry) => ({
      at: time(entry.at),
      kind:
        oneOf(entry.kind, [
          "supervisor",
          "user",
          "session",
          "system",
        ] as const) ?? "system",
      text: text(entry.text),
      ...(entry.isIntervention === true ? { isIntervention: true } : {}),
    })),
  };
}

/** 读出保存的跟进项；记录损坏时抛错（不覆盖原记录）。 */
export function parseFollowUps(raw: string | null): readonly FollowUp[] {
  if (!raw) return [];
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || !Array.isArray(data.items))
    throw new Error("找不到跟进项列表");
  const items = data.items.map(parseItem);
  if (new Set(items.map(({ id }) => id)).size !== items.length)
    throw new Error("有重复的 id");
  return items;
}

/** 上次退出时还在运行的（已经停下的不算）：会话已经中断，等人决定继续还是放弃，不自动重新派发。 */
function interrupt(item: FollowUp, at: number, cause: string): FollowUp {
  if (
    item.status !== "running" &&
    !(
      item.status === "attention" &&
      (item.attention === "stalled" || item.attention === "waiting")
    )
  )
    return item;
  return {
    ...item,
    status: "paused",
    attention: undefined,
    pendingLook: undefined,
    advice: undefined,
    suggestedReply: undefined,
    adviceCategory: undefined,
    adviceRecord: undefined,
    isInterrupted: true,
    // 内容还没发出时，记着的只是启动过程。
    note: item.isSent ? item.note : "",
    trace: [
      ...item.trace,
      {
        at,
        kind: "system",
        text: `${cause}，${item.run ? "工作流" : "会话"}中断`,
      },
    ],
  };
}

export type FollowUpFilter =
  | { readonly kind: "all" }
  | { readonly kind: "project"; readonly path: string };

export interface FollowUpState {
  readonly items: readonly FollowUp[];
  readonly filter: FollowUpFilter;
  /** 左边显示什么：简报、全部跟进项、定时任务或账本。 */
  readonly page: "brief" | "followUps" | "schedules" | "ledger";
  /** 打开的详情：跟进项 ID；"new" 是新建。 */
  readonly detail: string | null;
  /** 新建时预先选好的项目和会话（从会话菜单交过来的）。 */
  readonly handed: {
    readonly project: string;
    readonly session: ArrangedSession | null;
  } | null;
  readonly error: string;
  /** 记录读不出来的原因；有值时只能查看。 */
  readonly loadError: string;
  /** 刚建立的跟进项，短暂描边。 */
  readonly highlighted: string | null;
  /** 正在写回复的那一条；卡片换了分组或打开详情时接着写。 */
  readonly replying: string | null;
  /** 右侧面板（简报、跟进项、定时任务、账本）开着没有，和它的宽度。 */
  readonly isPanelOpen: boolean;
  readonly panelWidth?: number;
  /** 上次开始看简报的时间，保存下来。 */
  readonly seenAt?: number;
  /** 这次看简报从什么时候算起：只列这之后替人定的和做完的。 */
  readonly since: number;
}

/** 读出右侧面板的展开和宽度；没有或读不懂时用默认。 */
export function parseSupervisorView(
  raw: string | null,
): Partial<Pick<FollowUpState, "isPanelOpen" | "panelWidth" | "seenAt">> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!isRecord(value)) return {};
    return {
      ...(typeof value.isPanelOpen === "boolean"
        ? { isPanelOpen: value.isPanelOpen }
        : {}),
      ...(time(value.panelWidth) > 0
        ? { panelWidth: time(value.panelWidth) }
        : {}),
      ...(time(value.seenAt) > 0 ? { seenAt: time(value.seenAt) } : {}),
    };
  } catch {
    return {};
  }
}

export interface FollowUpStoreDeps {
  readonly read: () => string | null;
  readonly write: (data: FollowUpData) => Promise<void>;
  readonly now?: () => number;
  /**
   * 同一次运行里重新装上（在设置里关掉又打开）：还在跑的不算中断，接着跟；
   * 不传时按应用刚启动处理。
   */
  readonly reloaded?: { readonly isLive: (item: FollowUp) => boolean };
}

type Change = (items: readonly FollowUp[]) => readonly FollowUp[];

export function createFollowUpStore(deps: FollowUpStoreDeps) {
  const now = deps.now ?? Date.now;
  let items: readonly FollowUp[] = [];
  let loadError = "";
  let hasInterrupted = false;
  try {
    const saved = parseFollowUps(deps.read());
    const { reloaded } = deps;
    items = saved.map((item) =>
      reloaded?.isLive(item)
        ? item
        : interrupt(item, now(), reloaded ? "Supervisor 关闭期间" : "应用退出"),
    );
    hasInterrupted = items.some((item, index) => item !== saved[index]);
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
  }
  const store = createStore<FollowUpState>(() => ({
    items,
    filter: { kind: "all" },
    page: "brief",
    detail: null,
    handed: null,
    error: "",
    loadError,
    highlighted: null,
    replying: null,
    isPanelOpen: true,
    since: 0,
  }));
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    queue = result.catch(() => undefined);
    return result;
  }

  /** 人或 Supervisor 的改动：存好才生效，存不下时抛出原因。 */
  function change(apply: Change): Promise<void> {
    if (loadError)
      return Promise.reject(new Error("跟进项记录无法读取，当前只能查看"));
    return enqueue(async () => {
      if (disposed) throw new Error("Supervisor 已关闭");
      const before = store.getState().items;
      const after = apply(before);
      if (after === before) return;
      try {
        await deps.write({ version: 1, items: after });
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        store.setState({ error: `没有保存，已撤回这次改动：${reason}` });
        throw new Error(reason, { cause });
      }
      store.setState({ items: after, error: "" });
    });
  }

  /** 已经发生的变化：写盘失败也保留，返回是否存下了。 */
  function record(apply: Change): Promise<boolean> {
    return enqueue(async () => {
      if (disposed || loadError) return false;
      const before = store.getState().items;
      const after = apply(before);
      if (after === before) return true;
      let error = "";
      await deps.write({ version: 1, items: after }).catch((cause: unknown) => {
        error = cause instanceof Error ? cause.message : String(cause);
      });
      store.setState({
        items: after,
        ...(error ? { error: `跟进项没有保存：${error}` } : {}),
      });
      return !error;
    });
  }

  if (hasInterrupted) void record((current) => [...current]);

  return {
    store,
    now,
    get: (id: string) => store.getState().items.find((item) => item.id === id),
    change,
    record,
    dispose: () => {
      disposed = true;
    },
  };
}

export type FollowUpStore = ReturnType<typeof createFollowUpStore>;
