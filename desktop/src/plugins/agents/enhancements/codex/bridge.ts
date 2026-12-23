import { HandlerSlot } from "../../../../shared/handlerSlot.ts";
import type {
  AcpTransport,
  TransportExit,
  TransportExitHandler,
  TransportLineHandler,
  TransportStderrHandler,
} from "../../../host/types.ts";
import type {
  AgentLaunch,
  AgentTransportContext,
} from "../../registry/adapterTypes.ts";
import { ACP_EPHEMERAL_META } from "../../../../contracts/acp/protocol.ts";
import { routeUpstreamRequest } from "./approvals.ts";
import {
  historyUpdates,
  mcpConfigOverride,
  planEntries,
  promptInput,
  toolCallUpdate,
} from "./items.ts";
import { asObj, asStr, type JsonObject, type JsonRpcId } from "./json.ts";
import { isCodexMode, modesPayload, policyForMode } from "./modes.ts";
import {
  EMPTY_CATALOG,
  availableModels,
  effortConfigOptions,
  effortFor,
  findModel,
  parseModelList,
  type CodexModelCatalog,
} from "./models.ts";

const DELTA_FLUSH_MS = 16;

interface ThreadState {
  /** codex 没给模型清单时为空：不指定模型，用 codex 自己的默认。 */
  model: string | undefined;
  modeId: string;
  /** 当前模型没有可选档位时为空：不指定推理强度。 */
  effort: string | undefined;
  activeTurnId: string | null;
  activePromptRpcId: JsonRpcId | null;
  cancelRequested: boolean;
  interruptedTurnId: string | null;
  /** 本轮启动、还没结束的命令。 */
  readonly runningCommands: Set<string>;
  /** 本轮各次模型调用的用量之和（codex 每次调用报一次 last）。 */
  turnUsage: TurnTokens | null;
}

interface TurnTokens {
  input: number;
  cached: number;
  output: number;
  total: number;
}

interface PendingUpstream {
  readonly onResult: (result: unknown) => void;
  readonly onError: (code: number, message: string, data?: unknown) => void;
}

/** 转给客户端的反向请求：客户端应答后由 answer 换算成 codex 要的应答。 */
interface PendingClientRequest {
  readonly upstreamId: JsonRpcId;
  readonly threadId: string;
  readonly answer: (result: unknown, error: unknown) => unknown;
}

interface DeltaBuffer {
  kind: "agent_message_chunk" | "agent_thought_chunk";
  text: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * 把 codex app-server 的原生协议翻译成标准 ACP 的管道：
 * - 对 AAW：收发标准 ACP JSON-RPC 行；
 * - 对 codex：一个常驻进程，多个 thread 复用；
 * - 流式文字和思考按 16ms 合并，工具调用与轮次结束前立即刷新；
 * - 记住每个 thread 正在跑的 turn，处理「刚发出就点停止」的竞态；进程退出时立即结束所有挂起请求。
 * 映射规则分在 modes / models / items / approvals 里，这里只管收发与会话状态。
 */
export class CodexBridgeTransport implements AcpTransport {
  private readonly raw: AcpTransport;
  private readonly lineSlot = new HandlerSlot<TransportLineHandler>();
  private readonly stderrSlot = new HandlerSlot<TransportStderrHandler>();
  private readonly exitSlot = new HandlerSlot<TransportExitHandler>();
  private reportedExit: TransportExit | null = null;
  private readonly earlyLines: string[] = [];
  private readonly earlyStderr: string[] = [];

  private nextUpstreamId = 1;
  private nextClientReqId = 1;
  private readonly pendingUpstream = new Map<JsonRpcId, PendingUpstream>();
  private readonly pendingClientRequests = new Map<
    JsonRpcId,
    PendingClientRequest
  >();
  /** 进行中的改文件条目要做的改动；codex 的改文件审批只带条目编号，弹窗里要给人看改了什么。 */
  private readonly fileChanges = new Map<string, unknown>();
  private readonly threads = new Map<string, ThreadState>();
  private readonly deltaBuffers = new Map<string, DeltaBuffer>();
  private readonly loggedMethods = new Set<string>();
  private catalog: CodexModelCatalog = EMPTY_CATALOG;

  constructor(raw: AcpTransport) {
    this.raw = raw;
    this.raw.onLine((line) => this.handleUpstreamLine(line));
    this.raw.onStderr((chunk) => this.emitStderr(chunk));
    this.raw.onExit((exit) => this.handleUpstreamExit(exit));
  }

  get processHandle(): number | undefined {
    return this.raw.processHandle;
  }

  get isClosed(): boolean {
    return this.raw.isClosed;
  }

  onLine(handler: TransportLineHandler): void {
    this.lineSlot.set(handler);
    for (const buffered of this.earlyLines.splice(0))
      this.lineSlot.emit(buffered);
  }

  onStderr(handler: TransportStderrHandler): void {
    this.stderrSlot.set(handler);
    for (const buffered of this.earlyStderr.splice(0))
      this.stderrSlot.emit(buffered);
  }

  onExit(handler: TransportExitHandler): void {
    this.exitSlot.set(handler);
    if (this.reportedExit) handler(this.reportedExit);
  }

  onFailure(handler: (reason: string) => void): void {
    this.raw.onFailure?.(handler);
  }

  close(graceMs?: number): Promise<TransportExit> {
    this.clearAllTimers();
    return this.raw.close(graceMs);
  }

  kill(): Promise<TransportExit> {
    this.clearAllTimers();
    return this.raw.kill();
  }

  dispose(): void | Promise<void> {
    this.rejectAllInFlight("Codex app-server 连接已释放");
    this.earlyLines.length = 0;
    this.earlyStderr.length = 0;
    return this.raw.dispose?.();
  }

  /** 收 AAW 发来的 ACP 消息，翻译成 codex app-server 的请求。 */
  writeLine(line: string): void {
    let msg: JsonObject;
    try {
      msg = asObj(JSON.parse(line));
    } catch {
      return;
    }

    // 客户端回复我们转过去的反向请求（如 session/request_permission）
    if (msg.method === undefined && msg.id !== undefined) {
      this.handleClientResponse(msg.id as JsonRpcId, msg.result, msg.error);
      return;
    }

    const method = asStr(msg.method);
    if (!method) return;
    const id = msg.id as JsonRpcId | undefined;
    const params = asObj(msg.params);

    if (method === "session/cancel") {
      this.handleSessionCancel(params);
      return;
    }
    if (id === undefined) return;
    switch (method) {
      case "initialize":
        return this.handleInitialize(id, params);
      case "session/new":
        return this.handleSessionNew(id, params);
      case "session/load":
        return this.handleSessionLoad(id, params);
      case "session/fork":
        return this.handleSessionFork(id, params);
      case "session/list":
        return this.handleSessionList(id, params);
      case "session/close":
        return this.handleSessionClose(id, params);
      case "session/set_mode":
        return this.handleSetMode(id, params);
      case "session/set_model":
        return this.handleSetModel(id, params);
      case "session/set_config_option":
        return this.handleSetConfigOption(id, params);
      case "session/prompt":
        return this.handleSessionPrompt(id, params);
      default:
        this.sendClientError(
          id,
          -32601,
          `Codex bridge 不支持的方法: ${method}`,
        );
    }
  }

  // ---------------------------------------------------------------- 收发基础

  private emitClientLine(payload: JsonObject): void {
    const line = JSON.stringify(payload);
    if (this.lineSlot.isSet) this.lineSlot.emit(line);
    else this.earlyLines.push(line);
  }

  private emitStderr(chunk: string): void {
    if (this.stderrSlot.isSet) this.stderrSlot.emit(chunk);
    else this.earlyStderr.push(chunk);
  }

  /** 翻译器没处理的 codex 消息记一次诊断日志（同一种只记一次），codex 升级改了协议时能查到。 */
  private logUnhandled(kind: string, method: string): void {
    const key = `${kind}:${method}`;
    if (this.loggedMethods.has(key)) return;
    this.loggedMethods.add(key);
    this.emitStderr(`[codex 翻译器未处理的${kind}] ${method}\n`);
  }

  private sendClientResult(id: JsonRpcId, result: unknown): void {
    this.emitClientLine({ jsonrpc: "2.0", id, result });
  }

  private sendClientError(
    id: JsonRpcId,
    code: number,
    message: string,
    data?: unknown,
  ): void {
    this.emitClientLine({
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  }

  private sendSessionUpdate(sessionId: string, update: JsonObject): void {
    this.emitClientLine({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  }

  private sendUpstreamRequest(
    method: string,
    params: JsonObject,
    onResult: (result: unknown) => void,
    onError: (code: number, message: string, data?: unknown) => void,
  ): void {
    const id = this.nextUpstreamId++;
    this.pendingUpstream.set(id, { onResult, onError });
    try {
      this.raw.writeLine(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      );
    } catch (error) {
      this.pendingUpstream.delete(id);
      onError(-32000, error instanceof Error ? error.message : String(error));
    }
  }

  private sendUpstreamNotification(method: string, params?: JsonObject): void {
    try {
      this.raw.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          method,
          ...(params ? { params } : {}),
        }),
      );
    } catch {
      /* 底层已关闭时忽略通知写入失败。 */
    }
  }

  private answerUpstream(
    upstreamId: JsonRpcId,
    result: unknown,
    error?: { code: number; message: string },
  ): void {
    try {
      this.raw.writeLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: upstreamId,
          ...(error ? { error } : { result }),
        }),
      );
    } catch {
      /* 底层已关闭时无从应答。 */
    }
  }

  private forwardError(acpId: JsonRpcId) {
    return (code: number, message: string, data?: unknown) =>
      this.sendClientError(acpId, code, message, data);
  }

  // ---------------------------------------------------------------- 会话状态

  private ensureThreadState(sessionId: string, model?: string): ThreadState {
    let state = this.threads.get(sessionId);
    if (!state) {
      const initial = model ?? this.catalog.defaultModel;
      state = {
        model: initial,
        modeId: "default",
        effort: effortFor(findModel(this.catalog, initial), undefined),
        activeTurnId: null,
        activePromptRpcId: null,
        cancelRequested: false,
        interruptedTurnId: null,
        runningCommands: new Set(),
        turnUsage: null,
      };
      this.threads.set(sessionId, state);
    } else if (model) {
      this.applyModel(state, model);
    }
    return state;
  }

  private applyModel(state: ThreadState, model: string): void {
    state.model = model;
    state.effort = effortFor(findModel(this.catalog, model), state.effort);
  }

  private configOptions(state: ThreadState) {
    return effortConfigOptions(
      findModel(this.catalog, state.model),
      state.effort,
    );
  }

  private buildSessionResponse(
    state: ThreadState,
    sessionId?: string,
  ): JsonObject {
    const listed = availableModels(this.catalog);
    const models =
      listed.length > 0
        ? listed
        : state.model
          ? [{ modelId: state.model, name: state.model }]
          : [];
    return {
      ...(sessionId ? { sessionId } : {}),
      ...(state.model && models.length > 0
        ? { models: { currentModelId: state.model, availableModels: models } }
        : {}),
      modes: modesPayload(state.modeId),
      configOptions: this.configOptions(state),
    };
  }

  private resetTurn(state: ThreadState): void {
    state.activePromptRpcId = null;
    state.activeTurnId = null;
    state.cancelRequested = false;
    state.interruptedTurnId = null;
    state.runningCommands.clear();
  }

  // ---------------------------------------------------------------- AAW → codex

  private handleInitialize(acpId: JsonRpcId, params: JsonObject): void {
    const clientInfo = asObj(params.clientInfo);
    this.sendUpstreamRequest(
      "initialize",
      {
        clientInfo: {
          name: asStr(clientInfo.name) ?? "aaw-desktop",
          version: asStr(clientInfo.version) ?? "0.1.0",
        },
        capabilities: { experimentalApi: true },
      },
      (initResult) => {
        this.sendUpstreamNotification("initialized");
        const initObj = asObj(initResult);
        const version =
          asStr(asObj(initObj.serverInfo).version) ??
          asStr(initObj.userAgent) ??
          "app-server";
        const respond = () =>
          this.sendClientResult(acpId, {
            protocolVersion: 1,
            agentInfo: { name: "Codex", version },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, embeddedContext: true },
              mcpCapabilities: { stdio: true, http: true },
              sessionCapabilities: { close: {}, list: {}, fork: {} },
            },
          });
        // 模型清单拿不到时不阻塞初始化：不指定模型，用 codex 自己的默认。
        this.sendUpstreamRequest(
          "model/list",
          {},
          (models) => {
            this.catalog = parseModelList(models);
            respond();
          },
          respond,
        );
      },
      this.forwardError(acpId),
    );
  }

  private handleSessionNew(acpId: JsonRpcId, params: JsonObject): void {
    const cwd = asStr(params.cwd);
    const policy = policyForMode("default");
    const mcpConfig = mcpConfigOverride(params.mcpServers);
    const model = this.catalog.defaultModel;
    this.sendUpstreamRequest(
      "thread/start",
      {
        ...(cwd ? { cwd } : {}),
        ...(model ? { model } : {}),
        approvalPolicy: policy.approvalPolicy,
        sandbox: policy.sandbox,
        ...(mcpConfig ? { config: mcpConfig } : {}),
      },
      (res) => {
        const obj = asObj(res);
        const threadId = asStr(asObj(obj.thread).id) ?? asStr(obj.threadId);
        if (!threadId) {
          this.sendClientError(
            acpId,
            -32000,
            "Codex thread/start 未返回 threadId",
          );
          return;
        }
        const state = this.ensureThreadState(
          threadId,
          asStr(obj.model) ?? model,
        );
        this.sendClientResult(
          acpId,
          this.buildSessionResponse(state, threadId),
        );
      },
      this.forwardError(acpId),
    );
  }

  private handleSessionLoad(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    if (!sessionId) {
      this.sendClientError(acpId, -32602, "缺少 sessionId");
      return;
    }
    const cwd = asStr(params.cwd);
    const mcpConfig = mcpConfigOverride(params.mcpServers);
    this.sendUpstreamRequest(
      "thread/resume",
      {
        threadId: sessionId,
        ...(cwd ? { cwd } : {}),
        ...(mcpConfig ? { config: mcpConfig } : {}),
      },
      (res) => {
        const obj = asObj(res);
        const state = this.ensureThreadState(sessionId, asStr(obj.model));
        for (const update of historyUpdates(asObj(obj.thread)))
          this.sendSessionUpdate(sessionId, update);
        this.sendClientResult(acpId, this.buildSessionResponse(state));
      },
      this.forwardError(acpId),
    );
  }

  private handleSessionFork(acpId: JsonRpcId, params: JsonObject): void {
    const sourceId = asStr(params.sessionId);
    if (!sourceId) {
      this.sendClientError(acpId, -32602, "缺少源 sessionId");
      return;
    }
    const cwd = asStr(params.cwd);
    const mcpConfig = mcpConfigOverride(params.mcpServers);
    const sourceState = this.threads.get(sourceId);
    // 只读咨询的副本用完即弃：不写进用户的 Codex 历史。
    const ephemeral = asObj(params._meta)[ACP_EPHEMERAL_META] === true;
    this.sendUpstreamRequest(
      "thread/fork",
      {
        threadId: sourceId,
        ...(cwd ? { cwd } : {}),
        ...(mcpConfig ? { config: mcpConfig } : {}),
        // codex 要求不落盘的分支不在应答里回传历史；翻译器本来也不用分支应答里的历史。
        ...(ephemeral ? { ephemeral: true, excludeTurns: true } : {}),
      },
      (res) => {
        const obj = asObj(res);
        const newId = asStr(asObj(obj.thread).id) ?? asStr(obj.threadId);
        if (!newId) {
          this.sendClientError(
            acpId,
            -32000,
            "Codex thread/fork 未返回新 threadId",
          );
          return;
        }
        const state = this.ensureThreadState(
          newId,
          asStr(obj.model) ?? sourceState?.model,
        );
        if (sourceState) {
          state.modeId = sourceState.modeId;
          state.effort = effortFor(
            findModel(this.catalog, state.model),
            sourceState.effort,
          );
        }
        this.sendClientResult(acpId, this.buildSessionResponse(state, newId));
      },
      this.forwardError(acpId),
    );
  }

  private handleSessionList(acpId: JsonRpcId, params: JsonObject): void {
    const cwd = asStr(params.cwd);
    const cursor = asStr(params.cursor);
    this.sendUpstreamRequest(
      "thread/list",
      { ...(cwd ? { cwd } : {}), ...(cursor ? { cursor } : {}) },
      (res) => {
        const obj = asObj(res);
        const sessions = (Array.isArray(obj.data) ? obj.data : []).flatMap(
          (item) => {
            const t = asObj(item);
            const id = asStr(t.id);
            if (!id) return [];
            return [
              {
                sessionId: id,
                cwd: asStr(t.cwd) ?? cwd ?? "",
                title: asStr(t.preview) ?? asStr(t.title) ?? "Codex 会话",
                updatedAt:
                  typeof t.updatedAt === "number"
                    ? new Date(t.updatedAt * 1000).toISOString()
                    : asStr(t.updatedAt),
              },
            ];
          },
        );
        const nextCursor = asStr(obj.nextCursor);
        this.sendClientResult(acpId, {
          sessions,
          ...(nextCursor ? { nextCursor } : {}),
        });
      },
      this.forwardError(acpId),
    );
  }

  private pruneApprovalsForThread(threadId: string): void {
    for (const [clientReqId, pending] of this.pendingClientRequests) {
      if (pending.threadId === threadId)
        this.pendingClientRequests.delete(clientReqId);
    }
  }

  private handleSessionClose(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    if (!sessionId) {
      this.sendClientResult(acpId, {});
      return;
    }
    this.flushDelta(sessionId);
    this.pruneApprovalsForThread(sessionId);
    this.threads.delete(sessionId);
    // 只从内存卸载会话；不调 thread/archive，免得把会话移出用户的历史列表。
    this.sendUpstreamRequest(
      "thread/unsubscribe",
      { threadId: sessionId },
      () => this.sendClientResult(acpId, {}),
      () => this.sendClientResult(acpId, {}),
    );
  }

  private handleSetMode(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    const modeId = asStr(params.modeId);
    if (!sessionId || !modeId) {
      this.sendClientError(acpId, -32602, "缺少 sessionId 或 modeId");
      return;
    }
    if (!isCodexMode(modeId)) {
      this.sendClientError(acpId, -32602, `不支持的 Codex 模式: ${modeId}`);
      return;
    }
    this.ensureThreadState(sessionId).modeId = modeId;
    this.sendSessionUpdate(sessionId, {
      sessionUpdate: "current_mode_update",
      currentModeId: modeId,
    });
    this.sendClientResult(acpId, {});
  }

  /** 换模型后推理强度的可选档位跟着变：新模型不支持原档位时改用它的默认档位。 */
  private handleSetModel(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    const modelId = asStr(params.modelId);
    if (!sessionId || !modelId) {
      this.sendClientError(acpId, -32602, "缺少 sessionId 或 modelId");
      return;
    }
    const state = this.ensureThreadState(sessionId);
    this.applyModel(state, modelId);
    this.sendSessionUpdate(sessionId, {
      sessionUpdate: "config_option_update",
      configOptions: this.configOptions(state),
    });
    this.sendClientResult(acpId, {});
  }

  private handleSetConfigOption(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    const configId = asStr(params.configId);
    const value = asStr(params.value);
    if (!sessionId || !configId || !value) {
      this.sendClientError(acpId, -32602, "缺少配置参数");
      return;
    }
    if (configId !== "reasoning_effort") {
      this.sendClientError(acpId, -32602, `不支持的 Codex 配置项: ${configId}`);
      return;
    }
    const state = this.ensureThreadState(sessionId);
    const model = findModel(this.catalog, state.model);
    if (!model?.efforts.some((effort) => effort.value === value)) {
      this.sendClientError(
        acpId,
        -32602,
        `当前模型不支持这个推理强度: ${value}`,
      );
      return;
    }
    state.effort = value;
    const configOptions = this.configOptions(state);
    this.sendSessionUpdate(sessionId, {
      sessionUpdate: "config_option_update",
      configOptions,
    });
    this.sendClientResult(acpId, { configOptions });
  }

  private handleSessionPrompt(acpId: JsonRpcId, params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    if (!sessionId) {
      this.sendClientError(acpId, -32602, "缺少 sessionId");
      return;
    }
    const state = this.ensureThreadState(sessionId);
    if (state.activePromptRpcId !== null) {
      this.sendClientError(acpId, -32000, "当前 Codex 会话已有进行中的回合");
      return;
    }
    this.resetTurn(state);
    state.activePromptRpcId = acpId;
    state.turnUsage = null;

    const policy = policyForMode(state.modeId);
    this.sendUpstreamRequest(
      "turn/start",
      {
        threadId: sessionId,
        input: promptInput(params.prompt),
        ...(state.model ? { model: state.model } : {}),
        ...(state.effort ? { effort: state.effort } : {}),
        approvalPolicy: policy.approvalPolicy,
        sandboxPolicy: { type: policy.sandboxPolicyType },
      },
      (res) => {
        const obj = asObj(res);
        const turnId = asStr(asObj(obj.turn).id) ?? asStr(obj.turnId);
        if (!turnId) return;
        state.activeTurnId = turnId;
        // turn/start 返回前用户已点停止：拿到 turnId 立刻中断（最多发一次）。
        if (state.cancelRequested) this.sendInterrupt(sessionId, turnId);
      },
      (code, message, data) => {
        if (state.activePromptRpcId === acpId) this.resetTurn(state);
        this.sendClientError(acpId, code, message, data);
      },
    );
  }

  private handleSessionCancel(params: JsonObject): void {
    const sessionId = asStr(params.sessionId);
    const state = sessionId ? this.threads.get(sessionId) : undefined;
    if (!sessionId || !state) return;
    state.cancelRequested = true;
    if (state.activeTurnId) this.sendInterrupt(sessionId, state.activeTurnId);
  }

  private sendInterrupt(threadId: string, turnId: string): void {
    const state = this.threads.get(threadId);
    // 中断后这一轮马上收尾，先记下还在跑的命令。
    const commands = new Set(state?.runningCommands);
    if (state) {
      if (state.interruptedTurnId === turnId) return;
      state.cancelRequested = false;
      state.interruptedTurnId = turnId;
    }
    this.sendUpstreamRequest(
      "turn/interrupt",
      { threadId, turnId },
      () => { if (commands.size) this.terminateCommands(threadId, commands); },
      () => {},
    );
  }

  /** codex 中断一轮时不结束它启动的命令。只结束这一轮的，之前轮次留着的服务不动。 */
  private terminateCommands(threadId: string, commands: ReadonlySet<string>, cursor?: string): void {
    this.sendUpstreamRequest(
      "thread/backgroundTerminals/list",
      { threadId, ...(cursor ? { cursor } : {}) },
      (result) => {
        const { data, nextCursor } = asObj(result);
        for (const item of Array.isArray(data) ? data.map(asObj) : []) {
          const processId = asStr(item.processId);
          if (processId && commands.has(asStr(item.itemId) ?? ""))
            this.sendUpstreamRequest("thread/backgroundTerminals/terminate", { threadId, processId }, () => {}, () => {});
        }
        const next = asStr(nextCursor);
        if (next) this.terminateCommands(threadId, commands, next);
      },
      // 旧版 codex 没有这个接口，它自己处理命令的去留。
      () => {},
    );
  }

  // ---------------------------------------------------------------- codex → AAW

  private handleUpstreamLine(line: string): void {
    const trimmed = line.startsWith("﻿") ? line.slice(1).trim() : line.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith("{")) {
      this.emitStderr(`[codex stdout-noise] ${line}\n`);
      return;
    }
    let msg: JsonObject;
    try {
      msg = asObj(JSON.parse(trimmed));
    } catch {
      this.emitStderr(`[codex invalid-json] ${line}\n`);
      return;
    }

    // 我们发给 codex 的请求的应答
    if (msg.method === undefined && msg.id !== undefined) {
      const pending = this.pendingUpstream.get(msg.id as JsonRpcId);
      if (!pending) return;
      this.pendingUpstream.delete(msg.id as JsonRpcId);
      if (msg.error !== undefined) {
        const err = asObj(msg.error);
        pending.onError(
          typeof err.code === "number" ? err.code : -32000,
          asStr(err.message) ?? "Codex app-server 返回错误",
          err.data,
        );
      } else {
        pending.onResult(msg.result);
      }
      return;
    }

    const method = asStr(msg.method);
    if (!method) return;
    const params = asObj(msg.params);
    if (msg.id !== undefined)
      this.handleUpstreamRequest(msg.id as JsonRpcId, method, params);
    else this.handleUpstreamNotification(method, params);
  }

  private handleUpstreamRequest(
    upstreamId: JsonRpcId,
    method: string,
    params: JsonObject,
  ): void {
    const threadId = asStr(params.threadId) ?? "";
    this.flushDelta(threadId);
    const route = routeUpstreamRequest(
      upstreamId,
      method,
      params,
      this.fileChanges.get(asStr(params.itemId) ?? ""),
    );
    if (route.kind === "unsupported") {
      // 不认识的请求一律拒绝，绝不当成同意。
      this.logUnhandled("请求", method);
      this.answerUpstream(upstreamId, undefined, {
        code: -32601,
        message: `Unsupported request: ${method}`,
      });
      return;
    }
    if (route.kind === "reply") {
      this.answerUpstream(upstreamId, route.result);
      return;
    }
    const clientReqId = `codex-${route.kind === "permission" ? "perm" : "form"}-${this.nextClientReqId++}`;
    this.pendingClientRequests.set(clientReqId, {
      upstreamId,
      threadId,
      answer: route.answer,
    });
    this.emitClientLine({
      jsonrpc: "2.0",
      id: clientReqId,
      method:
        route.kind === "permission"
          ? "session/request_permission"
          : "elicitation/create",
      params: route.params,
    });
  }

  private handleClientResponse(
    clientReqId: JsonRpcId,
    result: unknown,
    error: unknown,
  ): void {
    const pending = this.pendingClientRequests.get(clientReqId);
    if (!pending) return;
    this.pendingClientRequests.delete(clientReqId);
    this.answerUpstream(pending.upstreamId, pending.answer(result, error));
  }

  private handleUpstreamNotification(method: string, params: JsonObject): void {
    const threadId = asStr(params.threadId) ?? "";
    if (!threadId) return;

    switch (method) {
      case "turn/started": {
        const state = this.threads.get(threadId);
        const turnId = asStr(asObj(params.turn).id) ?? asStr(params.turnId);
        if (state && turnId) {
          state.activeTurnId = turnId;
          if (state.cancelRequested) this.sendInterrupt(threadId, turnId);
        }
        return;
      }
      case "item/agentMessage/delta":
        if (typeof params.delta === "string" && params.delta)
          this.queueDelta(threadId, "agent_message_chunk", params.delta);
        return;
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        if (typeof params.delta === "string" && params.delta)
          this.queueDelta(threadId, "agent_thought_chunk", params.delta);
        return;
      case "item/commandExecution/outputDelta":
      case "item/fileChange/outputDelta":
        if (typeof params.delta === "string" && params.delta)
          this.sendSessionUpdate(threadId, {
            sessionUpdate: "tool_call_update",
            toolCallId: asStr(params.itemId) ?? "tool",
            status: "in_progress",
            content: [
              {
                type: "content",
                content: { type: "text", text: params.delta },
              },
            ],
          });
        return;
      case "item/started":
      case "item/completed": {
        this.flushDelta(threadId);
        const item = asObj(params.item);
        const itemId = asStr(item.id);
        if (itemId && item.type === "fileChange") {
          if (method === "item/started")
            this.fileChanges.set(itemId, item.changes);
          else this.fileChanges.delete(itemId);
        }
        if (itemId && item.type === "commandExecution") {
          const commands = this.threads.get(threadId)?.runningCommands;
          if (method === "item/started") commands?.add(itemId);
          else commands?.delete(itemId);
        }
        const update = toolCallUpdate(
          item,
          method === "item/started" ? "started" : "completed",
        );
        if (update) this.sendSessionUpdate(threadId, update);
        return;
      }
      case "turn/plan/updated":
        this.flushDelta(threadId);
        this.sendSessionUpdate(threadId, {
          sessionUpdate: "plan",
          entries: planEntries(params.plan),
        });
        return;
      case "mcpServer/startupStatus/updated":
        // 启动中、已就绪不用管；启动失败记进诊断日志，工具不可用时能查到原因。
        if (params.status === "failed")
          this.emitStderr(
            `[codex] MCP 服务 ${asStr(params.name) ?? "?"} 启动失败：${asStr(params.error) ?? asStr(params.failureReason) ?? "未知原因"}\n`,
          );
        return;
      case "thread/tokenUsage/updated":
        this.handleTokenUsage(threadId, asObj(params.tokenUsage));
        return;
      case "turn/completed":
        this.handleTurnCompleted(threadId, asObj(params.turn));
        return;
      // 实测 codex 一轮对话里会发、翻译器用不上的状态通知：设置和状态变化由翻译器自己记着，
      // 审批由翻译器应答，审核元数据不展示。
      case "thread/settings/updated":
      case "thread/status/changed":
      case "thread/readState/changed":
      case "turn/moderationMetadata":
      case "serverRequest/resolved":
        return;
      default:
        this.logUnhandled("通知", method);
    }
  }

  private handleTokenUsage(threadId: string, usage: JsonObject): void {
    const total = asObj(usage.last ?? usage.total);
    const last = asObj(usage.last);
    const state = this.threads.get(threadId);
    if (
      state &&
      state.activePromptRpcId !== null &&
      typeof last.outputTokens === "number"
    ) {
      const num = (value: unknown) => (typeof value === "number" ? value : 0);
      const sum = state.turnUsage ?? {
        input: 0,
        cached: 0,
        output: 0,
        total: 0,
      };
      sum.input += num(last.inputTokens);
      sum.cached += num(last.cachedInputTokens);
      sum.output += num(last.outputTokens);
      sum.total += num(last.totalTokens);
      state.turnUsage = sum;
    }
    const used =
      typeof total.totalTokens === "number" ? total.totalTokens : null;
    const size =
      typeof usage.modelContextWindow === "number"
        ? usage.modelContextWindow
        : null;
    if (used !== null || size !== null)
      this.sendSessionUpdate(threadId, {
        sessionUpdate: "usage_update",
        used,
        size,
      });
  }

  private handleTurnCompleted(threadId: string, turn: JsonObject): void {
    this.flushDelta(threadId);
    this.pruneApprovalsForThread(threadId);
    const state = this.threads.get(threadId);
    if (!state || state.activePromptRpcId === null) return;
    const rpcId = state.activePromptRpcId;
    const status = asStr(turn.status);
    this.resetTurn(state);
    if (status === "failed") {
      this.sendClientError(
        rpcId,
        -32000,
        asStr(asObj(turn.error).message) ?? "Codex 轮次执行失败",
      );
      return;
    }
    const used = state.turnUsage;
    state.turnUsage = null;
    this.sendClientResult(rpcId, {
      stopReason: status === "interrupted" ? "cancelled" : "end_turn",
      ...(used
        ? {
            usage: {
              // codex 的 inputTokens 含缓存命中，ACP 口径分开报。
              inputTokens: Math.max(0, used.input - used.cached),
              cachedReadTokens: used.cached,
              outputTokens: used.output,
              totalTokens: used.total,
            },
          }
        : {}),
    });
  }

  // ---------------------------------------------------------------- 流式合并与收尾

  private queueDelta(
    sessionId: string,
    kind: DeltaBuffer["kind"],
    delta: string,
  ): void {
    const existing = this.deltaBuffers.get(sessionId);
    if (existing && existing.kind !== kind) this.flushDelta(sessionId);
    const current = this.deltaBuffers.get(sessionId);
    if (current) {
      current.text += delta;
      return;
    }
    this.deltaBuffers.set(sessionId, {
      kind,
      text: delta,
      timer: setTimeout(() => this.flushDelta(sessionId), DELTA_FLUSH_MS),
    });
  }

  private flushDelta(sessionId: string): void {
    const entry = this.deltaBuffers.get(sessionId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.deltaBuffers.delete(sessionId);
    if (entry.text)
      this.sendSessionUpdate(sessionId, {
        sessionUpdate: entry.kind,
        content: { type: "text", text: entry.text },
      });
  }

  private clearAllTimers(): void {
    for (const entry of this.deltaBuffers.values())
      if (entry.timer) clearTimeout(entry.timer);
    this.deltaBuffers.clear();
  }

  private rejectAllInFlight(message: string): void {
    this.clearAllTimers();
    for (const pending of this.pendingUpstream.values())
      pending.onError(-32000, message);
    this.pendingUpstream.clear();
    for (const state of this.threads.values()) {
      if (state.activePromptRpcId === null) continue;
      const rpcId = state.activePromptRpcId;
      this.resetTurn(state);
      this.sendClientError(rpcId, -32000, message);
    }
    this.pendingClientRequests.clear();
    this.threads.clear();
  }

  private handleUpstreamExit(exit: TransportExit): void {
    this.reportedExit = exit;
    this.rejectAllInFlight(
      `Codex app-server 进程已退出（code=${String(exit.code)}）`,
    );
    this.exitSlot.emit(exit);
  }
}

/**
 * 命令行 aaw 靠这个标记拒绝由 Agent 触发自动任务。Codex 可以配置成不把自己的环境变量
 * 传给它运行的命令，所以除了进程环境，还要用启动参数写进它的命令环境；不改用户的配置文件。
 */
const agentMark = ["-c", "shell_environment_policy.set.AAW_AGENT=yes"];

export async function createCodexTransport(
  launch: AgentLaunch,
  context: AgentTransportContext,
): Promise<AcpTransport | null> {
  const raw = await context.createRawTransport({
    ...launch,
    command: [...launch.command, ...agentMark],
  });
  return raw ? new CodexBridgeTransport(raw) : null;
}
