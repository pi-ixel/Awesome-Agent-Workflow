import {
  isRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import { asNumber, asRecord, asString } from "../../../shared/valueGuards.ts";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type {
  RuntimeCatalog,
  SessionExtensions,
} from "../../agentRuntime/service.ts";
import { RuntimeDispatchError } from "../../agentRuntime/service.ts";
import {
  type SessionEdit,
  dispatchError,
  recoveryError,
  sessionExtensions,
} from "./extensions.ts";
import type {
  SessionPort,
  RuntimeSessionOptions,
  SessionSetupOptions,
} from "../../agentRuntime/types.ts";
import type { SdkTransport } from "./transport.ts";
import { MessagePageError } from "./messagePage.ts";
import { sdkParts, sdkCommands, sdkModels } from "./sessionCatalog.ts";
import {
  SessionMessages,
  coversStream,
  readHistory,
  rows,
  updatedAt,
} from "./sessionMessages.ts";
import { SessionInteractions } from "./sessionInteractions.ts";

type Data = Readonly<Record<string, unknown>>;
type Result = Awaited<ReturnType<SessionPort["prompt"]>>;
type Turn = {
  messageID: string;
  isActive: boolean;
  isCancelling: boolean;
  hasDispatched: boolean;
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  usage?: Result["usage"];
  modelId?: string;
};

type ModelsReady = (models: NonNullable<SessionPort["models"]>) => void;

function isActiveStatus(status: unknown) {
  return (
    status === "busy" ||
    status === "running" ||
    status === "retry" ||
    status === "requires_action"
  );
}

export class SdkSession implements SessionPort {
  readonly runtimeId = "sdk";
  readonly acceptsSessionTools = false;
  readonly configOptions = [];
  readonly modes = null;
  readonly supportsFork = true;
  readonly supportsForkCursor = true;
  sessionId: string | null = null;
  models: SessionPort["models"] = null;
  agentInfo: SessionPort["agentInfo"] = null;
  private directory = "";
  private workspaceId: string | null = null;
  private modelRevision = 0;
  private readonly catalogListeners = new Set<() => void>();
  private catalog: RuntimeCatalog = { models: "pending", commands: "pending" };
  get catalogState() {
    return this.catalog;
  }
  canSummarize?: boolean;
  onCatalogChanged(listener: () => void) {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }
  private publish(patch: Partial<RuntimeCatalog>) {
    this.catalog = Object.freeze({ ...this.catalog, ...patch });
    for (const notify of this.catalogListeners) notify();
  }
  get runtimeCatalog() {
    return {
      scope: this.workspaceId ? ("workspace" as const) : ("directory" as const),
      skills: () => this.readNames("skills"),
      tools: () => this.readNames("tools"),
    };
  }
  private async readNames(kind: "skills" | "tools") {
    this.checkOpen();
    const id = this.sessionId;
    const revision = this.revision;
    const workspaceId = this.workspaceId;
    if (!id) throw new Error("会话尚未绑定");
    if (!workspaceId && kind === "tools")
      throw new Error("当前会话缺少可核验的工作区");
    const result = workspaceId
      ? await this.transport.request("workspaces." + kind, { workspaceId })
      : await this.transport.request("skill.list", {
          directory: this.directory,
        });
    if (this.isClosed || revision !== this.revision || this.sessionId !== id)
      throw new Error("会话已失效");
    const list = Array.isArray(result) ? result : asRecord(result)?.[kind];
    if (!Array.isArray(list)) throw new Error("运行清单格式无效");
    return [
      ...new Set(
        list.map((entry: unknown) => {
          const name =
            asString(entry) ??
            asString(asRecord(entry)?.name) ??
            asString(asRecord(entry)?.id);
          if (!name?.trim()) throw new Error("运行清单缺少名称");
          return name;
        }),
      ),
    ];
  }
  private commands: ReturnType<typeof sdkCommands> = [];
  private draftCatalog?: ReturnType<SdkSession["readCatalog"]>;
  private commandsReady?: Promise<void>;
  private messages?: SessionMessages;
  private interactions?: SessionInteractions;
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private readonly seen = new Set<string>();
  private turn?: Turn;
  private isBusy = false;
  private isOpening = false;
  private edit: "pending" | SessionEdit | null = null;
  private boundExtensions?: SessionExtensions;
  private isClosed = false;
  private hasStatusIdle = false;
  private unsubscribe?: () => void;
  private revision = 0;
  private contextRevision = 0;
  private recovery?: Promise<void>;

  constructor(
    private readonly transport: SdkTransport,
    private readonly options: RuntimeSessionOptions = {},
    private isCandidate = false,
  ) {}

  /** 直到同步发布选择之前，都不能替正在运行的会话处理审批或提问。 */
  finishHandoff(publish?: () => void) {
    if (
      !this.sessionId ||
      !this.unsubscribe ||
      this.isBusy ||
      this.recovery ||
      this.isClosed
    )
      throw new Error("当前会话仍在运行或连接已中断，请重试");
    publish?.();
    this.isCandidate = false;
  }

  get diagnosticScope() {
    return this.options.diagnosticScope;
  }
  get extensions() {
    return this.boundExtensions;
  }
  get isInitialized() {
    return this.agentInfo !== null;
  }

  private checkOpen() {
    if (this.isClosed) throw new Error("CodeAgent 会话已关闭");
  }

  async initialize() {
    this.checkOpen();
    if (!this.agentInfo) {
      const agentCapabilities = {
        loadSession: true,
        sessionCapabilities: { list: {}, fork: {} },
        promptCapabilities: { image: true },
      };
      await this.options.onCapabilitiesReady?.(agentCapabilities);
      this.checkOpen();
      this.agentInfo = {
        protocolVersion: 1,
        agentInfo: { name: "CodeAgent SDK" },
        agentCapabilities,
      };
    }
    return this.agentInfo;
  }

  onEvent(listener: (event: SessionEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit = (event: SessionEvent) => {
    if (!this.isClosed) for (const listener of this.listeners) listener(event);
  };

  private warn = (message: string) => {
    this.emit({
      type: "agent_warning",
      sessionId: this.sessionId,
      code: null,
      message,
    });
  };

  private localDirectory(cwd: string) {
    if (
      isRemoteProjectPath(cwd) ||
      isRemoteProjectPath(this.options.project?.path ?? "")
    )
      throw new Error(
        "CodeAgent SDK 尚未验证远程项目的会话级 MCP 隔离，请选择 ACP",
      );
    const directory = projectFolderPath(cwd);
    if (!directory) throw new Error("CodeAgent SDK 需要项目目录");
    return directory;
  }

  // 只转换宿主请求错误。派发前的本地校验、响应后的身份核对和订阅错误保留原意。
  private async requestSession(
    method: string,
    params: Record<string, unknown>,
  ) {
    try {
      return await this.transport.request(method, params);
    } catch (error) {
      throw dispatchError(error);
    }
  }

  historyIncomplete = false;
  async listSessions(cwd = this.options.project?.path ?? this.directory) {
    this.checkOpen();
    const directory = this.localDirectory(cwd);
    const raw = await this.requestSession("session.list", {
      directory,
      roots: true,
      scope: "project",
      limit: 1000,
    });
    const records = rows(raw);
    // 达到服务端上限时无法证明列表完整，不能据此清理旧索引。
    this.historyIncomplete = records.length >= 1000;
    const sessions = records.flatMap((entry) => {
      const sessionId = asString(entry.id);
      const path = asString(entry.directory);
      if (
        !sessionId ||
        !path ||
        pathKey(path) !== pathKey(directory) ||
        entry.parentID
      )
        return [];
      return [
        {
          sessionId,
          cwd: path,
          title: asString(entry.title),
          updatedAt: updatedAt(entry),
        },
      ];
    });
    return { sessions };
  }

  private readCatalog(directory: string, onModels?: ModelsReady) {
    return {
      directory,
      onModels,
      providers: this.transport
        .request("provider.list", { directory })
        .catch(() => null),
      commands: this.transport
        .request("command.list", { directory })
        .then(sdkCommands)
        .catch(() => null),
    };
  }

  prepareDraft(cwd: string, onModels: ModelsReady) {
    if (
      this.isClosed ||
      this.options.mcpServers?.length ||
      isRemoteProjectPath(cwd) ||
      isRemoteProjectPath(this.options.project?.path ?? "")
    )
      return;
    const directory = projectFolderPath(cwd);
    if (directory) this.draftCatalog = this.readCatalog(directory, onModels);
  }

  newSession(cwd: string, options?: SessionSetupOptions) {
    return this.open(cwd, options ?? {}, "session.create");
  }

  loadSession(sessionId: string, cwd: string, options?: SessionSetupOptions) {
    return this.open(cwd, options ?? {}, "session.get", sessionId);
  }

  forkSession(
    sourceId: string,
    cwd: string,
    options: SessionSetupOptions & {
      cursorId?: string;
      beforeDispatch?: () => void;
    } = {},
  ) {
    return this.open(cwd, options, "session.fork", sourceId);
  }

  private async open(
    cwd: string,
    options: SessionSetupOptions & {
      cursorId?: string;
      beforeDispatch?: () => void;
    },
    method: string,
    source?: string,
  ) {
    this.checkOpen();
    if (this.turn || this.isOpening || this.recovery || this.edit)
      throw new Error("CodeAgent 会话正在使用");
    const directory = this.localDirectory(cwd);
    if (
      this.options.mcpServers?.length ||
      options.mcpServers?.length ||
      options.additionalDirectories?.length
    )
      throw new Error("CodeAgent SDK 不支持会话级 MCP 或关联目录，请选择 ACP");
    this.isOpening = true;
    try {
      await this.initialize();
      this.checkOpen();
      options.beforeDispatch?.();
      const info = asRecord(
        await this.requestSession(method, {
          directory,
          ...(source && { sessionID: source }),
          ...(options.cursorId && { messageID: options.cursorId }),
        }),
      );
      this.checkOpen();
      const id = asString(info?.id);
      const path = asString(info?.directory);
      if (
        !id ||
        !path ||
        pathKey(path) !== pathKey(directory) ||
        (method === "session.get" && id !== source) ||
        (method === "session.fork" &&
          (id === source || (info?.parentID && info.parentID !== source)))
      )
        throw new Error("CodeAgent 返回的会话身份或目录不匹配");
      this.detach();
      this.directory = directory;
      this.sessionId = id;
      this.workspaceId = asString(info?.workspaceID);
      this.messages = new SessionMessages(id, this.emit);
      this.interactions = new SessionInteractions(
        id,
        directory,
        this.transport,
        this.options,
        this.warn,
        this.workspaceId,
      );
      this.seen.clear();
      this.isBusy = false;
      this.hasStatusIdle = false;
      const model = asRecord(info?.model);
      const currentModelId =
        typeof model?.providerID === "string" && typeof model.id === "string"
          ? model.providerID + "/" + model.id
          : null;
      this.models = currentModelId
        ? { currentModelId, availableModels: [] }
        : null;
      try {
        await this.bind(method === "session.get");
        const draft =
          method === "session.create" &&
          this.draftCatalog?.directory === directory
            ? this.draftCatalog
            : undefined;
        this.draftCatalog = undefined;
        const catalog = draft ?? this.readCatalog(directory);
        this.commands = [];
        const messages = this.messages;
        const modelRequest = ++this.modelRevision;
        this.publish({ models: "pending", commands: "pending" });
        const modelsReady = catalog.providers
          .then((raw) => {
            if (
              this.messages !== messages ||
              modelRequest !== this.modelRevision
            )
              return;
            const models = sdkModels(raw, this.models?.currentModelId ?? null);
            if (models) {
              this.models = models;
              draft?.onModels?.(models);
            }
            this.publish({ models: models ? "ready" : "failed" });
          })
          .catch(() => {
            if (
              this.messages === messages &&
              this.modelRevision === modelRequest
            )
              this.publish({ models: "failed" });
          });
        this.commandsReady = catalog.commands.then((commands) => {
          if (this.messages !== messages) return;
          if (!commands) {
            this.publish({ commands: "failed" });
            return;
          }
          this.commands = commands;
          this.publish({ commands: "ready" });
          if (commands.length)
            this.emit({ type: "available_commands", sessionId: id, commands });
        });
        // 显式打开、恢复和定时任务仍需完整目录来校验绑定模型。
        if (!draft) await Promise.all([modelsReady, this.commandsReady]);
        this.checkOpen();
        const extensions = sessionExtensions(
          this.transport,
          {
            directory,
            sessionID: id,
            workspaceId: this.workspaceId,
            assertCurrent: () => {
              if (this.boundExtensions !== extensions || this.isClosed)
                throw new RuntimeDispatchError("not_sent", "该会话已失效");
            },
            allowsCommand: (name) =>
              this.commands.some((entry) => entry.name === name),
            runCommand: (input) => this.send("/" + input.name, {}, input),
            write: (action) => this.editSession(action),
          },
          () => this.commands.length > 0,
        );
        this.boundExtensions = extensions;
        this.publish({});
        await this.options.onSessionReady?.(id);
        this.checkOpen();
        return { sessionId: id, models: this.models };
      } catch (error) {
        this.detach();
        throw error;
      }
    } finally {
      this.isOpening = false;
    }
  }

  async refreshModels(cwd: string) {
    this.checkOpen();
    const directory = this.localDirectory(cwd);
    if (this.sessionId && pathKey(directory) !== pathKey(this.directory))
      throw new Error("刷新目录不属于当前会话");
    const request = ++this.modelRevision;
    this.publish({ models: "pending" });
    try {
      const raw = await this.transport.request("provider.list", { directory });
      if (this.isClosed || request !== this.modelRevision) return null;
      const models = sdkModels(raw, this.models?.currentModelId ?? null);
      if (!models) throw new Error("模型清单格式无效");
      this.models = models;
      this.publish({ models: "ready" });
      return models;
    } catch (error) {
      if (!this.isClosed && request === this.modelRevision)
        this.publish({ models: "failed" });
      throw error;
    }
  }

  setModel(modelId: string) {
    if (!this.models?.availableModels.some((m) => m.modelId === modelId))
      return Promise.reject(new Error("当前项目未提供该模型"));
    this.models = { ...this.models, currentModelId: modelId };
    return Promise.resolve();
  }

  setMode(): Promise<void> {
    return Promise.reject(new Error("CodeAgent SDK 暂不支持切换会话模式"));
  }
  setConfigOption(configId: string, value: string) {
    return configId === "model"
      ? this.setModel(value)
      : Promise.reject(new Error("CodeAgent SDK 不支持该会话配置"));
  }

  private detach() {
    this.modelRevision++;
    this.canSummarize = undefined;
    this.commandsReady = undefined;
    this.boundExtensions = undefined;
    this.revision++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.interactions?.dispose();
    this.interactions = undefined;
    this.messages = undefined;
    this.sessionId = null;
  }

  async closeSession() {
    if (this.isClosed) return;
    if (this.turn) this.finish(null, new Error("CodeAgent 会话已关闭"));
    this.isClosed = true;
    this.draftCatalog = undefined;
    this.detach();
    this.listeners.clear();
    this.catalogListeners.clear();
    await this.options.onSessionDisposed?.();
  }
  private async editSession(action: () => Promise<SessionEdit>) {
    if (
      this.turn ||
      this.isBusy ||
      this.isOpening ||
      this.edit ||
      this.recovery ||
      !this.unsubscribe
    )
      throw new RuntimeDispatchError("not_sent", "当前会话正在使用");
    this.edit = "pending";
    try {
      this.edit = await action();
      if (this.isClosed) return;
      await this.recover().catch((error: unknown) => {
        if (!this.isClosed)
          this.options.onConnectionFailure?.(
            error instanceof MessagePageError
              ? "操作已确认，" + error.message
              : "操作已确认，刷新历史失败，请重新连接",
          );
      });
      if (!this.isClosed && this.sessionId) this.updateContext(this.sessionId);
    } catch (error) {
      const failure = dispatchError(error);
      if (failure.outcome === "unknown" && !this.isClosed) {
        this.isBusy = true;
        this.options.onConnectionFailure?.(failure.message);
      }
      throw failure;
    } finally {
      this.edit = null;
    }
  }

  prompt(
    input: Parameters<SessionPort["prompt"]>[0],
    options: { timeoutMs?: number; beforeDispatch?: () => void } = {},
  ) {
    return this.send(input, options);
  }

  private send(
    input: Parameters<SessionPort["prompt"]>[0],
    options: { timeoutMs?: number; beforeDispatch?: () => void } = {},
    command?: Parameters<SessionExtensions["command"]>[0],
  ): Promise<Result> {
    const sessionId = this.sessionId;
    if (this.turn || this.isBusy || this.edit)
      return Promise.reject(
        new RuntimeDispatchError("not_sent", "上一轮尚未结束"),
      );
    if (
      !sessionId ||
      this.isClosed ||
      !this.unsubscribe ||
      this.isOpening ||
      this.recovery
    )
      return Promise.reject(
        new RuntimeDispatchError("not_sent", "CodeAgent 会话尚未就绪"),
      );
    return new Promise<Result>((resolve, reject) => {
      const turn: Turn = {
        messageID: "msg_" + crypto.randomUUID().replaceAll("-", ""),
        isActive: false,
        isCancelling: false,
        hasDispatched: false,
        resolve,
        reject,
      };
      this.turn = turn;
      void this.dispatch(sessionId, turn, input, options, command).catch(
        (error: unknown) => {
          if (this.turn !== turn) return;
          const failure = turn.hasDispatched
            ? dispatchError(error)
            : error instanceof Error
              ? error
              : new RuntimeDispatchError("not_sent", redactText(String(error)));
          if (
            failure instanceof RuntimeDispatchError &&
            failure.outcome === "unknown"
          ) {
            if (failure.message !== recoveryError) this.warn(failure.message);
            // HTTP 回执和事件流可能同时丢失。用本轮消息 ID 对账，只重试读取。
            return this.reconnect();
          }
          this.finish(null, failure);
        },
      );
    });
  }

  private async dispatch(
    sessionId: string,
    turn: Turn,
    input: Parameters<SessionPort["prompt"]>[0],
    options: { timeoutMs?: number; beforeDispatch?: () => void },
    explicitCommand?: Parameters<SessionExtensions["command"]>[0],
  ) {
    if (this.options.onPromptStart) await this.options.onPromptStart(sessionId);
    const context = this.options.onPromptContext
      ? await this.options.onPromptContext(sessionId)
      : [];
    if (
      !explicitCommand &&
      typeof input === "string" &&
      input.startsWith("/") &&
      !context.length
    ) {
      await this.commandsReady;
      if (this.catalog.commands === "failed")
        throw new RuntimeDispatchError(
          "not_sent",
          "命令清单读取失败，请重新连接后重试",
        );
    }
    if (this.turn !== turn) return;
    if (this.recovery || !this.unsubscribe || this.isBusy)
      throw new Error("CodeAgent 会话状态已变化，请重新发送");
    const blocks =
      typeof input === "string" ? [{ type: "text", text: input }] : input;
    const parts = sdkParts([...blocks, ...context]);
    const model = this.models?.currentModelId;
    const match =
      typeof input === "string" && !context.length
        ? /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(input)
        : null;
    const command =
      explicitCommand ??
      (match && this.commands.some((c) => c.name === match[1])
        ? { name: match[1]!, arguments: match[2] }
        : null);
    const scope = {
      directory: this.directory,
      sessionID: sessionId,
      messageID: turn.messageID,
    };
    options.beforeDispatch?.();
    if (this.turn !== turn) return;
    this.messages?.rememberUser(turn.messageID);
    turn.hasDispatched = true;
    this.emit({ type: "turn_started", sessionId });
    if (options.timeoutMs)
      turn.timer = setTimeout(() => {
        if (this.turn === turn) this.reconnect();
      }, options.timeoutMs);
    // 事件可能先于 HTTP 返回。受理回执不触发 turn_ended。
    if (command) {
      const value = await this.transport.request("session.command", {
        ...scope,
        command: command.name,
        arguments: command.arguments ?? "",
        ...(model && { model }),
      });
      if (this.turn !== turn) return;
      const response = asRecord(value);
      const info = asRecord(response?.info);
      if (!response || info?.sessionID !== sessionId)
        throw new Error("命令响应的会话身份不匹配");
      this.messages?.history([response]);
      if (info.error) this.sessionError(info.error);
      else this.finish("end_turn");
    } else {
      await this.transport.request("session.promptAsync", {
        ...scope,
        parts,
        ...(model && {
          model: {
            providerID: model.slice(0, model.indexOf("/")),
            modelID: model.slice(model.indexOf("/") + 1),
          },
        }),
      });
    }
  }

  cancel() {
    const turn = this.turn;
    const sessionID = this.sessionId;
    if (!turn || !sessionID || turn.isCancelling) return;
    turn.isCancelling = true;
    void Promise.resolve(this.options.onCancel?.(sessionID)).catch(() =>
      this.warn("取消附加工具失败"),
    );
    if (!turn.hasDispatched) return this.finish("cancelled");
    clearTimeout(turn.timer);
    turn.timer = setTimeout(() => {
      if (this.turn === turn) this.reconnect();
    }, 5000);
    void this.transport
      .request("session.abort", { sessionID, directory: this.directory })
      .then((ok) => {
        if (this.turn !== turn) return;
        if (ok === true) turn.isActive = true;
        else this.warn("服务未确认取消，请等待会话状态更新");
      })
      .catch(() => {
        if (this.turn === turn) this.reconnect();
      });
  }

  private finish(stopReason: Result["stopReason"] | null, error?: Error) {
    const turn = this.turn;
    const sessionId = this.sessionId;
    if (!turn || !sessionId) return;
    this.turn = undefined;
    clearTimeout(turn.timer);
    if (turn.hasDispatched)
      this.emit({ type: "turn_ended", sessionId, stopReason });
    void Promise.resolve(this.options.onPromptSettled?.(sessionId)).catch(() =>
      this.warn("轮次清理失败"),
    );
    if (error || !stopReason) turn.reject(error ?? new Error(recoveryError));
    else
      turn.resolve({
        stopReason,
        userMessageId: turn.messageID,
        usage: turn.usage,
        modelId: turn.modelId,
      });
    if (stopReason && turn.hasDispatched) this.updateContext(sessionId);
  }

  private updateContext(sessionId: string) {
    const extensions = this.boundExtensions;
    if (!extensions?.capabilities.context) return;
    const revision = this.revision;
    const request = ++this.contextRevision;
    void extensions
      .context()
      .then(({ used, capacity, canSummarize }) => {
        if (
          request !== this.contextRevision ||
          revision !== this.revision ||
          this.turn
        )
          return;
        this.canSummarize = canSummarize ?? undefined;
        this.publish({});
        if (used === null && capacity === null) return;
        this.emit({
          type: "usage_update",
          sessionId,
          contextUsed: used,
          contextSize: capacity,
        });
      })
      .catch(() => {});
  }

  private sessionError(raw: unknown) {
    const info = asRecord(raw);
    const code = asString(info?.name);
    if (code === "MessageAbortedError") return this.finish("cancelled");
    const detail = redactText(
      asString(asRecord(info?.data)?.message) ??
        asString(info?.message) ??
        asString(raw) ??
        code ??
        "CodeAgent 会话失败",
    );
    const message = /ECONNREFUSED/.test(detail)
      ? "CodeAgent 服务访问上游被拒绝，请检查模型网关、代理和证书。"
      : detail;
    this.emit({
      type: "agent_error",
      sessionId: this.sessionId,
      code,
      message,
      recoverable: null,
    });
    this.finish(null, new Error(message));
  }

  private event(type: string, props: Data) {
    const sessionId = this.sessionId;
    if (!sessionId || props.sessionID !== sessionId) return;
    const turn = this.turn;
    const info = asRecord(props.info);
    if (info?.sessionID && info.sessionID !== sessionId) return;
    const part = asRecord(props.part);
    if (part?.sessionID && part.sessionID !== sessionId) return;
    if (type === "session.updated" && info) {
      if (info.id !== sessionId) return;
      this.emit({
        type: "session_info_update",
        sessionId,
        title: asString(info.title),
        updatedAt: updatedAt(info),
      });
      return;
    }
    if (type === "session.error") return this.sessionError(props.error);
    if (type === "session.deleted") {
      this.options.onConnectionFailure?.("CodeAgent 会话已删除");
      this.isBusy = true;
      return this.finish(null, new Error("CodeAgent 会话已删除"));
    }
    const status =
      type === "session.status"
        ? asRecord(props.status)?.type
        : type === "session.idle"
          ? "idle"
          : type === "session.state_changed"
            ? props.state
            : null;
    if (status === "idle") {
      // 兼容事件可以在下一次派发后抵达。观察到正式终态后只采信 session.status。
      if (
        type === "session.state_changed" ||
        (type === "session.idle" && this.hasStatusIdle)
      )
        return;
      if (type === "session.status") this.hasStatusIdle = true;
      this.isBusy = false;
      if (turn?.isActive)
        this.finish(turn.isCancelling ? "cancelled" : "end_turn");
      return;
    }
    if (isActiveStatus(status)) {
      if (turn?.hasDispatched) turn.isActive = true;
      else this.isBusy = true;
      if (status === "retry")
        this.warn(
          redactText(
            asString(asRecord(props.status)?.message) ?? "CodeAgent 正在重试",
          ),
        );
      return;
    }
    if (type.startsWith("permission.") || type.startsWith("question.")) {
      this.interactions?.handle(type, props);
      return;
    }
    if (
      info?.role === "assistant" &&
      turn &&
      info.parentID &&
      info.parentID !== turn.messageID
    )
      return;
    if (
      turn?.hasDispatched &&
      (info?.id === turn.messageID || info?.parentID === turn.messageID)
    )
      turn.isActive = true;
    this.messages?.handle(type, props);
    if (info?.role === "assistant" && turn) {
      if (info.error) return this.sessionError(info.error);
      const tokens = asRecord(info.tokens);
      const inputTokens = asNumber(tokens?.input);
      const outputTokens = asNumber(tokens?.output);
      if (inputTokens !== null && outputTokens !== null) {
        turn.usage = {
          inputTokens,
          outputTokens,
          totalTokens: asNumber(tokens?.total) ?? inputTokens + outputTokens,
          cachedReadTokens:
            asNumber(asRecord(tokens?.cache)?.read) ?? undefined,
        };
      }
      turn.modelId = asString(info.modelID) ?? undefined;
    }
  }
  private reconnect() {
    if (this.recovery) return;
    void this.recover().catch((error: unknown) => {
      if (this.isClosed) return;
      this.isBusy = true;
      const reason =
        error instanceof MessagePageError ? error.message : recoveryError;
      this.options.onConnectionFailure?.(reason);
      this.finish(null, new RuntimeDispatchError("unknown", reason));
    });
  }

  recover(): Promise<void> {
    if (!this.recovery)
      this.recovery = this.retryBind().finally(() => {
        this.recovery = undefined;
      });
    return this.recovery;
  }

  private async retryBind() {
    let lastFailure: unknown;
    for (const delay of [0, 250, 1000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      this.checkOpen();
      try {
        await this.bind(true);
        return;
      } catch (error) {
        if (this.isClosed || !this.sessionId) break;
        // 传输中断仍按原策略重连。格式或归属错误留给用户处理，不重复读取。
        if (error instanceof MessagePageError && !error.cause) throw error;
        lastFailure = error;
      }
    }
    if (lastFailure instanceof MessagePageError) throw lastFailure;
    throw new Error(recoveryError);
  }

  private remember(id: string) {
    this.seen.add(id);
    if (this.seen.size > 8192)
      this.seen.delete(this.seen.values().next().value!);
  }

  private async bind(replay: boolean) {
    const sessionID = this.sessionId;
    if (!sessionID) throw new Error("CodeAgent 会话尚未建立");
    const revision = ++this.revision;
    const directory = this.directory;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    const current = () => revision === this.revision && !this.isClosed;
    const queue: { type: string; props: Data }[] = [];
    const bufferedIds = new Set<string>();
    let isBuffering = replay;
    let isDisconnected = false;
    const changes: typeof queue = [];
    let bufferedError: unknown;
    const stop = await this.transport.subscribe(directory, (event) => {
      if (!current() || isDisconnected) return;
      const type = asString(event.type);
      if (!type) return;
      if (
        typeof event.directory === "string" &&
        pathKey(event.directory) !== pathKey(directory)
      )
        return;
      if (
        event.workspace &&
        this.workspaceId &&
        event.workspace !== this.workspaceId
      )
        return;
      if (
        type === "transport.disconnected" ||
        type === "server.disconnected" ||
        type === "server.instance.disposed"
      ) {
        isDisconnected = true;
        if (!isBuffering) this.reconnect();
        return;
      }
      const props = asRecord(event.properties);
      if (!props || props.sessionID !== sessionID) return;
      if (
        this.isCandidate &&
        (type === "permission.asked" ||
          type === "permission.updated" ||
          type === "question.asked")
      ) {
        isDisconnected = true;
        this.isBusy = true;
        return;
      }
      const id = asString(event.id);
      if (id) {
        if (this.seen.has(id) || bufferedIds.has(id)) return;
        if (isBuffering) {
          if (bufferedIds.size >= 8192) {
            isDisconnected = true;
            return;
          }
          bufferedIds.add(id);
        } else this.remember(id);
      }
      if (!isBuffering) return this.event(type, props);
      if (
        type.startsWith("message.") ||
        type.startsWith("session.next.reasoning.") ||
        type === "session.reverted" ||
        type === "session.compacted"
      ) {
        const info = asRecord(props.info);
        if (
          info?.role === "assistant" &&
          info.error &&
          this.turn &&
          info.parentID === this.turn.messageID
        )
          bufferedError = info.error;
        if (changes.length >= 4096) isDisconnected = true;
        else changes.push({ type, props });
        return;
      }
      if (type === "session.error" && this.turn && props.error) {
        bufferedError = props.error;
        return;
      }
      if (queue.length >= 4096) isDisconnected = true;
      else queue.push({ type, props });
    });
    if (!current() || isDisconnected) {
      stop();
      throw new Error(recoveryError);
    }
    this.unsubscribe = stop;
    if (!replay) return;
    try {
      const history = () =>
        readHistory(this.transport, directory, sessionID, current);
      const [status, permissions, questions, initial] = await Promise.all([
        this.transport.request("session.status", { directory }),
        this.transport.request("permission.list", { directory }),
        this.transport.request("question.list", { directory }),
        history(),
      ]);
      if (!current() || isDisconnected) throw new Error(recoveryError);
      let messages = initial;
      for (let pass = 0; changes.length && pass < 3; pass++) {
        // 删除或改写旧消息时不能复用前缀。持续生成时只核对最新一页。
        const tailOnly = changes.every(({ type, props }) => {
          const id =
            asRecord(props.part)?.messageID ??
            props.messageID ??
            props.assistantMessageID ??
            asRecord(props.info)?.id;
          return (
            type !== "session.reverted" &&
            type !== "session.compacted" &&
            !type.endsWith(".removed") &&
            id &&
            id === asRecord(messages.entries.at(-1)?.info)?.id
          );
        });
        changes.length = 0;
        const before = messages;
        messages = await readHistory(
          this.transport,
          directory,
          sessionID,
          current,
          tailOnly ? before : undefined,
        );
        if (!current() || isDisconnected) throw new Error(recoveryError);
        if (coversStream(before.entries, messages.entries, changes))
          changes.length = 0;
      }
      if (changes.length) throw new Error(recoveryError);
      this.messages?.history(
        messages.entries,
        this.edit === "revert" ? "revert" : "replay",
      );
      for (const id of bufferedIds) this.remember(id);
      bufferedIds.clear();
      const state = asRecord(asRecord(status)?.[sessionID])?.type;
      const pendingPermissions = rows(permissions);
      const pendingQuestions = rows(questions);
      if (
        this.isCandidate &&
        (isActiveStatus(state) ||
          pendingPermissions.some((item) => item.sessionID === sessionID) ||
          pendingQuestions.some((item) => item.sessionID === sessionID))
      )
        throw new Error(
          "当前会话仍在运行或有待处理的审批、提问，请处理后再切换",
        );
      this.interactions?.reconcile("permission", pendingPermissions);
      this.interactions?.reconcile("question", pendingQuestions);
      const turn = this.turn;
      const last = messages.entries
        .map((entry) => asRecord(entry.info))
        .reverse()
        .find(
          (info) =>
            info?.role === "assistant" && info.parentID === turn?.messageID,
        );
      if (isActiveStatus(state)) {
        if (turn) turn.isActive = true;
        else this.isBusy = true;
      } else if (!turn) this.isBusy = false;
      isBuffering = false;
      // 缓冲的 idle 会结束轮次。先核实本轮模型错误，避免失败被上报为成功。
      if (turn && (last?.error || bufferedError))
        this.sessionError(last?.error ?? bufferedError);
      for (const { type, props } of queue) this.event(type, props);
      if (
        turn &&
        this.turn === turn &&
        !isActiveStatus(state) &&
        !queue.some(
          (e) =>
            e.type === "session.status" &&
            isActiveStatus(asRecord(e.props.status)?.type),
        )
      ) {
        if (turn.isCancelling && turn.isActive) this.finish("cancelled");
        else if (
          state === "idle" &&
          last &&
          (last.finish || asNumber(asRecord(last.time)?.completed) !== null)
        )
          this.finish("end_turn");
        else {
          this.isBusy = true;
          this.options.onConnectionFailure?.(recoveryError);
          this.finish(null, new RuntimeDispatchError("unknown", recoveryError));
        }
      }
    } catch (error) {
      if (current()) {
        this.revision++;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
      }
      throw error;
    }
  }
}
