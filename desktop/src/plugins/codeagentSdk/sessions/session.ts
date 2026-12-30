import { nativeWorkspaceId } from "./workspace.ts";
import {
  isRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import { asNumber, asRecord, asString } from "../../../shared/valueGuards.ts";
import { redactText } from "../../../shared/logging/logPrivacy.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import type { PromptReceipt } from "../../../contracts/agent/session.ts";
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
  SessionLoadOptions,
  SessionSetupOptions,
} from "../../agentRuntime/types.ts";
import type { SdkTransport } from "./transport.ts";
import { MessagePageError, readMessagePage } from "./messagePage.ts";
import { bufferUsage } from "./messageUsage.ts";
import { forkCursor, projectHistory } from "./forks.ts";
import {
  sdkParts,
  sdkCommands,
  readProjectModels,
  sdkSessionModel,
  sdkReplyModel,
  isMainReply,
  historyModel,
} from "./sessionCatalog.ts";
import { workspaceNames, type InventoryKind } from "./inventory.ts";
import {
  SessionMessages,
  coversStream,
  readHistory,
  rows,
  updatedAt,
} from "./sessionMessages.ts";
import { SessionInteractions } from "./sessionInteractions.ts";
import { SessionMcp, activateSessionTools, gatewayContext } from "./mcp.ts";

type Data = Readonly<Record<string, unknown>>;
type Result = Awaited<ReturnType<SessionPort["prompt"]>>;
type PromptOptions = NonNullable<Parameters<SessionPort["prompt"]>[1]>;
type Turn = {
  messageID: string;
  isActive: boolean;
  isCancelling: boolean;
  hasDispatched: boolean;
  afterDispatch?: PromptOptions["afterDispatch"];
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  check?: ReturnType<typeof setTimeout>;
  activity?: number;
  modelId?: string;
  requestedModel?: string;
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
  get acceptsSessionTools() {
    return !!(this.transport.forSession || this.transport.release);
  }
  readonly selectsModelOnSend = true;
  readonly configOptions = [];
  readonly modes = null;
  readonly supportsFork = true;
  readonly supportsForkCursor = true;
  readonly requiresReplyCursor = true;
  sessionId: string | null = null;
  models: SessionPort["models"] = null;
  agentInfo: SessionPort["agentInfo"] = null;
  private directory = "";
  private workspaceId: string | null = null;
  private invalidWorkspace = false;
  private inventoryVersion = 0;
  private modelRevision = 0;
  /** 来自会话、人工选择或上次主回复的模型优先于项目默认。 */
  private sessionModel: string | null = null;
  private manualModel = false;
  private explicitSessionModel = false;
  private removedModel?: string;
  private readonly inventoryListeners = new Set<
    (kind: InventoryKind) => void
  >();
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
      subscribe: (listener: (kind: InventoryKind) => void) => {
        this.inventoryListeners.add(listener);
        return () => this.inventoryListeners.delete(listener);
      },
      skills: () => this.readNames("skills"),
      tools: () => this.readNames("tools"),
    };
  }
  private refreshInventory(kind: InventoryKind) {
    for (const listener of this.inventoryListeners) listener(kind);
  }
  private async readNames(kind: InventoryKind) {
    this.checkOpen();
    if (this.invalidWorkspace)
      throw new Error("当前会话的工作区已改变，请重新打开会话");
    const scope = this.inventoryVersion;
    const id = this.sessionId;
    if (!id) throw new Error("会话尚未绑定");
    const revision = this.revision;
    const names = workspaceNames(
      this.transport,
      this.directory,
      this.workspaceId,
      kind,
      () => {
        if (
          this.isClosed ||
          this.revision !== revision ||
          id !== this.sessionId ||
          this.inventoryVersion !== scope
        )
          throw new Error("会话已失效");
      },
    );
    if (kind === "tools") this.projectMcp?.workspaceTools(names);
    return names;
  }
  private commands: ReturnType<typeof sdkCommands> = [];
  private draftCatalog?: ReturnType<SdkSession["readCatalog"]>;
  private commandsReady?: Promise<void>;
  private messages?: SessionMessages;
  private interactions?: SessionInteractions;
  private interactionRevision = 0;
  private projectMcp?: SessionMcp;

  get mcp() {
    return this.isCandidate ? undefined : this.projectMcp;
  }

  private prepareMcp(directory: string) {
    this.projectMcp?.close();
    this.projectMcp = this.transport.projectMcp
      ? new SessionMcp(
          directory,
          this.transport,
          this.transport.projectMcp,
          () => {
            if (this.sessionId) {
              this.refreshInventory("tools");
              if (this.transport.plugins?.length)
                void this.readNames("tools").catch(() => {});
            }
          },
          () =>
            this.isClosed ||
            this.isOpening ||
            this.turn ||
            this.edit ||
            this.isBusy ||
            this.isCandidate ||
            this.recovery
              ? undefined
              : (this.sessionId ?? undefined),
        )
      : undefined;
  }
  private readonly listeners = new Set<(event: SessionEvent) => void>();
  private readonly seen = new Set<string>();
  private turn?: Turn;
  private isBusy = false;
  private isOpening = false;
  private forkParentId?: string;
  private edit: "pending" | SessionEdit | null = null;
  private boundExtensions?: SessionExtensions;
  private isClosed = false;
  private hasStatusIdle = false;
  private unsubscribe?: () => void;
  private revision = 0;
  private contextRevision = 0;
  private recovery?: Promise<void>;

  constructor(
    private transport: SdkTransport,
    private readonly options: RuntimeSessionOptions = {},
    private isCandidate = false,
  ) {}

  private bindingPending = false;
  get needsBindingCommit() {
    return this.bindingPending;
  }
  async confirmBinding() {
    if (!this.bindingPending) return;
    this.checkHandoff();
    await this.transport.request("session.confirmBinding", {
      directory: this.directory,
      sessionID: this.sessionId,
    });
    this.bindingPending = false;
  }

  /** 直到同步发布选择之前，都不能替正在运行的会话处理审批或提问。 */
  private checkHandoff() {
    if (
      !this.sessionId ||
      !this.unsubscribe ||
      this.isBusy ||
      this.recovery ||
      this.isClosed
    )
      throw new Error("当前会话仍在运行或连接已中断，请重试");
  }

  finishHandoff(publish?: () => void) {
    this.checkHandoff();
    publish?.();
    this.isCandidate = false;
    this.connectTools();
  }

  private connectTools() {
    if (this.isCandidate) return;
    const id = this.sessionId;
    void activateSessionTools(this.transport, this.directory).catch(() => {
      if (!this.isClosed && this.sessionId === id)
        this.warn("当前会话的 AAW 工具尚未连接，可在 MCP 设置中重试。");
    });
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
        ...(this.acceptsSessionTools
          ? { mcpCapabilities: { http: true } }
          : {}),
        sessionCapabilities: { list: {}, fork: {}, additionalDirectories: {} },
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
    if (
      this.turn &&
      !this.recovery &&
      !this.isOpening &&
      (event.type === "tool_call" || event.type === "tool_call_update") &&
      event.sessionId === this.sessionId
    )
      this.projectMcp?.observe(event);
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
      roots: false,
      scope: "project",
      limit: 1000,
    });
    const { sessions, incomplete } = await projectHistory(
      this.transport,
      directory,
      rows(raw),
      this.options.reviewChildren,
    );
    this.checkOpen();
    this.historyIncomplete = incomplete;
    return { sessions };
  }

  private projectModel(directory: string, choice?: string) {
    const root = projectFolderPath(this.options.project?.path ?? directory);
    if (!root) return null;
    const key =
      "aaw-desktop/codeagent/sdk/last-model/v1/" +
      encodeURIComponent(pathKey(root));
    try {
      const store = this.transport.modelPreferences;
      if (choice) store?.setItem(key, choice);
      return store?.getItem(key);
    } catch {
      // 偏好存储不可用不影响当前会话手选。
      return null;
    }
  }

  private readCatalog(
    directory: string,
    onModels?: ModelsReady,
    fresh = !!onModels,
  ) {
    return {
      directory,
      onModels,
      providers: readProjectModels(
        this.transport,
        directory,
        fresh ? this.projectModel(directory) : null,
      ).catch(() => null),
      commands: this.transport
        .request("command.list", { directory })
        .then(sdkCommands)
        .catch(() => null),
    };
  }

  prepareDraft(cwd: string, onModels: ModelsReady) {
    if (
      this.isClosed ||
      isRemoteProjectPath(cwd) ||
      isRemoteProjectPath(this.options.project?.path ?? "")
    )
      return;
    const directory = projectFolderPath(cwd);
    if (!directory) return;
    this.prepareMcp(directory);
    const catalog = this.readCatalog(directory, onModels);
    this.draftCatalog = catalog;
    const request = ++this.modelRevision;
    void catalog.providers.then((models) => {
      if (
        this.isClosed ||
        this.draftCatalog !== catalog ||
        this.modelRevision !== request ||
        this.sessionId
      )
        return;
      if (models) {
        this.models = models;
        onModels(models);
      }
      this.publish({ models: models ? "ready" : "failed" });
    });
  }

  newSession(cwd: string, options?: SessionSetupOptions) {
    return this.open(cwd, options ?? {}, "session.create");
  }

  loadSession(sessionId: string, cwd: string, options?: SessionLoadOptions) {
    return this.open(cwd, options ?? {}, "session.get", sessionId);
  }

  forkSession(
    sourceId: string,
    cwd: string,
    options: SessionSetupOptions & {
      cursorId?: string;
      onForkCreated?: (sessionId: string) => Promise<void>;
      beforeDispatch?: () => void;
    } = {},
  ) {
    return this.open(cwd, options, "session.fork", sourceId);
  }

  private async open(
    cwd: string,
    options: SessionLoadOptions & {
      cursorId?: string;
      onForkCreated?: (sessionId: string) => Promise<void>;
      beforeDispatch?: () => void;
    },
    method: string,
    source?: string,
  ) {
    this.checkOpen();
    if (this.turn || this.isOpening || this.recovery || this.edit)
      throw new Error("CodeAgent 会话正在使用");
    const directory = this.localDirectory(cwd);
    const roots = options.additionalDirectories ?? [];
    if (roots.length && !this.transport.forSession && !this.transport.release)
      throw new Error("当前宿主无法核验关联的工作区目录");
    const servers = [
      ...(this.options.mcpServers ?? []),
      ...(options.mcpServers ?? []),
    ];
    if (
      servers.length &&
      !this.transport.forSession &&
      !(method === "session.get" && this.forkParentId && this.transport.plugins)
    )
      throw new Error("当前服务无法隔离会话工具");
    this.isOpening = true;
    try {
      await this.initialize();
      this.checkOpen();
      if (this.transport.forSession) {
        const scoped = await this.transport.forSession(
          {
            directory,
            roots,
            operation: method,
            source,
            servers,
            project: projectFolderPath(this.options.project?.path ?? directory),
            parent: this.options.expectedParentId,
          },
          this.isCandidate,
        );
        if (this.isClosed) {
          await scoped.release?.();
          this.checkOpen();
        }
        this.transport = scoped;
      }
      const cursorId =
        method === "session.fork" && source && options.cursorId !== undefined
          ? await forkCursor(
              this.transport,
              directory,
              source,
              options.cursorId,
              () => !this.isClosed,
            )
          : undefined;
      this.checkOpen();
      options.beforeDispatch?.();
      const info = asRecord(
        await this.requestSession(method, {
          directory,
          ...(method === "session.create" && { permission_mode: "default" }),
          ...(source && { sessionID: source }),
          ...(cursorId && { messageID: cursorId }),
        }),
      );
      const id = asString(info?.id);
      const path = asString(info?.directory);
      const parent =
        method === "session.fork"
          ? source
          : (this.forkParentId ?? this.options.expectedParentId);
      if (
        !id?.trim() ||
        !path ||
        pathKey(path) !== pathKey(directory) ||
        (method === "session.get" && id !== source) ||
        (parent && (id === parent || info?.parentID !== parent))
      )
        throw new Error("CodeAgent 返回的会话身份、父会话或目录不匹配");
      if (!info || (roots.length && !nativeWorkspaceId(info.workspaceID)))
        throw new Error("CodeAgent 未返回关联目录所属的工作区");
      if (method === "session.fork") {
        this.forkParentId = source;
        await options.onForkCreated?.(id);
      }
      this.checkOpen();
      this.detach();
      this.directory = directory;
      this.sessionId = id;
      this.workspaceId = nativeWorkspaceId(info.workspaceID);
      this.bindingPending =
        method === "session.get" && info.bindingPending === true;
      this.invalidWorkspace = false;
      this.messages = new SessionMessages(id, this.emit);
      this.interactions = new SessionInteractions(
        id,
        directory,
        this.transport,
        this.options,
        this.warn,
        this.workspaceId,
        (callId, allowed) => this.projectMcp?.permission(callId, allowed),
      );
      this.seen.clear();
      this.isBusy = false;
      this.hasStatusIdle = false;
      const currentModelId = sdkSessionModel(info?.model);
      this.manualModel = false;
      this.explicitSessionModel = !!currentModelId;
      this.sessionModel = currentModelId;
      this.removedModel = undefined;
      this.models = currentModelId
        ? { currentModelId, availableModels: [] }
        : null;
      try {
        await this.bind(method === "session.get");
        this.prepareMcp(directory);
        const draft =
          method === "session.create" &&
          this.draftCatalog?.directory === directory
            ? this.draftCatalog
            : undefined;
        this.draftCatalog = undefined;
        const catalog =
          draft ??
          this.readCatalog(directory, undefined, method === "session.create");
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
            const models = raw && {
              ...raw,
              currentModelId: this.sessionModel ?? raw.currentModelId,
            };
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
            modelCapacity: () =>
              this.models?.availableModels.find(
                (model) => model.modelId === this.models?.currentModelId,
              )?.maxContextTokens,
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
        if (!this.isCandidate && this.bindingPending) {
          this.checkHandoff();
          await options.beforeRestoreCommit?.();
          await this.confirmBinding();
        }
        this.connectTools();
        return { sessionId: id, models: this.models };
      } catch (error) {
        if (this.bindingPending) await this.closeSession();
        else this.detach();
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
      const providers = readProjectModels(
        this.transport,
        directory,
        this.sessionId ? null : this.projectModel(directory),
      );
      if (this.draftCatalog?.directory === directory)
        this.draftCatalog.providers = providers.catch(() => null);
      const raw = await providers;
      if (this.isClosed || request !== this.modelRevision) return null;
      const models = {
        ...raw,
        currentModelId: this.sessionModel ?? raw.currentModelId,
      };
      if (
        this.sessionModel &&
        models.availableModels.some((m) => m.modelId === this.sessionModel)
      )
        this.removedModel = undefined;
      else if (
        this.sessionModel &&
        this.models?.availableModels.some(
          (m) => m.modelId === this.sessionModel,
        )
      )
        this.removedModel = this.sessionModel;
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
    this.sessionModel = modelId;
    this.manualModel = true;
    this.projectModel(
      this.directory || this.draftCatalog?.directory || "",
      modelId,
    );
    this.removedModel = undefined;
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
    this.projectMcp?.close();
    this.projectMcp = undefined;
    this.modelRevision++;
    this.canSummarize = undefined;
    this.commandsReady = undefined;
    this.boundExtensions = undefined;
    this.revision++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.interactions?.stop();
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
    try {
      await this.transport.release?.();
    } finally {
      await this.options.onSessionDisposed?.();
    }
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
    options: PromptOptions = {},
  ) {
    return this.send(input, options);
  }

  private send(
    input: Parameters<SessionPort["prompt"]>[0],
    options: PromptOptions = {},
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
        afterDispatch: options.afterDispatch,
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
          if (
            turn.requestedModel &&
            failure instanceof RuntimeDispatchError &&
            failure.outcome === "rejected" &&
            /^CodeAgent HTTP 403\b/.test(failure.message)
          ) {
            this.finish(
              null,
              new RuntimeDispatchError(
                "rejected",
                "服务拒绝请求（403），请核对权限并重新选择模型。",
                true,
              ),
            );
            return;
          }
          this.finish(null, failure);
        },
      );
    });
  }

  private accepted(turn: Turn, receipt?: PromptReceipt) {
    const notify = turn.afterDispatch;
    turn.afterDispatch = undefined;
    try {
      notify?.(receipt);
    } catch {
      this.warn("CodeAgent 投递回执处理失败");
    }
  }

  private async dispatch(
    sessionId: string,
    turn: Turn,
    input: Parameters<SessionPort["prompt"]>[0],
    options: PromptOptions,
    explicitCommand?: Parameters<SessionExtensions["command"]>[0],
  ) {
    const revision = this.revision;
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
    if (options.verifyDispatch && this.turn === turn) {
      await options.verifyDispatch();
      if (this.isClosed || sessionId !== this.sessionId || revision !== this.revision)
        throw new RuntimeDispatchError("not_sent", "CodeAgent 会话已变化");
    }
    if (this.turn !== turn) return;
    if (this.recovery || !this.unsubscribe || this.isBusy)
      throw new Error("CodeAgent 会话状态已变化，请重新发送");
    if (this.invalidWorkspace)
      throw new RuntimeDispatchError(
        "not_sent",
        "会话的工作区已变化，请重新核对项目目录",
      );
    const blocks =
      typeof input === "string" ? [{ type: "text", text: input }] : input;
    const parts = sdkParts([...blocks, ...context]);
    const model = this.models?.currentModelId;
    if (model && model === this.removedModel)
      throw new RuntimeDispatchError(
        "not_sent",
        "所选模型已不在项目清单中，请重新选择模型。",
        true,
      );
    turn.requestedModel = model ?? undefined;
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
    this.interactions?.start();
    this.emit({
      type: "turn_started",
      sessionId,
      userMessageId: turn.messageID,
    });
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
      this.accepted(turn);
      this.messages?.history([response]);
      turn.modelId = sdkReplyModel(info);
      if (info.error) this.sessionError(info.error);
      else this.finish("end_turn");
    } else {
      const value = await this.transport.request("session.promptAsync", {
        ...scope,
        permission_mode: "default",
        ...gatewayContext(this.transport),
        parts,
        ...(model && {
          model: {
            providerID: model.slice(0, model.indexOf("/")),
            modelID: model.slice(model.indexOf("/") + 1),
          },
        }),
      });
      const receipt = asRecord(value);
      // 1.2616.01 返回 202，可能以服务分配的消息 ID 记入历史。204 沿用客户端 ID。
      if (receipt?.session_id && receipt.session_id !== sessionId)
        throw new RuntimeDispatchError(
          "unknown",
          "CodeAgent 受理回执与当前会话不符",
        );
      const confirmed = asString(receipt?.message_id);
      // 原生接口将 204 映射为 null。其他响应必须有可归属的会话、请求和消息身份。
      const accepted = value === null || (
        receipt?.session_id === sessionId &&
        !!asString(receipt.prompt_id)?.trim() && !!confirmed?.trim() &&
        (receipt.status === undefined || receipt.status === "started" || receipt.status === "accepted")
      );
      if (accepted && !this.isClosed && this.revision === revision && this.sessionId === sessionId)
        this.accepted(turn, {
          sessionId,
          requestMessageId: scope.messageID,
          messageId: confirmed ?? scope.messageID,
        });
      if (this.turn !== turn || turn.isCancelling) return;
      if (
        confirmed &&
        (!turn.afterDispatch || accepted) &&
        receipt?.session_id === sessionId &&
        confirmed !== turn.messageID
      ) {
        turn.messageID = confirmed;
        this.messages?.rememberUser(confirmed);
        this.emit({
          type: "turn_started",
          sessionId,
          userMessageId: confirmed,
        });
      }
      this.watchReply(turn, sessionId);
    }
  }

  // 心跳只能证明连接还在。静默时只读本会话的末页，不能把受理当完成，也不能重发。
  private watchReply(turn: Turn, sessionID: string) {
    const directory = this.directory;
    const current = () =>
      this.turn === turn && !turn.isCancelling && !this.isClosed;
    let delay = 3000;
    const check = async () => {
      if (!current()) return;
      const activity = turn.activity;
      const quiet = Date.now() - (activity ?? 0);
      if (quiet < 3000) {
        turn.check = setTimeout(() => void check(), 3000 - quiet);
        return;
      }
      const revision = this.revision;
      const unchanged = () =>
        current() &&
        !this.recovery &&
        revision === this.revision &&
        turn.activity === activity;
      try {
        if (!unchanged()) return;
        const status = asRecord(
          await this.transport.request("session.status", { directory }),
        );
        if (!unchanged() || !status) return;
        const state = asRecord(status[sessionID])?.type;
        if (isActiveStatus(state)) {
          // 审批事件也可能丢失，保留手动审批和自动放行的同一条处理路径。
          const interactionRevision = this.interactionRevision;
          const [permissions, questions] = await Promise.all([
            this.transport.request("permission.list", { directory }),
            this.transport.request("question.list", { directory }),
          ]);
          // 读取期间到达的交互事件可能比列表更新，留给下一次静默核对。
          if (unchanged() && interactionRevision === this.interactionRevision) {
            if (Array.isArray(permissions))
              this.interactions?.reconcile("permission", rows(permissions));
            if (Array.isArray(questions))
              this.interactions?.reconcile("question", rows(questions));
          }
          return;
        }
        if (state !== "idle" && sessionID in status) return;
        const page = await readMessagePage(this.transport, {
          directory,
          sessionID,
          limit: 20,
        });
        if (!unchanged()) return;
        const replies = page.data.filter(
          (row) =>
            row.info.parentID === turn.messageID &&
            row.info.role === "assistant",
        );
        const last = replies.at(-1)?.info;
        if (!last || !isMainReply(last)) return;
        if (
          !last.error &&
          !["end_turn", "stop", "length"].includes(
            asString(last.finish) ?? "",
          ) &&
          !(
            state === "idle" &&
            !last.finish &&
            typeof asRecord(last.time)?.completed === "number"
          )
        )
          return;
        this.messages?.history(replies, "tail");
        this.isBusy = false;
        if (last.error) this.sessionError(last.error);
        else {
          turn.modelId = sdkReplyModel(last) ?? turn.modelId;
          this.finish("end_turn");
        }
      } catch (error) {
        if (unchanged() && error instanceof MessagePageError)
          this.warn(error.message);
      } finally {
        if (current()) {
          delay = Math.min(15000, delay * 2);
          turn.check = setTimeout(() => void check(), delay);
        }
      }
    };
    turn.check = setTimeout(() => void check(), delay);
  }

  cancel() {
    const turn = this.turn;
    const sessionID = this.sessionId;
    if (!turn || !sessionID || turn.isCancelling) return;
    turn.isCancelling = true;
    this.interactions?.stop();
    clearTimeout(turn.check);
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
    if (turn.hasDispatched && stopReason) this.interactions?.stop();
    this.projectMcp?.idle();
    clearTimeout(turn.timer);
    clearTimeout(turn.check);
    if (
      !error &&
      stopReason === "end_turn" &&
      turn.modelId &&
      !this.manualModel &&
      !this.explicitSessionModel
    ) {
      this.sessionModel = turn.modelId;
      this.models = {
        availableModels: this.models?.availableModels ?? [],
        currentModelId: turn.modelId,
      };
      this.publish({});
    }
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
    if (
      code &&
      [
        "ProviderModelNotFoundError",
        "ModelNotFoundError",
        "ModelAccessDeniedError",
      ].includes(code)
    ) {
      this.finish(
        null,
        new RuntimeDispatchError(
          "rejected",
          message + "，请重新选择模型。",
          true,
        ),
      );
      return;
    }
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
      if ("workspaceID" in info) {
        const invalid =
          nativeWorkspaceId(info.workspaceID) !== this.workspaceId;
        if (invalid !== this.invalidWorkspace) {
          this.invalidWorkspace = invalid;
          this.inventoryVersion++;
          if (invalid) this.projectMcp?.workspaceTools(Promise.resolve([]));
          this.refreshInventory("tools");
          this.refreshInventory("skills");
        }
      }
      const model = sdkSessionModel(info.model);
      if (model) this.explicitSessionModel = true;
      if (model && !this.manualModel && model !== this.sessionModel) {
        this.sessionModel = model;
        this.models = {
          currentModelId: model,
          availableModels: this.models?.availableModels ?? [],
        };
        this.publish({});
      }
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
      this.interactionRevision++;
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
    ) {
      if (info && (type === "message.updated" || type === "message.created") &&
          ((info.role === "user" && info.id === turn.messageID) ||
           (info.role === "assistant" && info.parentID === turn.messageID)))
        this.accepted(turn);
      turn.isActive = true;
    }
    this.messages?.handle(type, props);
    if (info && turn && isMainReply(info)) {
      if (info.error) return this.sessionError(info.error);
      if (
        (!info.sessionID || info.sessionID === this.sessionId) &&
        (info.finish === "end_turn" ||
          info.finish === "stop" ||
          info.finish === "length" ||
          (!info.finish && typeof asRecord(info.time)?.completed === "number"))
      )
        turn.modelId = sdkReplyModel(info) ?? turn.modelId;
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
    this.projectMcp?.disconnected();
    let lastFailure: unknown;
    for (const delay of [0, 250, 1000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      this.checkOpen();
      try {
        await this.bind(true);
        void this.refreshModels(this.directory).catch(() => {});
        this.refreshInventory("tools");
        this.refreshInventory("skills");
        this.projectMcp?.recovered();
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
    const bufferedUsage = new Map<string, Data>();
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
        nativeWorkspaceId(event.workspace) &&
        nativeWorkspaceId(event.workspace) !== this.workspaceId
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
      const payload = asRecord(event.properties);
      if (!payload) return;
      // SSE 的归属可在 properties、info 或 part，所有显式身份都必须一致。
      const info = asRecord(payload.info);
      const ids = [
        payload.sessionID,
        info?.sessionID,
        asRecord(payload.part)?.sessionID,
        type.startsWith("session.") ? info?.id : undefined,
      ].filter((id) => id != null);
      if (!ids.length || ids.some((id) => id !== sessionID)) return;
      const props: Data = { ...payload, sessionID };
      if (
        (this.isCandidate || this.bindingPending) &&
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
      if (
        this.turn &&
        (type.startsWith("message.") || type.startsWith("session.next."))
      )
        this.turn.activity = Date.now();
      if (!isBuffering) return this.event(type, props);
      if (
        type.startsWith("message.") ||
        type.startsWith("session.next.reasoning.") ||
        type === "session.reverted" ||
        type === "session.compacted"
      ) {
        const info = asRecord(props.info);
        if (type === "message.updated" || type === "message.created")
          bufferUsage(bufferedUsage, sessionID, info);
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
      if (!this.sessionModel && !this.turn) {
        this.sessionModel = historyModel(messages.entries) ?? null;
        if (this.sessionModel)
          this.models = {
            availableModels: this.models?.availableModels ?? [],
            currentModelId: this.sessionModel,
          };
      }
      this.messages?.history(
        messages.entries,
        this.edit === "revert" ? "revert" : "replay",
        bufferedUsage,
      );
      bufferedUsage.clear();
      for (const id of bufferedIds) this.remember(id);
      bufferedIds.clear();
      const state = asRecord(asRecord(status)?.[sessionID])?.type;
      const pendingPermissions = rows(permissions);
      const pendingQuestions = rows(questions);
      if (
        (this.isCandidate || this.bindingPending) &&
        (isActiveStatus(state) ||
          pendingPermissions.some((item) => item.sessionID === sessionID) ||
          pendingQuestions.some((item) => item.sessionID === sessionID))
      )
        throw new Error(
          "当前会话仍在运行或有待处理的审批、提问，请处理后再切换",
        );
      this.interactions?.reconcile("permission", pendingPermissions, queue);
      this.interactions?.reconcile("question", pendingQuestions, queue);
      const turn = this.turn;
      const last = messages.entries
        .map((entry) => asRecord(entry.info))
        .reverse()
        .find(
          (info) =>
            info?.role === "assistant" && info.parentID === turn?.messageID,
        );
      if (turn?.afterDispatch && turn.hasDispatched && (last || messages.entries.some((entry) => {
        const info = asRecord(entry.info);
        return info?.role === "user" && info.id === turn.messageID;
      }))) this.accepted(turn);
      if (turn && last && !last.error && isMainReply(last))
        turn.modelId = sdkReplyModel(last) ?? turn.modelId;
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
