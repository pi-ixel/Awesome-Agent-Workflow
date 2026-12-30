import type { ApprovalMode } from "../types.ts";
import { isTaskEvent } from "./sessionTasks.ts";
import { sessionDomains } from "../../agentRuntime/service.ts";
import type { McpServer } from "../../../contracts/agent/session.ts";
import type { SessionPort } from "../../agentRuntime/types.ts";
import { rememberUsageModels, type UsageScope } from "../usage/service.ts";
import type { SessionEvent } from "../../agentRuntime/events.ts";
import { withDeadline } from "../../../shared/asyncDeadline.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import type { SessionInfo } from "../../../contracts/agent/session.ts";
import type { AgentAdapter, AgentLaunch } from "../../agents/types.ts";
import type { RuntimeResources } from "../../agentRuntime/types.ts";
import type { createSessionStore } from "./sessionStore.ts";
import type { createApprovalStore } from "../interactions/approvalStore.ts";
import type { createRuntimeStatusStore } from "./runtimeStatusStore.ts";

export interface SessionRuntimeResources {
  readonly workspacePath: string;
  /** Agent 的工作目录（插件打开时可与项目目录不同）；缺省为项目目录。 */
  readonly cwd?: string;
  /** 插件这次打开时额外装的 MCP 工具。 */
  readonly openTools?: (
    agent: SessionPort["agentInfo"],
  ) => readonly McpServer[];
  /** 这次会话单独指定的授权方式；缺省跟随设置。 */
  readonly approvalMode?: ApprovalMode;
  readonly agentKey: string;
  listed: readonly SessionInfo[];
  disposed: boolean;
  recovering?: boolean;
  recoveryScheduled?: boolean;
  recoveryControl?: {
    stopped: boolean;
    wake?: () => void;
    replacement?: SessionPort;
    task?: Promise<void>;
  };
  readonly adapter: AgentAdapter;
  readonly launch: AgentLaunch;
  readonly beforeUserPromptDispatch?: (sessionId: string) => Promise<void>;
  session: SessionPort;
  detachViews: () => void;
  readonly store: ReturnType<typeof createSessionStore>;
  readonly approval: ReturnType<typeof createApprovalStore>;
  readonly status: ReturnType<typeof createRuntimeStatusStore>;
  disposeActivity: () => void;
  /** 预热标记：只连接 + 回填列表，未载入任何会话；被会话点击就地消费。 */
  listOnly: boolean;
  scheduled?: boolean;
  /** 插件打开的会话（ADR 037）：轮次完成的提醒由打开它的插件负责。 */
  pluginOpened?: boolean;
  /** 临时内置会话（如工作流草稿编辑）：不参与业务项目侧栏与全局未读红点计数。 */
  ephemeral?: boolean;
}

export class RecoveryCleanupError extends Error {}

/** 载入原会话时回放的消息内容：本地已有这些历史，丢弃；其余（状态类）事件载入后补应用。 */
const REPLAYED_CONTENT = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "task_change",
]);

interface SessionReloadOptions {
  restore: RuntimeResources["restore"];
  attach: (runtime: SessionRuntime) => () => void;
}

interface SessionRecoveryOptions {
  immediate: boolean;
  isClosing: () => boolean;
  release: (session: SessionPort, force?: boolean) => Promise<void>;
  recoverConnection: (session: SessionPort) => Promise<void>;
  restore: RuntimeResources["restore"];
  prepare: (
    runtime: SessionRuntime,
    isCurrent: () => boolean,
  ) => Promise<SessionRuntime | null>;
  attach: (runtime: SessionRuntime) => () => void;
}

export class SessionRuntime {
  declare workspacePath: SessionRuntimeResources["workspacePath"];
  declare cwd: SessionRuntimeResources["cwd"];
  declare openTools: SessionRuntimeResources["openTools"];
  declare readonly approvalMode: SessionRuntimeResources["approvalMode"];
  declare agentKey: SessionRuntimeResources["agentKey"];
  declare listed: SessionRuntimeResources["listed"];
  declare disposed: SessionRuntimeResources["disposed"];
  declare recovering: SessionRuntimeResources["recovering"];
  declare recoveryScheduled: SessionRuntimeResources["recoveryScheduled"];
  declare recoveryControl: SessionRuntimeResources["recoveryControl"];
  declare adapter: SessionRuntimeResources["adapter"];
  declare launch: SessionRuntimeResources["launch"];
  declare session: SessionRuntimeResources["session"];
  declare detachViews: SessionRuntimeResources["detachViews"];
  declare store: SessionRuntimeResources["store"];
  declare approval: SessionRuntimeResources["approval"];
  declare status: SessionRuntimeResources["status"];
  declare disposeActivity: SessionRuntimeResources["disposeActivity"];
  declare listOnly: SessionRuntimeResources["listOnly"];
  declare scheduled: SessionRuntimeResources["scheduled"];
  declare pluginOpened: SessionRuntimeResources["pluginOpened"];
  declare beforeUserPromptDispatch: SessionRuntimeResources["beforeUserPromptDispatch"];
  declare ephemeral: SessionRuntimeResources["ephemeral"];
  private closeTask?: Promise<void>;
  constructor(
    resources: SessionRuntimeResources,
    private readonly logger = createLogger("session"),
  ) {
    Object.assign(this, resources);
  }
  usageScope(): UsageScope | undefined {
    const agent = this.adapter.id;
    if (!this.adapter.promptUsage) return;
    return {
      agent,
      agentKey: this.agentKey,
      ...(this.adapter.runtimeStores?.length && {
        runtimeId: this.session.runtimeId ?? "acp",
      }),
      workspace: this.workspacePath,
      accounting: this.adapter.promptUsage.accounting,
      sessionId: () => this.session.sessionId,
      selectedModel: () => this.session.models?.currentModelId ?? undefined,
    };
  }
  bindDraft(ensureSession: () => Promise<void> | void): void {
    const session = this.session;
    this.store.getState().bindSession({
      steerAgentId: this.adapter.id,
      promptUsageBasis:
        this.adapter.promptUsageBasis ?? this.adapter.turnUsageBasis,
      imageOnlyPromptFallback: this.adapter.imageOnlyPromptFallback,
      usageScope: this.usageScope(),
      ...sessionDomains(session).binding(this.adapter.supportsSteer === true),
      beforeUserPromptDispatch: () => {
        const sessionId = session.sessionId ?? this.store.getState().activeSessionId;
        if (sessionId) void this.beforeUserPromptDispatch?.(sessionId);
      },
      ensureSession: () =>
        ensureSession()?.then(() => {
          const scope = this.usageScope();
          if (scope && session.models)
            rememberUsageModels(scope, session.models.availableModels);
        }),
    });
  }

  close(options: {
    release: (session: SessionPort, force?: boolean) => Promise<void>;
    onClosing?: () => void;
    onClosed?: () => Promise<void>;
    force?: boolean;
  }): Promise<void> {
    if (this.closeTask) return this.closeTask;
    this.disposed = true;
    this.store.setState({ operationsBlocked: true, queuePaused: true });
    this.closeTask = Promise.resolve().then(async () => {
      const errors: unknown[] = [];
      const attempt = async (work: () => unknown) => {
        try {
          await work();
        } catch (error) {
          errors.push(error);
        }
      };
      await attempt(() => options.onClosing?.());
      await attempt(() => this.disposeActivity());
      await attempt(() => this.store.getState().requestCancel());
      await attempt(() => this.approval.getState().clear());
      await attempt(() => this.stopRecovery(options.release));
      await attempt(() =>
        withDeadline(
          options.release(this.session, options.force),
          15_000,
          "会话释放超时",
        ),
      );
      if (this.recoveryControl?.task)
        await attempt(() =>
          withDeadline(
            this.recoveryControl!.task!,
            10_000,
            "等待会话恢复收尾超时",
          ),
        );
      await attempt(() => options.onClosed?.());
      await attempt(() => this.detachViews());
      await attempt(() => this.store.getState().turnChanges?.dispose());
      await attempt(() => this.store.getState().setSessionLogTarget(null));
      await attempt(() => this.store.getState().flushSessionLog());
      await attempt(() => this.store.getState().clear());
      if (errors.length)
        throw new AggregateError(errors, "Session cleanup failed");
    });
    return this.closeTask;
  }

  /**
   * 在同一个连接上重新载入这个会话（ADR 039），让新的 openTools 生效：不结束
   * Agent 进程、不进入恢复状态，界面上不出现「重连」。载入期间界面与会话断开，
   * 回放的消息内容丢弃，状态类事件载入后补应用；模型与模式只在值变了时刷新。
   * 失败时界面照旧接回，原因抛给调用方。
   */
  async reload(options: SessionReloadOptions): Promise<void> {
    const sessionId =
      this.session.sessionId ?? this.store.getState().activeSessionId;
    if (this.disposed || this.listOnly) throw new Error("会话已关闭");
    if (!sessionId) throw new Error("会话还没建好");
    if (this.recovering || this.recoveryControl?.task)
      throw new Error("会话正在恢复连接");
    if (this.store.getState().isAgentRunning)
      throw new Error("会话正在回复，稍后再试");
    const state = this.store;
    const desiredModel = state.getState().currentModelId;
    const desiredMode = this.session.modes?.currentModeId;
    const desiredConfig = this.session.configOptions ?? [];
    const replayState: SessionEvent[] = [];
    const replayTasks: SessionEvent[] = [];
    this.detachViews();
    try {
      await options.restore(this.session, {
        sessionId,
        workspacePath: this.cwd ?? this.workspacePath,
        modelId: desiredModel,
        modeId: desiredMode,
        configuration: desiredConfig,
        isCurrent: () => !this.disposed,
        onReplay: (event) => {
          if (isTaskEvent(event)) replayTasks.push(event);
          if (!REPLAYED_CONTENT.has(event.type)) replayState.push(event);
        },
      });
    } finally {
      this.detachViews = options.attach(this);
    }
    if (replayTasks.length)
      state.getState().replayTasks(sessionId, replayTasks);
    for (const event of replayState) {
      state.getState().handleEvent(event);
      this.status.getState().handleSessionEvent(event);
    }
    const models = this.session.models;
    const current = state.getState();
    if (
      models &&
      (current.currentModelId !== (models.currentModelId ?? null) ||
        JSON.stringify(
          current.availableModels.map((model) => model.modelId),
        ) !==
          JSON.stringify(models.availableModels.map((model) => model.modelId)))
    )
      current.setSessionModels(
        models.availableModels,
        models.currentModelId ?? null,
      );
    current.setSessionConfig(this.session.configOptions ?? []);
    const mode = this.session.modes;
    if (mode && current.approvalMode?.id !== mode.currentModeId)
      current.setSessionMeta({
        approvalMode: {
          id: mode.currentModeId,
          name:
            mode.availableModes.find((item) => item.id === mode.currentModeId)
              ?.name ?? mode.currentModeId,
        },
      });
    this.logger.info("会话已在原连接上重新载入", { sessionId });
  }

  async stopRecovery(
    release: (session: SessionPort, force?: boolean) => Promise<void>,
  ): Promise<void> {
    const control = this.recoveryControl;
    if (!control) return;
    control.stopped = true;
    control.wake?.();
    if (control.replacement)
      await withDeadline(
        release(control.replacement, true),
        5_000,
        "候选会话释放超时",
      );
  }

  async recover(options: SessionRecoveryOptions): Promise<void> {
    const { immediate } = options;

    if (options.isClosing() || this.disposed || this.listOnly) return;
    if (this.recoveryControl?.task) {
      if (immediate) this.recoveryControl.wake?.();
      return this.recoveryControl.task;
    }
    const sessionId =
      this.session.sessionId ?? this.store.getState().activeSessionId;
    if (!sessionId) {
      this.recovering = true;
      this.store.getState().suspendForRecovery();
      this.approval.getState().suspend();
      this.detachViews();
      try {
        await withDeadline(
          options.release(this.session, true),
          5_000,
          "无法确认旧连接已退出",
        );
      } catch (error) {
        this.logger.warn("无会话标识连接的清理失败", { reason: String(error) });
      } finally {
        this.recovering = false;
        this.store.setState({
          isConnecting: false,
          recovery: {
            state: "failed",
            attempt: 0,
            reason:
              "创建会话期间连接中断，未取得可恢复的会话标识。消息与草稿保留，请新建会话继续。",
          },
        });
      }
      return;
    }
    const control: NonNullable<SessionRuntime["recoveryControl"]> = {
      stopped: false,
    };
    this.recoveryControl = control;
    this.recovering = true;
    const desiredModel = this.store.getState().currentModelId;
    const desiredMode = this.session.modes?.currentModeId;
    const desiredConfig = this.session.configOptions ?? [];
    this.store.getState().suspendForRecovery();
    this.approval.getState().suspend();
    this.detachViews();
    const state = this.store;
    state.setState({
      recovery: { state: "reconnecting", attempt: 0, reason: "正在关闭旧连接" },
    });
    const run = async () => {
      try {
        try {
          sessionDomains(this.session).conversation.cancel();
        } catch {
          /* already closed */
        }
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            options.recoverConnection(this.session),
            new Promise<never>((_, reject) => {
              deadline = setTimeout(
                () => reject(new Error("关闭旧连接超时")),
                10_000,
              );
            }),
          ]);
        } catch (error) {
          this.logger.warn("恢复前关闭旧 ACP 通道失败", {
            sessionId,
            reason: String(error),
          });
          throw new RecoveryCleanupError("无法确认旧连接已关闭，停止恢复", {
            cause: error,
          });
        } finally {
          clearTimeout(deadline);
        }
        for (const [index, delay] of [1_000, 3_000, 10_000].entries()) {
          if (control.stopped || this.disposed || options.isClosing()) break;
          const attempt = index + 1;
          state.setState({
            recovery: {
              state: "reconnecting",
              attempt,
              reason: "正在重建连接并恢复原会话",
            },
          });
          if (!(immediate && index === 0))
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, delay);
              control.wake = () => {
                clearTimeout(timer);
                resolve();
              };
            });
          control.wake = undefined;
          if (control.stopped || this.disposed || options.isClosing()) break;
          this.logger.info("ACP 恢复尝试", {
            sessionId,
            attempt,
            agent: this.agentKey,
          });
          let replacement: SessionRuntime | null = null;
          try {
            replacement = await options.prepare(
              this,
              () => !control.stopped && !this.disposed && !options.isClosing(),
            );
            if (replacement) control.replacement = replacement.session;
            if (!replacement) throw new Error("重新建立 ACP 连接失败");
            if (control.stopped || this.disposed || options.isClosing())
              throw new Error("恢复已停止");
            this.logger.info("ACP 连接已重建，开始恢复原会话", {
              sessionId,
              attempt,
            });
            // 保留本地历史和草稿，只投影回放中的运行状态。
            const replayState: SessionEvent[] = [];
            const replayTasks: SessionEvent[] = [];
            await options.restore(replacement.session, {
              sessionId,
              workspacePath: this.cwd ?? this.workspacePath,
              modelId: desiredModel,
              modeId: desiredMode,
              configuration: desiredConfig,
              isCurrent: () =>
                !control.stopped && !this.disposed && !options.isClosing(),
              onReplay: (event) => {
                if (isTaskEvent(event)) replayTasks.push(event);
                if (!REPLAYED_CONTENT.has(event.type)) replayState.push(event);
              },
            });
            if (control.stopped || this.disposed || options.isClosing())
              throw new Error("恢复已停止");
            control.replacement = undefined;
            this.session = replacement.session;
            this.detachViews = options.attach(this);
            if (replayTasks.length)
              state.getState().replayTasks(sessionId, replayTasks);
            for (const event of replayState) {
              this.store.getState().handleEvent(event);
              this.status.getState().handleSessionEvent(event);
            }
            state
              .getState()
              .setSessionModels(
                this.session.models?.availableModels ?? [],
                this.session.models?.currentModelId ?? null,
              );
            state
              .getState()
              .setSessionConfig(this.session.configOptions ?? []);
            if (this.session.modes) {
              const mode = this.session.modes;
              state.getState().setSessionMeta({
                approvalMode: {
                  id: mode.currentModeId,
                  name:
                    mode.availableModes.find(
                      (item) => item.id === mode.currentModeId,
                    )?.name ?? mode.currentModeId,
                },
              });
            }
            this.recovering = false;
            state.getState().finishRecovery();
            this.logger.info("ACP 原会话恢复成功", { sessionId, attempt });
            return;
          } catch (error) {
            if (error instanceof RecoveryCleanupError) throw error;
            this.approval.getState().suspend();
            control.replacement = undefined;
            if (replacement) {
              replacement.disposed = true;
              await withDeadline(
                options.release(replacement.session, true),
                5_000,
                "候选连接无法退出，停止重试",
              );
            }
            this.logger.warn("ACP 原会话恢复失败", {
              sessionId,
              attempt,
              reason: String(error),
            });
            state.setState({
              recovery: {
                state: "reconnecting",
                attempt,
                reason: String(error),
              },
            });
          }
        }
        state.setState({
          isConnecting: false,
          recovery: {
            ...state.getState().recovery,
            state: control.stopped ? "stopped" : "failed",
          },
          queuePaused: true,
        });
      } catch (error) {
        this.logger.error("ACP 恢复未能完成进程清理", {
          sessionId,
          reason: String(error),
        });
        state.setState({
          isConnecting: false,
          recovery: { state: "failed", attempt: 0, reason: String(error) },
          queuePaused: true,
        });
      } finally {
        this.recovering = false;
        control.task = undefined;
      }
    };
    control.task = run();
    return control.task;
  }
}
