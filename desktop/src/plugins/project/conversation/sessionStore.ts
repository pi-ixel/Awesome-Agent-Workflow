import { sessionDomains } from "../../agentRuntime/service.ts";
import type { MessageDisplay } from "../../../shared/messageDisplay.ts";
import type {
  AssistantMessageItem,
  ThoughtItem,
  ToolCallItem,
  SystemNoticeLevel,
  SystemNoticeItem,
  SessionItem,
  ConversationViewState,
} from "./types.ts";
import type { SessionConfigOption, SessionPort } from "../../agentRuntime/types.ts";
import { createTaskHistory, isTaskEvent, readTasks, readTaskSummary, summarizeTaskChange, type TaskSnapshot } from "./sessionTasks.ts";
import { isUnchangedTool } from "./toolUpdates.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { SessionSummary } from "../sessions/indexTypes.ts";
export type { SessionSummary } from "../sessions/indexTypes.ts";
import { createSessionActions } from "./actions.ts";
import { MessageParts } from "./messageParts.ts";
import type { PreparedSkillPrompt } from "../composer/promptSkills.ts";
import { editorFields, readEditorContext, type EditorContext } from "./editorContext.ts";
import { readEditorRecords, retainEditorRecords, type EditorRecord } from "./editorHistory.ts";
import { protectEditorReplay } from "./editorReplay.ts";
import type { createMessageImageHistory } from "./messageImageHistory.ts";
import { readPersistedPromptQueue, readPromptQueue, writePromptQueue } from "./queuePersistence.ts";
import { nativeSnapshots, sessionLogKey } from "./snapshotStorage.ts";
import { initialStreamBatchEnd, STREAM_COMMIT_MS, streamBatchEnd } from "./streamPlayback.ts";
import { startStreamTiming } from "./streamTiming.ts";
import { collectPerformance, addPerformance, currentTurnItems, parsePerformanceTotals, type PerformanceTotals, beginPerformance, parsePerformance, performanceTool, performanceWait, type TurnPerformance } from "./sessionPerformance.ts";
import { parseTurnUsage, type TurnUsage } from "./turnUsage.ts";
import { applyMessageUsage, mergeMessageUsage, readMessageUsage } from "./messageUsage.ts";
import type { UsageScope, UsageStart } from "../usage/service.ts";
import { rememberUsageModels } from "../usage/service.ts";
import { queuedText } from "./queuedPrompt.ts";
import {
  readPromptSkillReferences,
  type PromptSkillReference,
} from "../composer/skillReferences.ts";
import type { QueuedPrompt, SessionHandoff } from "./types.ts";
import type { ContentBlock, MessageUsage } from "../../../contracts/agent/session.ts";
import { nonTextContent } from "../../../contracts/agent/content.ts";
import { parseToolLocations } from "../../../contracts/agent/toolLocations.ts";
import { parseEditPayload } from "./editPayload.ts";
import { parseSubagentPresentation } from "./subagentPresentation.ts";
import { configModels, configModes, configThoughtLevel } from "../../agentRuntime/service.ts";
import type { AnnotationDraftService } from "../composer/annotationTypes.ts";
import { emptySession } from "./viewState.ts";
/**
 * 会话视图 store：把 src/runtime/acpBase/protocol 的类型化事件流（SessionEvent）折叠为
 * 可渲染的会话条目（用户 / 助手 / 思考 / 工具调用 / 系统提示）。
 *
 * 迁移前的数据流参见 docs/history/architecture.md。
 * - 上行：SessionPort.onEvent → handleEvent（本 store 的唯一事件入口）；
 * - 下行：sendPrompt 经绑定的 SessionBinding 发起 session/prompt，
 *   requestCancel 发 session/cancel 通知；
 * - 轮次生命周期：beginTurn / endTurn 是公开的轮次归约入口——sendPrompt
 *   走它们落笔用户消息与收尾，其他调用方（测试、未来的会话回放）同路。
 *
 * 会话通知的折叠规则
 * - agent_message_chunk / agent_thought_chunk 增量拼接为一条流式条目，
 *   出现异类事件（工具调用 / 新轮次）即封口；
 * - tool_call / tool_call_update 按 toolCallId 合并为一张卡片，
 *   update 缺省的字段沿用 tool_call 落笔时的值（title 记忆）；
 * - 适配器归一化后的错误和警告落为系统提示条目；
 * - 实时 user_message_chunk 忽略，用户消息由 sendPrompt 落笔避免双写；
 *   session/load 历史回放期间只接收目标会话的用户消息。
 */
import { create, type StoreApi } from "zustand";
import { createLogger, type Logger } from "../../../shared/logging/logger.ts";
import type {
  ModelInfo,
  SessionMode,
  PlanEntry,
  PromptReceipt,
  PromptResult,
  StopReason,
  ToolCallStatus,
  ToolKind,
} from "../../../contracts/agent/session.ts";
import {
  agentSessionTitle,
  displayTitleOf,
  manualTitleOf,
  setManualTitle,
} from "../sessions/sessionTitles.ts";
import { pathKey } from "../../../shared/panelPaths.ts";

/** 把某会话的原生名落到列表条目：记录 nativeTitle，展示标题套手动覆盖层。 */
function applyNativeTitleToList(
  list: readonly SessionSummary[],
  sessionId: string,
  nativeTitle: string | null,
  agentKey?: string,
  updatedAt?: string,
  project?: string,
): readonly SessionSummary[] {
  return list.map((entry) =>
    entry.id === sessionId
      ? {
          ...entry,
          ...(nativeTitle !== null
            ? {
                nativeTitle,
                title: displayTitleOf(sessionId, nativeTitle, agentKey, project),
              }
            : {}),
          ...(updatedAt !== undefined ? { updatedAt } : {}),
        }
      : entry,
  );
}

/** 一轮 prompt 的结局（响应或失败）。 */
export interface TurnOutcome {
  readonly quietFailure?: true;
  readonly outputTokens?: number;
  readonly usage?: TurnUsage;
  readonly stopReason: StopReason | null;
  readonly errorMessage?: string;
}

/** 会话元信息补丁（绑定方在 session/new 后回填，事件流随后增量更新）。 */
export interface SessionMetaPatch {
  readonly modelLabel?: string | null;
  readonly approvalMode?: {
    readonly id: string;
    readonly name?: string | null;
  } | null;
}

/** 下行通道：prompt / cancel 的协议调用面（由 attachSession 或调用方注入）。 */
export interface SessionBinding {
  readonly steerAgentId?: string;
  readonly supportsSteer?: boolean;
  readonly imageOnlyPromptFallback?: boolean;
  readonly promptUsageBasis?: "prompt-total";
  readonly usageScope?: UsageScope;
  prompt(
    text: string, beforeDispatch?: () => void, afterDispatch?: (receipt?: PromptReceipt) => void,
    verifyDispatch?: () => Promise<void>,
  ): Promise<PromptResult>;
  promptBlocks?(
    blocks: readonly ContentBlock[], beforeDispatch?: () => void, afterDispatch?: (receipt?: PromptReceipt) => void,
    verifyDispatch?: () => Promise<void>,
  ): Promise<PromptResult>;
  readonly supportsImages?: boolean;
  cancel(): void;
  beforeUserPromptDispatch?(): void;
  /** 可选能力：列出可用模型（会话建立时的 SessionModelState）。 */
  listModels?(): Promise<readonly ModelInfo[]>;
  /** 可选能力：切换会话模型（session/set_model；成功后 runtime 更新回推）。 */
  setModel?(
    modelId: string,
    options?: { fromRefresh?: boolean },
  ): Promise<void>;
  setMode?(modeId: string): Promise<void>;
  /** 可选能力：改会话配置项（session/set_config_option），如推理强度。 */
  setOption?(configId: string, value: string): Promise<void>;
  /**
   * 可选能力：草稿态转正。runtime 允许「已连接、未创建会话」的草稿态
   * （新建会话不立即 session/new），首条消息发送前调用一次真正创建
   * 会话；会话已存在时实现必须立即返回。
   */
  ensureSession?(): Promise<void> | void;
}

// ---------------------------------------------------------------------------
// 审批模式与停止原因的展示文案
// ---------------------------------------------------------------------------

/** 非 end_turn 的停止原因补一条系统提示，让轮次结局可见。 */
export const stopReasonNotices: Readonly<
  Record<Exclude<StopReason, "end_turn">, string>
> = {
  cancelled: "本轮已取消",
  max_tokens: "本轮因 token 上限提前结束",
  max_turn_requests: "本轮因轮次上限提前结束",
  refusal: "agent 拒绝了本轮请求",
};

// ---------------------------------------------------------------------------
// 工具输入 / 结果的一行摘要
// ---------------------------------------------------------------------------

/** 输入摘要优先取值的键（skill_name > command > path > …）。 */
const toolInputPriority: readonly string[] = [
  "skill_name",
  "command",
  "path",
  "pattern",
  "query",
  "url",
];

/** 折叠所有空白为单个空格（对齐 Python 的 `" ".join(text.split())`）。 */
function collapseWhitespace(text: string): string {
  return text
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ");
}

/**
 * 性能种子的合成 assistant 正文：标题 / 段落 / 列表 / 代码块齐备，
 * 单条约 1.5KB——体量对齐真实 agent 回复，覆盖最贵的渲染路径
 * （rehype-highlight 代码块）与不可断 token 折行。
 */
function perfSeedBody(n: number): string {
  return [
    `## 模块 ${n} 审阅结论`,
    "",
    `第 ${n} 轮合成消息：用于消息流的性能与内存基准。包含常规段落、列表与`,
    "代码块，路径如 `D:/dev/demo/src/mod.ts` 这类超长不可断 token 也在覆盖范围。",
    "",
    "验证要点：",
    "- 流式分片到达时，历史消息应零重渲（memo + 条目引用稳定）",
    "- 代码块走 rehype-highlight，是单条消息里最贵的渲染路径",
    "- 快照序列化按引用脏判跳过，条目未变更不重复落盘",
    "",
    "```ts",
    `export function mod${n}(input: readonly number[]): number {`,
    "  let total = 0;",
    "  for (const value of input) {",
    "    total += value * 2;",
    "  }",
    "  return total;",
    "}",
    "```",
    "",
    `结论：模块 ${n} 无阻塞问题，可以合并。`,
  ].join("\n");
}

/** 摘要字段值：对象序列化为 JSON，其余按类型名兜底（不用 String 兜底）。 */
function valueToSummaryText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  try {
    const text = JSON.stringify(value);
    if (typeof text === "string") {
      return text;
    }
  } catch {
    // 循环引用等：落入类型名兜底
  }
  return typeof value;
}

/**
 * 工具输入的一行摘要：最多两个字段、优先取标识性键（skill_name、
 * command、path…）、跳过与标题重复的值（chrys 用 command/path 当工具
 * 标题）、单值截断 120 字符。
 */
export function toolInputSummary(rawInput: unknown, title: string): string {
  if (typeof rawInput === "string") {
    const text = collapseWhitespace(rawInput);
    if (text.length === 0 || text === title) {
      return "";
    }
    return text.slice(0, 120);
  }
  if (
    typeof rawInput !== "object" ||
    rawInput === null ||
    Array.isArray(rawInput)
  ) {
    // chrys 的 rawInput 是对象（engine 的 args）或字符串；其余形状不猜
    return "";
  }
  const record = rawInput as Readonly<Record<string, unknown>>;
  const prioritized = toolInputPriority.filter((key) => key in record);
  const rest = Object.keys(record).filter(
    (key) => !toolInputPriority.includes(key),
  );
  const parts: string[] = [];
  for (const key of [...prioritized, ...rest]) {
    const text = collapseWhitespace(valueToSummaryText(record[key]));
    if (text.length === 0 || text === title) {
      continue;
    }
    parts.push(`${key}=${text.slice(0, 120)}`);
    if (parts.length >= 2) {
      break;
    }
  }
  return parts.join(" · ");
}

/**
 * 工具结果的一行摘要（截断 200 字符）。协议层事件携带 rawOutput
 * （chrys 的 bridge.py 在发 content 的同时也发 raw_output）。
 */
export function toolResultSummary(rawOutput: unknown): string {
  if (typeof rawOutput === "string") {
    // 只扫描足够形成摘要的前缀，保留原始输出供详情和复制使用。
    if (rawOutput.length <= 200) return collapseWhitespace(rawOutput);
    let summary = "";
    for (const match of rawOutput.matchAll(/\S{1,200}/g)) {
      if (summary) summary += " ";
      summary += match[0].slice(0, 200 - summary.length);
      if (summary.length >= 200) break;
    }
    return summary;
  }
  if (typeof rawOutput === "object" && rawOutput !== null) {
    return collapseWhitespace(valueToSummaryText(rawOutput)).slice(0, 200);
  }
  return "";
}

/** 无进度只提醒等待，不终止请求，也不释放轮次锁。 */
export const TURN_IDLE_NOTICE_MS = 90_000;

/** 发送消息的附加选项。 */
export interface SendOptions {
  readonly editorContext?: EditorContext;
  /** 插件替用户发的消息：会话里怎么显示（见 shared/messageDisplay.ts）。 */
  readonly display?: MessageDisplay;
  readonly skillReferences?: readonly PromptSkillReference[];
  /** 仅用于 steerPrompt：立即发送，作为独立的一轮发出，不标「补充」。 */
  readonly sendNow?: true;
}

export interface SessionStoreState extends ConversationViewState {
  readonly firstPromptPending?: boolean;
  readonly cacheSaveError?: string | null;
  readonly queueStorageScope?: string | null;
  readonly suspendForRecovery: () => void;
  readonly finishRecovery: () => void;
  readonly setAwaitingUser: (waiting: boolean) => void;
  readonly setSessionModes: (
    modes: readonly SessionMode[],
    currentModeId?: string,
  ) => void;
  readonly switchMode: (modeId: string) => void;
  /** 绑定 / 解绑下行通道（prompt 与 cancel）。 */
  readonly bindSession: (binding: SessionBinding | null) => void;
  /** 事件流入口：消费协议层类型化事件。 */
  readonly handleEvent: (event: SessionEvent) => void;
  /** 重连时只重建进度，不重复写入原始工具卡。 */
  readonly replayTasks: (sessionId: string, events: readonly SessionEvent[]) => void;
  /** 指定 session/load 回放目标；回放结束或失败时传 null。 */
  readonly setHistoryReplaySession: (sessionId: string | null) => void;
  /**
   * 封口流式条目（不动轮次状态）：agent 抛出结构化提问 / 审批请求时，
   * 生成已停、在等用户——消息的「生成中…」必须落定，否则等回答期间
   * 指示器永远挂着（轮次 Promise 要等回答后才 resolve，没人封口）。
   */
  readonly sealStreamingItems: () => void;
  /** 立即提交缓冲中的流式文本（合并窗口不等待；测试 / 诊断用）。 */
  readonly flushStreamingChunks: () => void;
  readonly setPlaybackActive: (active: boolean) => void;
  /** 性能基准：向当前消息流灌入 N 轮合成条目（用户 + Markdown + 工具卡）。 */
  readonly seedPerfMessages: (turns: number) => void;
  /** 轮次开始：落笔用户消息并置运行态（sendPrompt 的归约入口）。 */
  readonly beginTurn: (text: string) => void;
  /** 轮次收尾：封口流式条目并记录结局（prompt 响应 / 取消 / 失败共用）。 */
  readonly endTurn: (outcome: TurnOutcome) => void;
  /** 回填会话元信息（模型 / 审批模式）。 */
  readonly setSessionMeta: (meta: SessionMetaPatch) => void;
  /**
   * 回填会话列表（session/list 结果，由组装层调用）。workspacePath
   * 缺省时只更新当前列表（断开场景），不动各项目的列表缓存。
   */
  readonly setSessions: (
    sessions: readonly SessionSummary[],
    workspacePath?: string,
  ) => void;
  /**
   * 补充各项目的会话列表缓存（只填空缺的项目，不覆盖已有条目）。
   *
   * 用途：左栏树要在**未连接**的项目下也能显示历史会话，而 `session/list`
   * 必须先连上 agent 才可用。组装层于是从 agent 自己的会话索引读一次
   * （见 src/agents/chrysSessions.ts），把结果补进缓存。
   *
   * 「只填空缺」是刻意的：`session/list` 拿到的列表是该项目的权威快照
   * （含刚建的新会话），而索引缓存有节流写入，可能落后几十秒——已连接过
   * 的项目一律以 session/list 为准，缓存不得回退它。
   */
  readonly mergeSessionHistory: (
    mapping: Readonly<Record<string, readonly SessionSummary[]>>,
  ) => void;
  /** 标记 ACP 连接建立中 / 已完成（装配层打点，UI 呈加载态）。 */
  readonly setConnecting: (connecting: boolean) => void;
  /** 写一条系统公告（装配层用：恢复失败等跨层通知）。 */
  readonly pushNotice: (level: "info" | "warn" | "error", text: string) => void;
  /** 重发最后一条用户消息（错误卡「重试」按钮）。 */
  readonly retryLastPrompt: () => void;
  /** agent 崩溃状态写入 / 清除（连接建立即清）。 */
  readonly setAgentCrashed: (reason: string | null) => void;
  /** 关闭当前会话聚焦：清空 activeSessionId（不销毁条目流）。 */
  readonly dismissSession: () => void;
  /** 会话建立后灌入模型清单与当前选中（attachSession 调用）。 */
  readonly setSessionModels: (
    models: readonly ModelInfo[],
    currentModelId: string | null,
  ) => void;
  /** 切换会话模型（session/set_model；乐观更新，失败回滚并提示）。 */
  readonly switchModel: (modelId: string) => void;
  /** 会话建立后灌入 Agent 提供的配置项（目前只取推理强度）。 */
  readonly setSessionConfig: (configOptions: readonly SessionConfigOption[]) => void;
  /** 切换推理强度（立即生效；失败回滚并提示）。 */
  readonly switchThoughtLevel: (value: string) => void;
  /** 发送一轮用户消息（无绑定时如实提示，不伪造轮次）。 */
  readonly steerPrompt: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean;
  readonly stopSteering: () => void;
  readonly sendPrompt: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean;
  /** 交接开始 / 结束（ADR 039）；结束时 Agent 空闲就把交接期间排的队放出去。 */
  readonly setHandoff: (handoff: SessionHandoff | null) => void;
  /** 运行中把消息加入队列（空闲时的防御路径直接发送）。 */
  readonly enqueuePrompt: (
    text: string,
    attachments?: readonly ContentBlock[],
    options?: SendOptions,
  ) => boolean;
  /** 放行挂起的队列：立即发下一条并恢复正常自动出队。 */
  readonly retryQueueSave: () => void;
  readonly resumeQueue: () => void;
  readonly setDirectSteering: (enabled: boolean) => void;
  /** 清空队列并解除挂起。 */
  readonly clearQueue: () => void;
  /** 删除指定下标的排队消息（队列空了顺便解除挂起）。 */
  readonly removeQueuedPrompt: (index: number) => void;
  readonly removeQueuedPromptById: (id: string) => boolean;
  readonly moveQueuedPrompt: (
    id: string,
    targetId: string,
    position: "before" | "after",
  ) => boolean;
  /** 立即发送：原位认领一条普通排队消息，当前轮取消后优先发出。 */
  readonly promoteQueuedPrompt: (id: string) => boolean;
  /** 请求取消当前轮（session/cancel）。 */
  readonly requestCancel: () => void;
  /**
   * 专用恢复入口：直接 set 条目流（封口流式标记），不触发任何协议副作用。
   * 用于灌回本地快照 / 切换会话失败时回滚视图。
   */
  readonly restoreItems: (
    items: readonly SessionItem[],
    preserveQueue?: boolean,
    replay?: { sessionId: string; preview: NonNullable<SessionStoreState["historyPreview"]> },
    tasks?: TaskSnapshot,
    history?: { scope: string; records: readonly EditorRecord[] },
  ) => void;
  /**
   * 灌回某工作区的本地消息快照（无快照为 no-op，不清空现有条目）。
   * 由组装层在打开工作区后调用。
   */
  readonly restoreSessionLog: (workspacePath: string) => void | Promise<void>;
  /**
   * 设定消息快照的持久化目标工作区（null 停止持久化）。切换目标前先把
   * 旧目标的当前条目落盘；随后 endTurn 即时、handleEvent 节流地写入。
   */
  readonly setSessionLogTarget: (workspacePath: string | null, draftPath?: string) => void | Promise<void>;
  /** 立即把当前条目流落盘到目标工作区的快照（无目标时 no-op）。 */
  readonly flushSessionLog: () => void | Promise<void>;
}

// ---------------------------------------------------------------------------
// 会话消息历史的本地持久化（每个工作区一份条目快照）
//
// 目的：关闭工作区再打开时，UI 消息历史可恢复（协议层 loadSession 的
// 回放之外的第二重保险）。持久化是轻量的 localStorage 快照：
// - key：`aaw-desktop/session-log/<encodeURIComponent(workspacePath)>`；
// - 写入时机：endTurn 即时落盘；handleEvent 增量按 2s 节流落盘；
// - 条目上限 200 条（保留最新），防止长期使用后无限膨胀；
// - 恢复走专用 restore action（直接 set items，不触发任何协议副作用）。
// ---------------------------------------------------------------------------

/** 快照存储 key 前缀。 */
/** 快照条目上限（保留最新 N 条）。 */
export const SESSION_LOG_ITEM_LIMIT = 200;
/** 增量事件的节流落盘间隔（ms）。 */
const SESSION_LOG_THROTTLE_MS = 2000;

/** 快照持久化形状（带版本号，形状变更时升版本）。 */
type SnapshotReader = (
  totals: PerformanceTotals | undefined,
  tasks?: TaskSnapshot,
  editorRecords?: readonly EditorRecord[],
) => void;
interface SessionLogPayload {
  readonly editorRecords?: readonly EditorRecord[];
  readonly taskSnapshot?: TaskSnapshot;
  readonly performanceTotals?: PerformanceTotals;
  readonly version: 1;
  readonly savedAt: string;
  readonly items: readonly SessionItem[];
}


/** 条目快照：封口流式标记并截断到上限（保留最新）。
 *  system 条目（错误 / 警告 / 取消提示）是当次动作的即时反馈，
 *  不进历史——否则每次恢复会话都会回放过期的报错，误导用户。 */
function snapshotItems(items: readonly SessionItem[]): SessionItem[] {
  const saved: SessionItem[] = [];
  for (let i = items.length - 1; i >= 0 && saved.length < SESSION_LOG_ITEM_LIMIT; i--) {
    const item = items[i]!;
    if (item.kind === "system") continue;
    saved.push(
      (item.kind === "assistant" || item.kind === "thought") && item.isStreaming
        ? { ...item, isStreaming: false }
        : item,
    );
  }
  return saved.reverse();
}

/** 把条目快照写入 localStorage（失败仅记日志，不影响会话主流程）。 */
/** 快照持久化的条数上限：超过只保最近的条目（防 localStorage 撑爆）。 */
export const PERSIST_MAX_ITEMS = 2000;

function writeSessionLog(
  workspacePath: string,
  items: readonly SessionItem[],
  logger: Logger,
  performanceTotals?: PerformanceTotals,
  taskSnapshot?: TaskSnapshot,
  previousRecords: readonly EditorRecord[] = [],
): string | null | Promise<string | null> {
  function failed(error: unknown): string {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn("会话消息快照写入失败", { workspacePath, reason });
    return reason;
  }
  try {
    // 条数上限：超限只持久化最近的条目（消息流窗口化本来就只渲染尾部，
    // 更早的以 chrys 侧会话历史为权威来源）
    const persisted =
      items.length > PERSIST_MAX_ITEMS
        ? items.slice(items.length - PERSIST_MAX_ITEMS)
        : items;
    if (persisted !== items) {
      logger.warn("会话快照超上限，仅持久化最近条目", {
        workspacePath,
        total: items.length,
        persisted: persisted.length,
      });
    }
    const preview = snapshotItems(persisted);
    const editorRecords = retainEditorRecords(previousRecords, items, preview);
    const payload: SessionLogPayload = {
      version: 1,
      ...(editorRecords.length ? { editorRecords } : {}),
      performanceTotals,
      taskSnapshot,
      savedAt: new Date().toISOString(),
      items: preview.map((item) =>
        item.kind === "user" && item.attachments?.length
          ? { ...item, attachments: undefined }
          : item,
      ),
    };
    const value = JSON.stringify(payload);
    if (nativeSnapshots.available()) {
      return nativeSnapshots.write(workspacePath, value).then(() => null, failed);
    }
    window.localStorage.setItem(sessionLogKey(workspacePath), value);
    return null;
  } catch (error) {
    return failed(error);
  }
}

/** 插件消息的显示方式（ADR 037）：随快照保存，恢复时原样带回。 */
function parseDisplay(raw: unknown): MessageDisplay | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { source, visible, foldLabel, isNotice } = raw as Record<string, unknown>;
  return typeof source === "string" && typeof visible === "string" && typeof foldLabel === "string"
    ? { source, visible, foldLabel, ...(isNotice === true ? { isNotice } : {}) }
    : undefined;
}

/** 快照恢复用的工具类型白名单（与 runtime/acpBase/protocol/types 的联合类型一致）。 */
const restoreToolKinds: readonly ToolKind[] = [
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
];
const restoreToolStatuses: readonly ToolCallStatus[] = [
  "pending",
  "in_progress",
  "completed",
  "failed",
];

function isMetadataRecord(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** ACP updates may contain only part of a provider's metadata namespace. */
function mergeToolMetadata(
  previous: ToolCallItem["_meta"],
  update: NonNullable<ToolCallItem["_meta"]>,
): NonNullable<ToolCallItem["_meta"]> {
  const merged = { ...previous };
  for (const [key, value] of Object.entries(update)) {
    const before = merged[key];
    merged[key] =
      isMetadataRecord(before) && isMetadataRecord(value)
        ? { ...before, ...value }
        : value;
  }
  return merged;
}

function pickWhitelisted<T extends string>(
  raw: unknown,
  allowed: readonly T[],
): T | null {
  return typeof raw === "string" && (allowed as readonly string[]).includes(raw)
    ? (raw as T)
    : null;
}

/** 逐条校验快照条目：形状不合法的丢弃，流式标记一律封口。 */
function sanitizeRestoredItem(raw: unknown): SessionItem | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const record = raw as Readonly<Record<string, unknown>>;
  const id = record["id"];
  if (typeof id !== "string" || id.length === 0) {
    return null;
  }
  const text = typeof record["text"] === "string" ? record["text"] : "";
  switch (record["kind"]) {
    case "user": {
      const skillReferences = readPromptSkillReferences(
        record.skillReferences,
        text,
      );
      return {
        kind: "user",
        id,
        text,
        ...(skillReferences ? { skillReferences } : {}),
        ...editorFields(readEditorContext(record.editorContext)),
        ...(record.editorReplayBlocked === true ? { editorReplayBlocked: true as const } : {}),
        ...(record.stopped === true ? { stopped: true as const } : {}),
        ...(record.steer === true ? { steer: true as const } : {}),
        ...(parseDisplay(record.display) ? { display: parseDisplay(record.display) } : {}),
        ...(parsePerformance(record.performance) ? { performance: parsePerformance(record.performance) } : {}),
        ...readMessageUsage(record),
        ...(record.turnUsage && (record.turnUsage as Record<string, unknown>).basis === "prompt-total" ? { turnUsage: parseTurnUsage(record.turnUsage) } : {}),
        ...(Array.isArray(record.attachments)
          ? { attachments: record.attachments }
          : {}),
        createdAt:
          typeof record["createdAt"] === "string" ? record["createdAt"] : "",
      };
    }
    case "assistant":
      return {
        kind: "assistant",
        id,
        text,
        ...(typeof record.messageId === "string"
          ? { messageId: record.messageId }
          : {}),
        ...(Array.isArray(record.attachments)
          ? { attachments: record.attachments }
          : {}),
        isStreaming: false,
        createdAt:
          typeof record["createdAt"] === "string" ? record["createdAt"] : "",
      };
    case "thought":
      return {
        kind: "thought",
        id,
        text,
        ...(Array.isArray(record.attachments)
          ? { attachments: record.attachments }
          : {}),
        isStreaming: false,
        startedAt: null,
        endedAt: null,
      };
    case "tool":
      return {
        kind: "tool",
        id,
        ...(typeof record.updateOrder === "number" && Number.isSafeInteger(record.updateOrder) && record.updateOrder > 0
          ? { updateOrder: record.updateOrder } : {}),
        taskSummary: readTaskSummary(record.taskSummary),
        toolCallId:
          typeof record["toolCallId"] === "string" ? record["toolCallId"] : id,
        title: typeof record["title"] === "string" ? record["title"] : id,
        toolKind: pickWhitelisted(record["toolKind"], restoreToolKinds),
        ...(record.cancelled === true ? { cancelled: true } : {}),
        status: pickWhitelisted(record["status"], restoreToolStatuses),
        rawInput: record["rawInput"],
        ...(record["inputFallback"] === null ||
        typeof record["inputFallback"] === "string"
          ? { inputFallback: record["inputFallback"] }
          : {}),
        rawOutput: record["rawOutput"],
        edit: parseEditPayload(record["edit"]),
        subagent: parseSubagentPresentation(record["subagent"]),
        ...(typeof record["toolName"] === "string"
          ? { toolName: record["toolName"] }
          : {}),
        ...("content" in record ? { content: record["content"] } : {}),
        ...(Array.isArray(record["locations"])
          ? { locations: parseToolLocations(record["locations"]) }
          : {}),
        ...(isMetadataRecord(record["_meta"])
          ? { _meta: record["_meta"] }
          : {}),
        inputSummary:
          typeof record["inputSummary"] === "string"
            ? record["inputSummary"]
            : "",
        resultSummary:
          typeof record["resultSummary"] === "string"
            ? record["resultSummary"]
            : "",
        startedAt:
          typeof record["startedAt"] === "number" ? record["startedAt"] : null,
        endedAt:
          typeof record["endedAt"] === "number" ? record["endedAt"] : null,
      };
    case "plan": {
      const rawEntries = Array.isArray(record["entries"])
        ? record["entries"]
        : [];
      const entries: PlanEntry[] = [];
      for (const raw of rawEntries) {
        if (typeof raw !== "object" || raw === null) {
          continue;
        }
        const entry = raw as Readonly<Record<string, unknown>>;
        const content = entry["content"];
        const status = entry["status"];
        if (typeof content !== "string" || content.length === 0) {
          continue;
        }
        if (typeof status !== "string") {
          continue;
        }
        entries.push({
          content,
          status:
            pickWhitelisted(status, ["pending", "in_progress", "completed"]) ??
            "pending",
          priority:
            typeof entry["priority"] === "string"
              ? (entry["priority"] as PlanEntry["priority"])
              : "medium",
        });
      }
      if (entries.length === 0) {
        return null;
      }
      return {
        kind: "plan",
        id,
        entries,
        ...(typeof record["sourceSessionId"] === "string"
          ? { sourceSessionId: record["sourceSessionId"] }
          : {}),
      };
    }
    case "compaction":
      return typeof record["sourceId"] === "string" && record["sourceId"].length <= 256
        ? { kind: "compaction", id, sourceId: record["sourceId"] } : null;
    case "system":
      // 历史版本的快照曾把即时反馈（错误/警告/取消）一并存入——
      // 恢复时一律丢弃，避免过期报错随会话反复出现
      return null;
    default:
      return null;
  }
}

/** 读取某工作区的消息快照（无快照或数据损坏返回空数组）。 */
export function readSessionLog(workspacePath: string, logger: Logger, onTotals?: SnapshotReader): SessionItem[] {
  try {
    return parseSessionLog(window.localStorage.getItem(sessionLogKey(workspacePath)), onTotals);
  } catch (error) {
    logger.warn("会话消息快照读取失败，按无历史处理", {
      workspacePath,
      reason: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

function parseSessionLog(raw: string | null, onTotals?: SnapshotReader): SessionItem[] {
    if (raw === null) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return [];
    }
    const record = parsed as Readonly<Record<string, unknown>>;
    if (record["version"] !== 1 || !Array.isArray(record["items"])) {
      return [];
    }
    onTotals?.(
      parsePerformanceTotals(record.performanceTotals),
      readTasks(record.taskSnapshot),
      readEditorRecords(record.editorRecords),
    );
    const items: SessionItem[] = [];
    for (const entry of record["items"]) {
      const item = sanitizeRestoredItem(entry);
      if (item !== null) {
        items.push(protectEditorReplay(item));
      }
    }
    return items.slice(-SESSION_LOG_ITEM_LIMIT);
}

export async function readPersistedSessionLog(scope: string, logger: Logger, onTotals?: SnapshotReader): Promise<SessionItem[]> {
  if (nativeSnapshots.available()) {
    try {
      const legacy = localStorage.getItem(sessionLogKey(scope));
      if (legacy !== null) await nativeSnapshots.write(scope, legacy, true);
      return parseSessionLog(await nativeSnapshots.read(scope), onTotals);
    } catch (error) {
      logger.warn("本机会话快照读取失败", { scope, reason: String(error) });
    }
  }
  return readSessionLog(scope, logger, onTotals);
}

/**
 * 会话列表标题：取首条用户消息前 24 字符（折叠空白）；历史为空回落
 * 当前时间（HH:MM）。替代「工作区会话 · agent + UUID」的旧标题。
 */
export function sessionTitleOf(
  items: readonly SessionItem[],
  fallbackTime: Date = new Date(),
): string {
  for (const item of items) {
    if (item.kind !== "user") {
      continue;
    }
    const text = item.text.trim().replace(/\s+/g, " ");
    if (text.length > 0) {
      return `会话 · ${text.slice(0, 24)}`;
    }
  }
  const hh = String(fallbackTime.getHours()).padStart(2, "0");
  const mm = String(fallbackTime.getMinutes()).padStart(2, "0");
  return `会话 · ${hh}:${mm}`;
}

export const createSessionStore = (
  agentKey?: string,
  annotationDrafts?: AnnotationDraftService,
  messageImages?: ReturnType<typeof createMessageImageHistory>,
  logger = createLogger("session"),
  { playbackActive: playbackInitiallyActive = true, workspacePath: ownerPath, prepareSkillPrompt, verifyEditorContext }:
    { readonly playbackActive?: boolean; readonly workspacePath?: string;
      readonly verifyEditorContext?: (context: EditorContext) => Promise<boolean>;
      readonly prepareSkillPrompt?: (text: string, isCurrent: () => boolean) => Promise<PreparedSkillPrompt> | undefined } = {},
) => {
  const storeId = crypto.randomUUID();
  // 普通轮次更替不影响已受理的旧消息。切换、重连或重建历史时作废所有旧回执。
  let receiptRevision = 0;
  let itemSequence = 0;
  const nextItemId = (prefix: string) =>
    `${prefix}-${storeId}-${++itemSequence}`;
  const settleAnnotation = (text: string, failed: boolean) =>
    annotationDrafts?.settle(text, failed);
  let queueWrites = Promise.resolve();
  let retryQueueRead: (() => Promise<void>) | undefined;
  const store = create<SessionStoreState>((set, get) => {
    // 流式条目的落笔位置：非响应式内部状态，仅归约逻辑使用
    let openAssistantId: string | null = null;
    let openAssistantMessageId: string | undefined;
    let openThoughtId: string | null = null;
    let openThoughtMessageId: string | undefined;
    const messageParts = new MessageParts();
    const taskHistory = createTaskHistory();
    // 进度卡按快照锚点跳过已知操作，历史明细则必须从头还原当时的名称。
    let replayTasksForLabels: ReturnType<typeof createTaskHistory> | undefined;
    let toolOrder = 0;
    let historyReplaySessionId: string | null = null;
    // 长历史只在封口时合并一次，避免每个计量快照都复制、通知整条时间线。
    const replayUsage = new Map<string, MessageUsage[]>();
    const flushReplayUsage = (items: readonly SessionItem[]) => {
      if (!replayUsage.size) return items;
      const merged = items.map((item) => {
        if (item.kind !== "user" || !item.messageId) return item;
        const samples = replayUsage.get(item.messageId);
        return samples ? { ...item, messageUsage: mergeMessageUsage(item.messageUsage, samples) } : item;
      });
      replayUsage.clear();
      return merged;
    };
    let replayCursors:
      | Map<string, { readonly id: string; readonly canFork: boolean }>
      | undefined;
    let openReplayUser: { messageId: string; itemId: string } | null = null;
    // 当前的下行通道绑定
    let activeBinding: SessionBinding | null = null;
    // 旧 Promise 只能收尾它所属的轮次；清空、换绑、恢复均使其失效。
    let turnGeneration = 0;
    // 只有协议事件发起的轮次由事件收尾。sendPrompt 发起的轮次必须等
    // 完整响应处理 usage/统计/错误后收尾，不能被提前到达的事件截断。
    let eventDrivenTurnGeneration: number | null = null;
    let interruptedPrompt: {
      editorContext?: EditorContext;
      text: string;
      attachments?: readonly ContentBlock[];
      skillReferences?: readonly PromptSkillReference[];
      replayed: boolean;
      imageFallbackText?: string;
      statistics?: UsageStart;
    } | null = null;
    let replaying = false;
    let isRetrying = false;
    let cancelledByUser = false;
    let queueWasPaused = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const stopIdleTimer = (): void => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    };
    const noteActivity = (): void => {
      stopIdleTimer();
      if (get().isWaitingForActivity) set({ isWaitingForActivity: false });
    };
    // 消息快照的持久化目标（null = 不持久化）与节流定时器
    let logTargetPath: string | null = null;
    let editorRecords: readonly EditorRecord[] = [];
    let queueTargetPath: string | null = null;
    let logFlushTimer: ReturnType<typeof setTimeout> | null = null;
    type Checkpoint = {
      editorRecords: readonly EditorRecord[];
      source: readonly SessionItem[];
      revision: number;
      items: readonly SessionItem[];
      totals: PerformanceTotals;
      taskSnapshot?: TaskSnapshot;
    };
    let lastCheckpoint: Pick<Checkpoint, "source" | "revision"> | undefined;
    const pendingWrites = new Map<string, Checkpoint>();
    let snapshotWrite: Promise<void> | undefined;

    const writeCheckpoint = (target: string, checkpoint: Checkpoint) => {
      const { items, totals } = checkpoint;
      void messageImages?.save(target, items).catch((error) => {
        logger.warn("消息图片保存失败", { reason: String(error) });
        get().pushNotice("warn", "消息图片保存失败，重新加载后可能无法显示");
      });
      return writeSessionLog(target, items, logger, totals, checkpoint.taskSnapshot, checkpoint.editorRecords);
    };

    const finishCheckpoint = (target: string, checkpoint: Checkpoint, error: string | null) => {
      if (target !== logTargetPath) return;
      if ((get().cacheSaveError ?? null) !== error) set({ cacheSaveError: error });
      if (error && lastCheckpoint?.source === checkpoint.source && lastCheckpoint.revision === checkpoint.revision) lastCheckpoint = undefined;
    };

    async function drainCheckpoints(): Promise<void> {
      try {
        for (const [target, checkpoint] of pendingWrites) {
          pendingWrites.delete(target);
          finishCheckpoint(target, checkpoint, await writeCheckpoint(target, checkpoint));
        }
      } finally {
        snapshotWrite = undefined;
      }
    }

    /** 保存已接收的正文，同时保留当前上屏进度。 */
    const flushSessionLogNow = (): void => {
      if (logFlushTimer !== null) {
        clearTimeout(logFlushTimer);
        logFlushTimer = null;
      }
      if (logTargetPath === null || historyReplaySessionId !== null) return;
      const state = get();
      const source = timelineItemsOf(state);
      if (lastCheckpoint?.source === source && lastCheckpoint.revision === streamRevision) return;
      const items = appendBufferedText(state.items, pendingText);
      // 冷启动失败或关闭尚未恢复的视图时，空状态不能覆盖上次保存的历史。
      if (items.every((item) => item.kind === "system")) return;
      const base = state.performanceTotals;
      const totals = base
        ? state.isAgentRunning
          ? addPerformance(base, collectPerformance(currentTurnItems(items), false, Date.now()))
          : base
        : collectPerformance(items, false, Date.now());
      const target = logTargetPath;
      const checkpoint = { source, revision: streamRevision, items, totals, taskSnapshot: state.taskSnapshot, editorRecords };
      lastCheckpoint = { source, revision: streamRevision };
      if (nativeSnapshots.available()) {
        pendingWrites.set(target, checkpoint);
        snapshotWrite ??= Promise.resolve().then(drainCheckpoints);
      } else {
        finishCheckpoint(target, checkpoint, writeCheckpoint(target, checkpoint) as string | null);
      }
    };

    /** 增量事件的节流落盘（2s 内合并为一次写入）。 */
    const scheduleSessionLogFlush = (): void => {
      if (logTargetPath === null || logFlushTimer !== null) {
        return;
      }
      logFlushTimer = setTimeout(() => {
        logFlushTimer = null;
        flushSessionLogNow();
      }, SESSION_LOG_THROTTLE_MS);
    };

    /** 封口所有流式条目（返回新数组），并清空落笔位置。 */
    const closeStreamingItems = (
      items: readonly SessionItem[],
    ): SessionItem[] => {
      openAssistantId = null;
      openAssistantMessageId = undefined;
      openThoughtId = null;
      openThoughtMessageId = undefined;
      openReplayUser = null;
      const endedAt = Date.now();
      return items.map((item) =>
        item.kind === "thought" && (item.isStreaming || item.endedAt === null)
          ? { ...item, isStreaming: false, endedAt: item.endedAt ?? endedAt }
          : item.kind === "assistant" && item.isStreaming
            ? { ...item, isStreaming: false }
            : item,
      );
    };

    // 助手与思考切换时先封口，任意时刻只会有一个落笔目标。
    let pendingText = "";
    let queuedAt = 0;
    let lastPublishedAt = 0;
    let streamRevision = 0;
    let playbackActive = playbackInitiallyActive;
    let pumpTimer: ReturnType<typeof setTimeout> | undefined;

    const stopPump = (): void => {
      clearTimeout(pumpTimer);
      pumpTimer = undefined;
    };

    const appendBufferedText = (items: readonly SessionItem[], text: string): readonly SessionItem[] => {
      if (!text) return items;
      const openId = openAssistantId ?? openThoughtId;
      const index = items.at(-1)?.id === openId
        ? items.length - 1
        : items.findIndex((item) => item.id === openId);
      const item = items[index];
      if (item?.kind !== "assistant" && item?.kind !== "thought") return items;
      const next = items.slice();
      next[index] = { ...item, text: item.text + text };
      return next;
    };

    const publishText = (length: number): void => {
      if (length === 0) return;
      const text = pendingText.slice(0, length);
      pendingText = pendingText.slice(length);
      lastPublishedAt = Date.now();
      set((state) => {
        const items = appendBufferedText(state.items, text);
        if (items !== state.items) timelineItems.set(items, timelineItemsOf(state));
        return { items };
      });
    };

    const schedulePump = (): void => {
      if (!playbackActive || pumpTimer !== undefined || !pendingText) return;
      const delay = Math.max(0, lastPublishedAt + STREAM_COMMIT_MS - Date.now());
      pumpTimer = setTimeout(() => {
        pumpTimer = undefined;
        const length = streamBatchEnd(pendingText, Date.now(), queuedAt);
        publishText(length);
        // 只有一个未闭合字素时，下一次输入或封口会接管。
        if (length > 0) schedulePump();
      }, delay);
    };

    const bufferText = (text: string): void => {
      if (!text) return;
      if (!pendingText) queuedAt = Date.now();
      pendingText += text;
      streamRevision += 1;
      schedulePump();
    };

    const flushPendingChunks = (): void => {
      stopPump();
      publishText(pendingText.length);
    };

    /** 会话条目整体替换时，旧缓冲随会话丢弃。 */
    const dropPendingChunks = (): void => {
      stopPump();
      pendingText = "";
    };

    const sealedItems = (): SessionItem[] => {
      const items = appendBufferedText(get().items, pendingText);
      dropPendingChunks();
      return closeStreamingItems(items);
    };

    const pushSystemItem = (level: SystemNoticeLevel, text: string): void => {
      const closed = sealedItems();
      set({
        items: [
          ...closed,
          { kind: "system", id: nextItemId("system"), level, text },
        ],
      });
    };

    /** 轮次失败分类：auth/timeout 错误卡带专属下一步，其余 generic。 */
    function classifyTurnError(message: string): {
      category: "auth" | "timeout" | "generic";
      message: string;
    } {
      if (
        /auth|401|403|api[_ -]?key|unauthorized|model|模型|密钥/i.test(message)
      ) {
        return { category: "auth", message };
      }
      if (/timeout|超时/i.test(message)) {
        return { category: "timeout", message };
      }
      return { category: "generic", message };
    }

    const updatePerformance = (
      update: (value: TurnPerformance) => TurnPerformance,
      draft?: SessionItem[],
    ): void => {
      if (!get().isAgentRunning || historyReplaySessionId !== null) return;
      const items = draft ?? get().items;
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i]!;
        if (item.kind !== "user") continue;
        if (item.performance && item.performance.endedAt === null) {
          const performance = update(item.performance);
          if (performance !== item.performance) {
            const next = draft ?? [...items];
            next[i] = { ...item, performance };
            if (draft) return;
            set({ items: next });
            scheduleSessionLogFlush();
          }
        }
        break;
      }
    };

    /** 落笔用户消息并标记轮次开始（轮次生命周期的真实领域入口）。 */
    const beginTurn = (text: string, options?: SendOptions): void => {
      if (!get().performanceTotals)
        set({
          performanceTotals: collectPerformance(get().items, false, Date.now()),
        });
      historyReplaySessionId = null;
      replayTasksForLabels = undefined;
      set({ historyPreview: undefined });
      turnGeneration += 1;
      set({ pendingModeId: null });
      const closed = flushReplayUsage(sealedItems());
      set({
        items: [
          ...closed,
          {
            kind: "user",
            id: nextItemId("user"),
            text,
            performance: beginPerformance(Date.now()),
            createdAt: new Date().toISOString(),
            ...(options?.display ? { display: options.display } : {}),
            ...(options?.skillReferences?.length
              ? { skillReferences: options.skillReferences }
              : {}),
          },
        ],
        isAgentRunning: true,
        turnState: "running",
        isAwaitingUser: false,
        turnError: null,
        lastStopReason: null,
      });
      noteActivity();
    };

    /** 轮次收尾（prompt 响应 / 取消 / 失败共用）：封口、记录结局。 */
    const endTurn = (outcome: TurnOutcome): void => {
      const wasRunning = get().isAgentRunning;
      updatePerformance((value) => ({ ...value, endedAt: Date.now(), outputTokens: outcome.outputTokens }));
      if (wasRunning) set({ performanceTotals: addPerformance(get().performanceTotals ?? collectPerformance([], false, 0), collectPerformance(currentTurnItems(get().items), false, Date.now())) });
      turnGeneration += 1;
      set({ pendingModeId: null });
      stopIdleTimer();
      const additions: SystemNoticeItem[] = [];
      if (outcome.errorMessage !== undefined && !outcome.quietFailure) {
        additions.push({
          kind: "system",
          id: nextItemId("system"),
          level: "error",
          text: `本轮请求失败：${outcome.errorMessage}`,
        });
        set({ turnError: classifyTurnError(outcome.errorMessage) });
      } else if (
        outcome.stopReason !== null &&
        outcome.stopReason !== "end_turn" &&
        outcome.stopReason !== "cancelled"
      ) {
        additions.push({
          kind: "system",
          id: nextItemId("system"),
          level: "info",
          text: stopReasonNotices[outcome.stopReason],
        });
        set({ turnError: null });

      }
      const closed = sealedItems();
      if (outcome.usage) {
        for (let i = closed.length - 1; i >= 0; i--) {
          const item = closed[i]!;
          if (item.kind === "user") {
            closed[i] = { ...item, turnUsage: outcome.usage };
            break;
          }
        }
      }
      if (outcome.errorMessage === undefined && outcome.stopReason === "cancelled") {
        let userIndex = closed.length - 1;
        while (userIndex >= 0 && closed[userIndex]?.kind !== "user") userIndex--;
        if (userIndex >= 0) {
          for (let i = userIndex + 1; i < closed.length; i++) {
            const tool = closed[i]!;
            if (
              tool.kind === "tool" &&
              (tool.status === "pending" || tool.status === "in_progress")
            )
              closed[i] = { ...tool, cancelled: true };
          }
          const item = closed[userIndex]!;
          if (item.kind === "user") closed[userIndex] = { ...item, stopped: true };
        }
      }
      set({
        taskSnapshot: taskHistory.finish(outcome.errorMessage !== undefined ? "interrupted" : outcome.stopReason === "cancelled" ? "paused" : "waiting"),
        items: additions.length > 0 ? [...closed, ...additions] : closed,
        isAgentRunning: false,
        turnState:
          outcome.errorMessage !== undefined
            ? "failed"
            : outcome.stopReason === "cancelled"
              ? "cancelled"
              : "completed",
        isWaitingForActivity: false,
        isAwaitingUser: false,
        turnError:
          outcome.errorMessage === undefined || outcome.quietFailure
            ? null
            : classifyTurnError(outcome.errorMessage),
        lastStopReason: outcome.stopReason,
        lastError: null,
      });
      // 点击停止时已暂停队列；本轮正常完成不能撤销用户的停止意图。
      void get().turnChanges?.finish(outcome);
      if (get().queuedPrompts.length > 0) {
        const failed = outcome.errorMessage !== undefined;
        const cancelled = outcome.stopReason === "cancelled";
        if (failed || cancelled) {
          set({ queuePaused: true });
        } else if (!get().queuePaused) {
          drainNextQueued();
        }
      }
      // 轮次收尾即时落盘（增量部分已按节流写入，这里保证结局不丢）
      flushSessionLogNow();
    };

    /** 出队下一条排队消息（不检查挂起——调用方负责）。 */
    const drainNextQueued = (): void => actions.drainNextQueued();

    /** chunk 增量拼接：无落笔条目时新建（并封口另一种流式条目）。 */
    const appendChunk = (
      isThought: boolean,
      text: string,
      content?: unknown,
      messageId?: string,
      receivedAt?: number,
    ): void => {
      const attachments = nonTextContent(content);
      const openId = isThought ? openThoughtId : openAssistantId;
      const openMessageId = isThought ? openThoughtMessageId : openAssistantMessageId;
      const canAppend = !messageId || !openMessageId || openMessageId === messageId;
      if (openId !== null && canAppend) {
        if (!isThought && messageId && !openAssistantMessageId) {
          openAssistantMessageId = messageId;
          set((state) => ({
            items: state.items.map((item) =>
              item.id === openId && item.kind === "assistant"
                ? { ...item, messageId }
                : item,
            ),
          }));
        }
        if (attachments.length)
          set((state) => ({
            items: state.items.map((item) =>
              item.id === openId &&
              (item.kind === "assistant" || item.kind === "thought")
                ? {
                    ...item,
                    attachments: [...(item.attachments ?? []), ...attachments],
                  }
                : item,
            ),
          }));
        bufferText(text);
        if (historyReplaySessionId !== null) flushPendingChunks();
        return;
      }
      // 换落笔目标：先把上一段的缓冲拼进旧条目再封口（顺序不可颠倒）
      const stamp = playbackActive && !historyReplaySessionId
        ? startStreamTiming(receivedAt)
        : undefined;
      const closed = sealedItems();
      const id = nextItemId(isThought ? "thought" : "assistant");
      if (isThought) {
        openThoughtId = id;
        openThoughtMessageId = messageId;
      } else {
        openAssistantId = id;
        openAssistantMessageId = messageId;
      }
      const initialLength = historyReplaySessionId !== null
        ? text.length
        : playbackActive ? initialStreamBatchEnd(text) : 0;
      const initialText = text.slice(0, initialLength);
      if (initialLength > 0) lastPublishedAt = Date.now();
      const item: ThoughtItem | AssistantMessageItem = isThought
        ? {
            kind: "thought",
            id,
            text: initialText,
            attachments,
            isStreaming: true,
            startedAt: Date.now(),
            endedAt: null,
          }
        : {
            kind: "assistant",
            id,
            ...(messageId ? { messageId } : {}),
            text: initialText,
            attachments,
            isStreaming: true,
            createdAt:
              historyReplaySessionId === null ? new Date().toISOString() : "",
          };
      if (initialLength) stamp?.(item);
      set({ items: [...closed, item] });
      bufferText(text.slice(initialLength));
    };

    /** tool_call / tool_call_update 按 toolCallId 合并为一张卡片。 */
    const applyToolEvent = (
      event: Extract<
        SessionEvent,
        { readonly type: "tool_call" | "tool_call_update" }
      >,
    ): void => {
      const source = get().items;
      let index = source.length - 1;
      let crossedGroup = false;
      let crossedTurn = false;
      for (; index >= 0; index--) {
        const item = source[index]!;
        if (item.kind === "tool" && item.toolCallId === event.toolCallId) break;
        if (item.kind !== "tool" && item.kind !== "thought") crossedGroup = true;
        if (item.kind === "user") crossedTurn = true;
      }
      const previous = source[index];
      const existing = previous?.kind === "tool" ? previous : undefined;
      const metadata = existing && event._meta
        ? mergeToolMetadata(existing._meta, event._meta)
        : event._meta ?? existing?._meta;
      const absorbed = event.absorbedToolCallIds?.length ? new Set(event.absorbedToolCallIds) : undefined;
      if (existing && !absorbed && isUnchangedTool(existing, event, metadata)) return;
      // 迟到的旧组结果只更新原条目，不能封口新组的思考或拆开正在输出的正文。
      const items = existing && crossedGroup ? source.slice() : sealedItems();
      if (!existing || !crossedTurn) {
        updatePerformance(
          (value) => performanceTool(value, event.toolCallId, event.status, Date.now()),
          items,
        );
      }
      const taskSnapshot = isTaskEvent(event)
        ? taskHistory.receive(event, historyReplaySessionId !== null)
        : get().taskSnapshot;
      const labelTasks = replayTasksForLabels && isTaskEvent(event)
        ? replayTasksForLabels.receive(event, false)
        : taskSnapshot;
      // update 缺省的字段沿用 tool_call 落笔值（对齐 Python 的 title 记忆）
      const title = event.title ?? existing?.title ?? event.toolCallId;
      const rawInput = event.rawInput ?? existing?.rawInput;
      const rawOutput = event.rawOutput ?? existing?.rawOutput;
      const status = event.status ?? existing?.status ?? null;
      const taskSummary = status !== "completed" ? undefined
        : existing?.taskSummary ?? (event.taskChange && summarizeTaskChange(event.taskChange, labelTasks));
      // 首次进入终态时定格耗时；之后（重跑等）不覆盖已定格的 endedAt
      const isTerminal = status === "completed" || status === "failed";
      const now = Date.now();
      const merged: ToolCallItem = {
        ...existing,
        ...(existing?.cancelled ? { cancelled: undefined } : {}),
        kind: "tool",
        id: existing?.id ?? nextItemId("tool"),
        toolCallId: event.toolCallId,
        updateOrder: ++toolOrder,
        taskSummary,
        title,
        toolKind: event.kind ?? existing?.toolKind ?? null,
        ...(event.toolName ? { toolName: event.toolName } : {}),
        ...(event.locations !== undefined
          ? { locations: event.locations }
          : {}),
        status,
        rawInput,
        ...(event.inputFallback !== undefined
          ? { inputFallback: event.inputFallback }
          : {}),
        rawOutput,
        ...(event.subagent ? { subagent: event.subagent } : {}),
        ...(event.edit ? { edit: event.edit } : {}),
        ...(event.content !== undefined ? { content: event.content } : {}),
        ...(metadata ? { _meta: metadata } : {}),
        inputSummary:
          !existing || event.rawInput !== undefined
            ? toolInputSummary(rawInput, title)
            : existing.inputSummary,
        resultSummary:
          event.rawOutput !== undefined
            ? toolResultSummary(rawOutput)
            : existing?.resultSummary ?? "",
        startedAt: existing ? existing.startedAt : now,
        endedAt: existing?.endedAt ?? (isTerminal ? now : null),
      };
      if (existing) items[index] = merged;
      else items.push(merged);
      set({
        items: absorbed ? items.filter(item =>
          item.kind !== "tool" || item === merged || !absorbed.has(item.toolCallId)
        ) : items,
        taskSnapshot,
      });
    };

    const actions = createSessionActions(
      {
        settleAnnotation,
        prepareSkillPrompt,
        verifyEditorContext,
        scheduleSessionLogFlush,
        persistSteer: async () => {
          if (!get().queueStorageScope) throw new Error("会话队列尚未就绪");
          persistQueue();
          await queueWrites;
          if (get().queueSaveError) throw new Error(get().queueSaveError!);
        },
        get,
        set,
        beginTurn,
        endTurn,
        noteActivity,
        pushSystemItem,
        sealedItems,
        get activeBinding() {
          return activeBinding;
        },
        set activeBinding(value) {
          if (value !== activeBinding) receiptRevision++;
          activeBinding = value;
        },
        get receiptRevision() {
          return receiptRevision;
        },
        get turnGeneration() {
          return turnGeneration;
        },
        set turnGeneration(value) {
          turnGeneration = value;
        },
        get interruptedPrompt() {
          return interruptedPrompt;
        },
        set interruptedPrompt(value) {
          interruptedPrompt = value;
        },
        get replaying() {
          return replaying;
        },
        set replaying(value) {
          replaying = value;
        },
        get isRetrying() {
          return isRetrying;
        },
        set isRetrying(value) {
          isRetrying = value;
        },
        get cancelledByUser() {
          return cancelledByUser;
        },
        set cancelledByUser(value) {
          cancelledByUser = value;
        },
        get queueWasPaused() {
          return queueWasPaused;
        },
        set queueWasPaused(value) {
          queueWasPaused = value;
        },
      },
      logger,
    );

    return {
      ...emptySession,
      agentKey,
      suspendForRecovery: () => {
        const preview = get().historyPreview;
        if (preview) {
          dropPendingChunks();
          get().restoreItems(preview.items, true, undefined, preview.taskSnapshot);
          set({ performanceTotals: preview.performanceTotals });
        }
        if (get().isAgentRunning) {
          set({ taskSnapshot: taskHistory.finish("interrupted") });
          streamRevision++;
          flushSessionLogNow();
        }
        actions.suspendForRecovery();
      },
      finishRecovery: actions.finishRecovery,

      bindSession: (binding) => {
        if (binding !== activeBinding) {
          receiptRevision++;
          actions.resetSteering();
          updatePerformance((value) => ({ ...value, interrupted: true }));
          turnGeneration += 1;
          actions.resetModelSelection();
          set({ pendingModeId: null });
          if (get().isAgentRunning) set({ turnState: "unknown" });
        }
        activeBinding = binding;
        set({
          supportsImages: binding?.supportsImages === true,
          supportsSteer: binding?.supportsSteer === true,
          steerAgentId: binding?.steerAgentId,
        });
        set({ isBound: binding !== null });
      },

      setAwaitingUser: (waiting) => {
        if (waiting) actions.interruptSteeringForApproval();
        const next = waiting && get().isAgentRunning;
        if (get().isAwaitingUser === next) return;
        updatePerformance((value) => performanceWait(value, next, Date.now()));
        set({ isAwaitingUser: next });
        noteActivity();
      },

      sealStreamingItems: () => {
        set({ items: flushReplayUsage(sealedItems()) });
      },

      setPlaybackActive: (active) => {
        if (playbackActive === active) return;
        playbackActive = active;
        if (active) flushPendingChunks();
        else stopPump();
      },

      /** 测试与诊断用：立即提交缓冲中的流式文本（合并窗口不等待）。 */
      flushStreamingChunks: () => {
        flushPendingChunks();
      },

      renameSession: (sessionId, title) => {
        const save = setManualTitle(sessionId, title, agentKey, ownerPath);
        if (save) return save.then(() => get().refreshSessionTitle(sessionId));
        get().refreshSessionTitle(sessionId);
      },

      refreshSessionTitle: (sessionId) => {
        const manual = manualTitleOf(sessionId, agentKey, ownerPath);
        // 展示标题重算：手动 > 原生（无原生名时清除手动则保持原值）
        const retitle = (entry: SessionSummary): SessionSummary =>
          entry.id === sessionId
            ? {
                ...entry,
                title: manual ?? entry.nativeTitle ?? entry.title,
              }
            : entry;
        set((state) => ({
          sessions: state.sessions.map(retitle),
          sessionsByPath: Object.fromEntries(
            Object.entries(state.sessionsByPath).map(([path, list]) => [
              path,
              !ownerPath || pathKey(path) === pathKey(ownerPath) ? list.map(retitle) : list,
            ]),
          ),
        }));
        logger.debug("会话手动改名", { sessionId, manual });
      },

      seedPerfMessages: (turns) => {
        dropPendingChunks();
        const now = Date.now();
        const additions: SessionItem[] = [];
        for (let n = 1; n <= turns; n += 1) {
          const at = new Date(now - (turns - n) * 60_000).toISOString();
          const stamp = `${now}-${n}`;
          additions.push({
            kind: "user",
            id: `perf-user-${stamp}`,
            text: `性能种子 ${n}：请审阅这段实现，指出可优化点并给出修改建议。`,
            createdAt: at,
          });
          additions.push({
            kind: "assistant",
            id: `perf-agent-${stamp}`,
            isStreaming: false,
            createdAt: at,
            text: perfSeedBody(n),
          });
          if (n % 3 === 0) {
            const startedAt = now - (turns - n) * 60_000;
            additions.push({
              kind: "tool",
              id: `perf-tool-${stamp}`,
              toolCallId: `perf-tool-${stamp}`,
              title: `read src/mod${n}.ts`,
              toolKind: "read",
              status: "completed",
              rawInput: { path: `src/mod${n}.ts` },
              rawOutput: `${perfSeedBody(n).length} bytes`,
              inputSummary: `path: src/mod${n}.ts`,
              resultSummary: "读取完成（合成输出）",
              startedAt,
              endedAt: startedAt + 400,
            });
          }
        }
        set({ items: [...get().items, ...additions] });
        scheduleSessionLogFlush();
        logger.info("已灌入性能种子消息", {
          turns,
          items: additions.length,
        });
      },

      replayTasks: (sessionId, events) => {
        if ((get().activeSessionId ?? get().taskSnapshot?.sessionId) !== sessionId || !events.length) return;
        taskHistory.beginReplay();
        for (const event of events) {
          if (isTaskEvent(event) && event.sessionId === sessionId) taskHistory.receive(event, true);
        }
        const taskSnapshot = taskHistory.finish("waiting");
        if (taskSnapshot !== get().taskSnapshot) {
          set({ taskSnapshot });
          streamRevision++;
          scheduleSessionLogFlush();
        }
      },
      setHistoryReplaySession: (sessionId) => {
        const wasReplaying = historyReplaySessionId !== null;
        if (sessionId && historyReplaySessionId !== sessionId) {
          replayUsage.clear();
          taskHistory.beginReplay();
          replayTasksForLabels = get().taskSnapshot ? createTaskHistory() : undefined;
        }
        if (!sessionId) replayTasksForLabels = undefined;
        historyReplaySessionId = sessionId;
        openReplayUser = null;
        if (wasReplaying && sessionId === null) {
          set({ taskSnapshot: taskHistory.finish("waiting"), forkCursors: replayCursors, items: flushReplayUsage(get().items) });
          replayCursors = undefined;
        }
        if (wasReplaying && sessionId === null && get().items.length > 0)
          scheduleSessionLogFlush();
      },

      handleEvent: (event) => {
        if (isTaskEvent(event)) {
          const target =
            historyReplaySessionId ??
            get().activeSessionId ??
            get().taskSnapshot?.sessionId;
          if (
            get().taskSnapshot &&
            get().taskSnapshot?.sessionId !== target &&
            target === event.sessionId
          )
            taskHistory.reset();
          if (target && target !== event.sessionId) return;
          if (event.type === "task_change" || event.type === "plan") {
            const taskSnapshot = taskHistory.receive(
              event,
              historyReplaySessionId !== null,
            );
            if (taskSnapshot !== get().taskSnapshot) {
              set({ taskSnapshot });
              streamRevision++;
              scheduleSessionLogFlush();
            }
            if (event.type === "task_change") return;
          }
        }
        if (event.type === "message_usage") {
          const sessionId = historyReplaySessionId ?? get().activeSessionId;
          if (sessionId && sessionId !== event.sessionId) return;
          if (historyReplaySessionId && !get().isAgentRunning) {
            const pending = replayUsage.get(event.userMessageId);
            if (pending) pending.push(event.usage);
            else replayUsage.set(event.userMessageId, [event.usage]);
            return;
          }
          const items = applyMessageUsage(get().items, event.userMessageId, event.usage);
          if (items !== get().items) {
            set({ items });
            scheduleSessionLogFlush();
          }
          return;
        }
        if ((event.type === "tool_call" || event.type === "tool_call_update") && event.removed) {
          const items = get().items;
          const kept = items.filter((item) => item.kind !== "tool" || item.toolCallId !== event.toolCallId);
          if (kept.length !== items.length) {
            set({ items: kept });
            scheduleSessionLogFlush();
          }
          return;
        }
        if ((event.type === "agent_message_chunk" || event.type === "agent_thought_chunk" || event.type === "user_message_chunk") && event.partId && event.messageId) {
          if (historyReplaySessionId && historyReplaySessionId !== event.sessionId) return;
          const openId = event.type === "agent_message_chunk"
            ? openAssistantId
            : event.type === "agent_thought_chunk" ? openThoughtId : openReplayUser?.itemId ?? null;
          const edit = messageParts.edit(event, openId, nonTextContent(event.content), (id) => {
            if (id === openAssistantId || id === openThoughtId) flushPendingChunks();
            return get().items;
          });
          if (edit) {
            if (!edit.items) return;
            if (edit.removedId === openAssistantId) openAssistantId = null;
            if (edit.removedId === openThoughtId) openThoughtId = null;
            if (edit.removedId && edit.removedId === openReplayUser?.itemId) openReplayUser = null;
            set({ items: edit.items });
            scheduleSessionLogFlush();
            return;
          }
        }
        if (!historyReplaySessionId && (
          ((event.type === "agent_message_chunk" || event.type === "agent_thought_chunk") && !!event.text.trim()) ||
          event.type === "tool_call"
        )) {
          actions.firstPromptProgress(event.sessionId);
        }
        if ((event.type === "agent_message_chunk" || event.type === "agent_thought_chunk") && event.text.trim()) {
          updatePerformance((value) => value.firstResponseAt === null ? { ...value, firstResponseAt: Date.now() } : value);
        }
        if (event.type !== "user_message_chunk") {
          openReplayUser = null;
        }
        if (
          event.type === "agent_message_chunk" ||
          event.type === "agent_thought_chunk" ||
          event.type === "tool_call" ||
          event.type === "tool_call_update" ||
          event.type === "plan" ||
          event.type === "usage_update"
        ) {
          noteActivity();
        }
        switch (event.type) {
          case "cursor_update": {
            if (
              historyReplaySessionId &&
              event.sessionId !== historyReplaySessionId
            )
              return;
            const cursors = historyReplaySessionId
              ? (replayCursors ??= new Map<
                  string,
                  { readonly id: string; readonly canFork: boolean }
                >())
              : new Map(get().forkCursors);
            const messageId =
              event.messageId ??
              [...cursors].find(
                ([, cursor]) => cursor.id === event.cursorId,
              )?.[0];
            if (!messageId) return;
            const previous = cursors.get(messageId);
            cursors.set(messageId, {
              id: event.cursorId,
              canFork:
                event.canFork ??
                (previous?.id === event.cursorId && previous.canFork),
            });
            if (!historyReplaySessionId) set({ forkCursors: cursors });
            return;
          }
          case "agent_message_chunk":
          case "agent_thought_chunk": {
            const isThought = event.type === "agent_thought_chunk";
            appendChunk(isThought, event.text, event.content, isThought && !event.partId ? undefined : event.messageId, event.receivedAt);
            const id = isThought ? openThoughtId : openAssistantId;
            if (id && event.partId && event.messageId) messageParts.append(event, id, nonTextContent(event.content).length);
            scheduleSessionLogFlush();
            return;
          }
          case "session_info_update": {
            // ACP 推送的会话名变更（agent 侧自动总结改题）：原生名随时跟随，
            // 展示标题仍被手动覆盖层压制（手动 > 原生）
            const native = agentSessionTitle(event.title);
            if (native === undefined && event.updatedAt === undefined) {
              return;
            }
            set((state) => ({
              sessions: applyNativeTitleToList(
                state.sessions,
                event.sessionId,
                native ?? null,
                agentKey,
                event.updatedAt,
                ownerPath,
              ),
              sessionsByPath: Object.fromEntries(
                Object.entries(state.sessionsByPath).map(([path, list]) => [
                  path,
                  ownerPath && pathKey(path) !== pathKey(ownerPath) ? list : applyNativeTitleToList(
                    list,
                    event.sessionId,
                    native ?? null,
                    agentKey,
                    event.updatedAt,
                    path,
                  ),
                ]),
              ),
            }));
            return;
          }
          case "tool_call":
          case "tool_call_update":
            applyToolEvent(event);
            scheduleSessionLogFlush();
            return;
          case "user_message_chunk": {
            if (event.display) {
              const items = get().items;
              const lastUser = [...items].reverse().find((item) => item.kind === "user");
              if (lastUser?.kind === "user" && lastUser.text === event.text && items[items.length - 1] === lastUser) return;
              const closed = sealedItems();
              set({
                items: [
                  ...closed,
                  {
                    kind: "user",
                    id: nextItemId("user"),
                    text: event.text,
                    ...(event.messageId && { messageId: event.messageId }),
                    createdAt:
                      historyReplaySessionId === null
                        ? new Date().toISOString()
                        : "",
                    display: event.display,
                  },
                ],
              });
              openReplayUser = null;
              scheduleSessionLogFlush();
              return;
            }
            // 实时回显由 beginTurn 落笔，避免重复；历史回放则必须恢复原文。
            if (
              historyReplaySessionId === null ||
              event.sessionId !== historyReplaySessionId
            ) {
              return;
            }
            const items = get().items;
            const last = items[items.length - 1];
            if (
              event.messageId &&
              openReplayUser?.messageId === event.messageId &&
              last?.kind === "user" &&
              last.id === openReplayUser.itemId
            ) {
              set({
                items: [
                  ...items.slice(0, -1),
                  {
                    ...last,
                    text: last.text + event.text,
                    attachments: [
                      ...(last.attachments ?? []),
                      ...nonTextContent(event.content),
                    ],
                  },
                ],
              });
            } else {
              // 插件刚发过同一段消息：这是 Agent 的回显，不再记一遍。
              if (last?.kind === "user" && last.display && last.text === event.text) return;
              // 上游会缓冲流式分片：切到用户消息前必须先提交上一条回复。
              const closed = sealedItems();
              const id = nextItemId("user");
              set({
                items: [
                  ...closed,
                  {
                    kind: "user",
                    id,
                    text: event.text,
                    ...(event.messageId && { messageId: event.messageId }),
                    attachments: nonTextContent(event.content),
                    createdAt: "",
                  },
                ],
              });
              // Chrys 回放没有 messageId，每条通知代表独立提问，不能凭相邻合并。
              openReplayUser = event.messageId
                ? { messageId: event.messageId, itemId: id }
                : null;
            }
            if (event.partId && openReplayUser) messageParts.append(event, openReplayUser.itemId, nonTextContent(event.content).length);
            scheduleSessionLogFlush();
            return;
          }
          case "plan": {
            // todo_write 整表替换（bridge.plan_update_for_todos）。流内呈现：
            // 更新最后一张未完结的清单卡；上一张已全部完成而新清单有活干，
            // 说明 agent 开了新任务——落一张新卡，不改写历史。
            if (event.entries.length === 0) return;
            const items = sealedItems();
            const lastIndex = (() => {
              for (let index = items.length - 1; index >= 0; index -= 1) {
                if (items[index]?.kind === "plan") {
                  return index;
                }
              }
              return -1;
            })();
            const last = lastIndex >= 0 ? items[lastIndex] : undefined;
            if (
              last?.kind === "plan" &&
              last.sourceSessionId === event.sessionId &&
              last.entries.length === event.entries.length &&
              last.entries.every((entry, index) => {
                const next = event.entries[index]!;
                return (
                  entry.content === next.content &&
                  entry.status === next.status &&
                  entry.priority === next.priority
                );
              })
            )
              return;
            const lastAllDone =
              last !== undefined &&
              last.kind === "plan" &&
              last.entries.every((entry) => entry.status === "completed");
            if (
              last !== undefined &&
              last.kind === "plan" &&
              !lastAllDone &&
              last.sourceSessionId === event.sessionId
            ) {
              set({
                items: items.map((item, position) =>
                  position === lastIndex
                    ? {
                        ...item,
                        entries: event.entries,
                        sourceSessionId: event.sessionId,
                      }
                    : item,
                ),
              });
            } else {
              set({
                items: [
                  ...items,
                  {
                    kind: "plan",
                    id: nextItemId("plan"),
                    sourceSessionId: event.sessionId,
                    entries: event.entries,
                  },
                ],
              });
            }
            scheduleSessionLogFlush();
            return;
          }
          case "config_options": {
            const models = configModels(event.configOptions);
            if (models) set(models);
            set({ thoughtLevel: configThoughtLevel(event.configOptions) });
            const modes = configModes(event.configOptions);
            if (modes)
              set({
                availableModes: modes.availableModes,
                approvalMode: {
                  id: modes.currentModeId,
                  name:
                    modes.availableModes.find(
                      (mode) => mode.id === modes.currentModeId,
                    )?.name ?? modes.currentModeId,
                },
              });
            return;
          }
          case "current_mode_update": {
            const name = event.name ?? event.modeId;
            set({ approvalMode: { id: event.modeId, name } });
            return;
          }
          case "agent_runtime": {
            const model = event.runtime.modelProfileId;
            if (typeof model === "string" && model.length > 0) {
              set({ modelLabel: model });
            }
            return;
          }
          case "agent_error":
            pushSystemItem(
              "error",
              `${event.origin ?? "Agent"} 错误${event.code === null ? "" : `（${event.code}）`}：${event.message}`,
            );
            scheduleSessionLogFlush();
            return;
          case "agent_warning":
            if (event.code?.startsWith("cancel-force")) actions.stopSteering();
            pushSystemItem(
              "warn",
              `${event.origin ?? "Agent"} 警告：${event.message}`,
            );
            scheduleSessionLogFlush();
            return;
          case "turn_started":
            if (event.userMessageId && get().isAgentRunning) {
              if (interruptedPrompt?.statistics)
                interruptedPrompt.statistics.userMessageId = event.userMessageId;
              const items = get().items.slice();
              for (let i = items.length - 1; i >= 0; i--) {
                const item = items[i]!;
                if (item.kind !== "user") continue;
                items[i] = { ...item, messageId: event.userMessageId };
                set({ items });
                break;
              }
            }
            // 本地轮次开始（协议层真实 pendingPrompts 状态）：任何驱动方
            // 一视同仁。已运行（sendPrompt 先到的双路径）幂等跳过；不落笔
            // 用户消息——调度文本由 agent 的 user_message_chunk 正常推送。
            // 与 beginTurn 的轮次标记同一语义（turnGeneration 递增、清待定
            // 配置），但不清 historyReplaySessionId：收养会话的历史回放标记
            // 必须常驻（调度方落笔的 user_message_chunk 要进消息流）。
            if (!get().isAgentRunning) {
              turnGeneration += 1;
              eventDrivenTurnGeneration = turnGeneration;
              set({ pendingModeId: null });
              set({
                isAgentRunning: true,
                turnState: "running",
                isAwaitingUser: false,
                turnError: null,
                lastStopReason: null,
              });
              noteActivity();
            }
            return;
          case "turn_ended":
            // 外部驱动的轮次由事件收尾；普通用户轮次由 prompt 响应收尾。
            // generation 校验也避免已解绑/恢复的旧轮次结束当前轮次。
            if (get().isAgentRunning && eventDrivenTurnGeneration === turnGeneration) {
              endTurn({
                stopReason: event.stopReason,
                ...(event.stopReason === null ? { errorMessage: "本轮请求失败：连接中断或响应缺失" } : {}),
              });
            }
            return;
          default:
            // usage / 扩展通知：聊天流不消费，诊断页（logStore）可见
            return;
        }
      },

      beginTurn: (text) => {
        beginTurn(text);
      },

      endTurn: (outcome) => {
        endTurn(outcome);
      },

      setSessionMeta: (meta) => {
        const patch: {
          modelLabel?: string | null;
          approvalMode?: { readonly id: string; readonly name: string } | null;
        } = {};
        if (meta.modelLabel !== undefined) {
          patch.modelLabel = meta.modelLabel;
        }
        if (meta.approvalMode !== undefined) {
          patch.approvalMode =
            meta.approvalMode === null
              ? null
              : {
                  id: meta.approvalMode.id,
                  name: meta.approvalMode.name ?? meta.approvalMode.id,
                };
        }
        set(patch);
      },

      setConnecting: (connecting) => {
        set({ isConnecting: connecting });
      },

      pushNotice: (level, text) => {
        pushSystemItem(level, text);
      },

      clearTurnError: () => {
        set({ turnError: null });
      },
      setLastError: (lastError) => set({ lastError }),

      retryLastPrompt: actions.retryLastPrompt,

      setAgentCrashed: (reason) => {
        set({ agentCrashed: reason === null ? null : { reason } });
        if (reason !== null) {
          actions.resetSteering();
          actions.resetModelSelection();
          receiptRevision++;
          activeBinding = null;
          set({ isBound: false });
          if (get().isAgentRunning)
            endTurn({ stopReason: null, errorMessage: reason });
        }
      },

      setSessions: (sessions, workspacePath) => {
        // 入口即套手动覆盖层：title = 手动 > 原生；原生名留在 nativeTitle
        const blended = sessions.map((entry) => ({
          ...entry,
          nativeTitle: entry.title,
          title: displayTitleOf(entry.id, entry.title, agentKey, workspacePath ?? ownerPath),
        }));
        set((state) => ({
          sessions: blended,
          // 带路径的回填同步进各项目的列表缓存（树的历史会话子节点数据源）
          ...(workspacePath === undefined
            ? {}
            : {
                sessionsByPath: {
                  ...state.sessionsByPath,
                  [workspacePath]: blended,
                },
              }),
          // 聚焦的会话不在新列表里时回落首项（无会话则回向导）
          activeSessionId:
            state.activeSessionId === null
              ? (blended[0]?.id ?? null)
              : blended.some((entry) => entry.id === state.activeSessionId)
                ? state.activeSessionId
                : (blended[0]?.id ?? null),
        }));
      },

      mergeSessionHistory: (mapping) => {
        set((state) => {
          const entries = Object.entries(mapping);
          if (entries.length === 0) {
            return {};
          }
          let changed = false;
          const next = { ...state.sessionsByPath };
          for (const [path, sessions] of entries) {
            if (sessions.length === 0) {
              continue;
            }
            // 已有条目（session/list 回填过，或上一次已补充）一律不动
            if (next[path] !== undefined) {
              continue;
            }
            // 磁盘兜底列表同样套手动覆盖层（手动改过名的旧会话树里也该显示手动名）
            next[path] = sessions.map((entry) => ({
              ...entry,
              nativeTitle: entry.title,
              title: displayTitleOf(entry.id, entry.title, agentKey, path),
            }));
            changed = true;
          }
          return changed ? { sessionsByPath: next } : {};
        });
      },

      openSession: (id) => {
        if (!get().sessions.some((entry) => entry.id === id)) {
          return;
        }
        set({ activeSessionId: id });
        logger.debug("会话已聚焦", { id });
      },

      beginOpenSession: (id) => {
        set({ openingSessionId: id });
      },

      endOpenSession: (id) => {
        if (get().openingSessionId === id) {
          set({ openingSessionId: null });
        }
      },

      dismissSession: () => {
        set({ activeSessionId: null });
      },

      sendPrompt: actions.sendPrompt,
      setHandoff: (handoff) => {
        set({ handoff });
        if (handoff === null && !get().isAgentRunning && get().queuedPrompts.length > 0)
          drainNextQueued();
      },
      steerPrompt: actions.steerPrompt,
      stopSteering: actions.stopSteering,

      setSessionModes: (modes, currentModeId) => {
        set({
          availableModes: modes,
          ...(currentModeId
            ? {
                approvalMode: {
                  id: currentModeId,
                  name:
                    modes.find((mode) => mode.id === currentModeId)?.name ??
                    currentModeId,
                },
              }
            : {}),
        });
      },
      switchMode: actions.switchMode,

      setSessionModels: (models, currentModelId) => {
        set({ availableModels: models, currentModelId });
        if (activeBinding?.usageScope) rememberUsageModels(activeBinding.usageScope, models);
      },

      switchModel: actions.switchModel,

      setSessionConfig: (configOptions) => {
        set({ thoughtLevel: configThoughtLevel(configOptions) });
      },
      switchThoughtLevel: actions.switchThoughtLevel,

      enqueuePrompt: actions.enqueuePrompt,

      retryQueueSave: () => { if (retryQueueRead) void retryQueueRead(); else persistQueue(); },
      resumeQueue: actions.resumeQueue,
      setDirectSteering: actions.setDirectSteering,

      clearQueue: actions.clearQueue,

      removeQueuedPrompt: actions.removeQueuedPrompt,
      removeQueuedPromptById: actions.removeQueuedPromptById,
      moveQueuedPrompt: actions.moveQueuedPrompt,
      promoteQueuedPrompt: actions.promoteQueuedPrompt,

      requestCancel: actions.requestCancel,

      clear: () => {
        receiptRevision++;
        editorRecords = [];
        replayTasksForLabels = undefined;
        toolOrder = 0;
        dropPendingChunks();
        messageParts.clear();
        actions.resetSteering();
        taskHistory.reset();
        set({
          performanceTotals: undefined,
          historyPreview: undefined,
          taskSnapshot: undefined,
        });
        interruptedPrompt = null;
        cancelledByUser = false;
        queueWasPaused = false;
        get().queuedPrompts.forEach((prompt) =>
          settleAnnotation(queuedText(prompt), true),
        );
        turnGeneration += 1;
        actions.resetModelSelection();
        set({ pendingModeId: null });
        stopIdleTimer();
        historyReplaySessionId = null;
        replayUsage.clear();
        replayCursors = undefined;
        openReplayUser = null;
        // 会话清空时流式落笔锚点一并复位，否则后续 chunk 会拼到已消失的条目上
        openAssistantId = null;
        openAssistantMessageId = undefined;
        openThoughtId = null;
        // 取消挂起的节流落盘：clear 后条目为空，此时落盘会用空快照覆盖历史
        if (logFlushTimer !== null) {
          clearTimeout(logFlushTimer);
          logFlushTimer = null;
        }
        set({
          items: [],
          forkCursors: undefined,
          handoff: null,
          queuedPrompts: [],
          queuePaused: false,
          firstPromptPending: false,
          isAgentRunning: false,
          turnState: "idle",
          isWaitingForActivity: false,
          isAwaitingUser: false,
          turnError: null,
          lastStopReason: null,
          lastError: null,
          openingSessionId: null,
        });
      },

      restoreItems: (items, preserveQueue = false, replay, tasks, history) => {
        receiptRevision++;
        // Offline previews contain only recent turns. Preserve older sent
        // selections exclusively in the snapshot they were read from.
        if (history && history.scope === logTargetPath) editorRecords = history.records;
        replayTasksForLabels = replay?.preview.taskSnapshot ? createTaskHistory() : undefined;
        toolOrder = items.reduce((max, item) =>
          item.kind === "tool" ? Math.max(max, item.updateOrder ?? 0) : max, 0);
        const taskSnapshot = replay?.preview.taskSnapshot ?? tasks;
        taskHistory.reset(taskSnapshot, !!replay);
        dropPendingChunks();
        messageParts.clear();
        actions.resetSteering();
        interruptedPrompt = null;
        cancelledByUser = false;
        queueWasPaused = false;
        if (!preserveQueue)
          get().queuedPrompts.forEach((prompt) =>
            settleAnnotation(queuedText(prompt), true),
          );
        turnGeneration += 1;
        actions.resetModelSelection();
        set({ pendingModeId: null });
        stopIdleTimer();
        historyReplaySessionId = replay?.sessionId ?? null;
        replayUsage.clear();
        replayCursors = undefined;
        openReplayUser = null;
        openAssistantId = null;
        openAssistantMessageId = undefined;
        openThoughtId = null;
        set({
          items: snapshotItems(items),
          taskSnapshot,
          performanceTotals: undefined,
          historyPreview: replay?.preview,
          forkCursors: undefined,
          ...(preserveQueue ? {} : { queuedPrompts: [], queuePaused: false }),
          isAgentRunning: false,
          turnState: "idle",
          isWaitingForActivity: false,
          isAwaitingUser: false,
          turnError: null,
          lastStopReason: null,
        });
      },

      restoreSessionLog: (workspacePath) => {
        if (agentKey !== undefined)
          workspacePath = JSON.stringify([agentKey, workspacePath]);
        // 会话条目即将整体替换：旧会话的未提交流式缓冲一并丢弃
        dropPendingChunks();
        let totals: PerformanceTotals | undefined;
        let tasks: TaskSnapshot | undefined;
        let retained: readonly EditorRecord[] = [];
        const onTotals: SnapshotReader = (value, snapshot, references) => {
          totals = value;
          tasks = snapshot;
          retained = references ?? [];
        };
        const restore = (restored: SessionItem[]) => {
          if (!restored.length) return;
          if (logTargetPath === workspacePath) editorRecords = retained;
          get().restoreItems(restored, true, undefined, tasks);
          set({ performanceTotals: totals });
          logger.info("已灌回本地消息快照", { workspacePath, count: restored.length });
        };
        if (nativeSnapshots.available()) {
          const scope = workspacePath;
          const currentItems = get().items;
          const revision = streamRevision;
          return Promise.resolve(snapshotWrite).then(() => readPersistedSessionLog(scope, logger, onTotals)).then((restored) => {
              if (logTargetPath === scope && get().items === currentItems && streamRevision === revision) restore(restored);
            });
        }
        restore(readSessionLog(workspacePath, logger, onTotals));
      },

      setSessionLogTarget: (workspacePath, draftPath) => {
        if (workspacePath !== null && agentKey !== undefined)
          workspacePath = JSON.stringify([agentKey, workspacePath]);
        const scope = workspacePath ?? (draftPath === undefined
          ? null
          : JSON.stringify([agentKey, draftPath, "draft"]));
        if (workspacePath === logTargetPath && scope === queueTargetPath) return;
        receiptRevision++;
        // 切换前以旧目标收口落盘（flushSessionLogNow 读的是旧目标）
        flushSessionLogNow();
        const previousTarget = logTargetPath;
        const previousQueueTarget = queueTargetPath;
        queueTargetPath = scope;
        logTargetPath = workspacePath;
        editorRecords = [];
        lastCheckpoint = undefined;
        retryQueueRead = undefined;
        const mergeQueue = (restored: readonly QueuedPrompt[]) => {
          const incoming = previousTarget === null ? get().queuedPrompts : [];
          const ids = new Set(incoming.flatMap((item) => typeof item === "string" ? [] : [item.id]));
          set({
            queueStorageScope: scope,
            queueSaveError: null,
            queuedPrompts: [...restored.filter((item) => typeof item === "string" || !ids.has(item.id)), ...incoming],
            queuePaused: restored.length > 0 || get().queuePaused,
          });
          if (!incoming.length || !scope) return;
          persistQueue();
          if (previousTarget !== null || !previousQueueTarget) return;
          return queueWrites.then(async () => {
            if (queueTargetPath === scope && !get().queueSaveError) {
              try {
                await writePromptQueue(previousQueueTarget, []);
              } catch (error) {
                logger.warn("清理已迁移的新会话草稿失败", { reason: String(error) });
              }
            }
          });
        };
        if (scope !== null && nativeSnapshots.available()) {
          set({ queueStorageScope: null, queueSaveError: null,
            ...(previousTarget === null ? {} : { queuedPrompts: [], queuePaused: false }) });
          const load = async () => {
            try {
              await queueWrites;
              const restored = await readPersistedPromptQueue(scope);
              if (queueTargetPath !== scope) return;
              retryQueueRead = undefined;
              await mergeQueue(restored);
            } catch (error) {
              if (queueTargetPath !== scope) return;
              set({ queueSaveError: "待发送队列读取失败：" + String(error) });
            }
          };
          retryQueueRead = load;
          return load();
        }
        if (scope !== null) return mergeQueue(readPromptQueue(scope));
        set({ queueStorageScope: null });
      },

      flushSessionLog: () => {
        flushSessionLogNow();
        if (nativeSnapshots.available()) return Promise.all([snapshotWrite, queueWrites]).then(() => {});
      },
    };
  });
  function persistQueue() {
    const { queueStorageScope, queuedPrompts } =
      store.getState();
    if (!queueStorageScope) return;
    const finish = (error: string | null) => {
      const current = store.getState();
      if (current.queueStorageScope === queueStorageScope && current.queueSaveError !== error)
        store.setState({ queueSaveError: error });
    };
    const message = (error: unknown) => "待发送消息未保存，关闭后可能丢失：" + String(error);
    if (nativeSnapshots.available()) {
      queueWrites = queueWrites.then(async () => {
        try {
          await writePromptQueue(queueStorageScope, queuedPrompts);
          finish(null);
        } catch (error) {
          finish(message(error));
        }
      });
    } else {
      try {
        void writePromptQueue(queueStorageScope, queuedPrompts);
        finish(null);
      } catch (error) {
        finish(message(error));
      }
    }
  }
  store.subscribe((state, previous) => {
    if (state.activeSessionId !== previous.activeSessionId) receiptRevision++;
    if (state.recovery.state !== previous.recovery.state &&
      (state.recovery.state === "failed" || state.recovery.state === "stopped")) state.stopSteering();
    if (state.steerPhase && (state.operationsBlocked || state.isConnecting || state.isAwaitingUser ||
      (state.steerPhase !== "preparing" && (state.activeSessionId !== previous.activeSessionId || state.queueStorageScope !== previous.queueStorageScope)))) state.stopSteering();
    if (
      !state.queueStorageScope ||
      state.queueStorageScope !== previous.queueStorageScope ||
      state.queuedPrompts === previous.queuedPrompts
    )
      return;
    persistQueue();
  });
  return store;
};

// 文本提交复用时间线布局，结构变更产生的新数组自然开始新的投影。
const timelineItems = new WeakMap<readonly SessionItem[], readonly SessionItem[]>();

export function timelineItemsOf(state: SessionStoreState): readonly SessionItem[] {
  return timelineItems.get(state.items) ?? state.items;
}

export type SessionStore = ReturnType<typeof createSessionStore>;

export async function flushSavedSessionLog(store: Pick<SessionStore, "getState">): Promise<void> {
  await store.getState().flushSessionLog();
  const error = store.getState().cacheSaveError;
  if (error) throw new Error(error);
}

// ---------------------------------------------------------------------------
// 协议会话挂接（真实通路的一行式组装）
// ---------------------------------------------------------------------------

/**
 * 把 SessionPort 挂接到会话视图 store：事件流接 handleEvent，下行通道
 * （prompt / cancel）绑定为 session 的协议方法。返回解挂函数。
 *
 * 每条 ACP 连接绑定自己的 store；切换视图不会解除后台连接的事件订阅。
 */
export function attachSession(
  acp: SessionPort,
  store: StoreApi<SessionStoreState>,
  logger = createLogger("session"),
  promptUsageBasis?: "prompt-total",
  usageScope?: UsageScope,
  imageOnlyPromptFallback?: boolean,
  supportsSteer = false,
  steerAgentId?: string,
  beforeUserPromptDispatch?: (sessionId: string) => Promise<void>,
): () => void {
  const channel = sessionDomains(acp);
  let previousModels = acp.models;
  const offModels = channel.model.observe(() => {
    const status = channel.model.status;
    if (store.getState().modelCatalogState !== status)
      store.setState({ modelCatalogState: status });
    if (previousModels === acp.models || !acp.models) return;
    previousModels = acp.models;
    store.getState().setSessionModels(acp.models.availableModels, acp.models.currentModelId ?? null);
    if (store.getState().refreshedModels) store.setState({ refreshedModels: null });
  });
  const unsubscribe = channel.conversation.subscribe((event) => {
    store.getState().handleEvent(event);
  });
  store.setState({
    supportsFork: channel.session.canFork,
    modelCatalogState: channel.model.status,
    supportsForkCursor: channel.session.canForkCursor,
    requiresReplyCursor: channel.session.requiresReplyCursor,
  });
  store.getState().bindSession({
    steerAgentId,
    promptUsageBasis,
    usageScope,
    imageOnlyPromptFallback,
    ...channel.binding(supportsSteer),
    beforeUserPromptDispatch: () => {
      const sessionId = acp.sessionId ?? store.getState().activeSessionId;
      if (sessionId) void beforeUserPromptDispatch?.(sessionId);
    },
  });
  store
    .getState()
    .setSessionModes(acp.modes?.availableModes ?? [], acp.modes?.currentModeId);
  if (acp.modes)
    store.getState().setSessionMeta({
      approvalMode: {
        id: acp.modes.currentModeId,
        name:
          acp.modes.availableModes.find(
            (mode) => mode.id === acp.modes?.currentModeId,
          )?.name ?? acp.modes.currentModeId,
      },
    });
  // 会话建立时的模型清单与当前选中一并灌入（输入行切换器数据源）
  store
    .getState()
    .setSessionModels(
      acp.models?.availableModels ?? [],
      acp.models?.currentModelId ?? null,
    );
  store.getState().setSessionConfig(acp.configOptions ?? []);
  logger.info("会话视图已挂接 ACP 会话");
  return () => {
    offModels?.();
    unsubscribe();
    store.getState().bindSession(null);
  };
}
