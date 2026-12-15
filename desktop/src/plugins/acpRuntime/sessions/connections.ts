import type { HistoryCheck } from "../../agentRuntime/types.ts";
import { supportsRelatedDirectories } from "../../agentRuntime/service.ts";
import type { AcpSessionPort } from "../types.ts";
import type {
  AcpConnectionPort,
  AcpSharedConnectionPoolPort,
} from "../../acpConnection/types.ts";
import type { AcpConnectionInternals } from "../../acpConnection/service.ts";
import { AcpUnconfirmedCleanupError } from "../../acpConnection/service.ts";
import type {
  AcpProtocolResources,
  AcpProtocolRestoreOptions,
  AcpProtocolSessionOptions,
  AcpConnectionPreparationEvent,
} from "../types.ts";
import type { AgentAdapter } from "../../agents/types.ts";
import type { AgentsService } from "../../agents/service.ts";
import { AcpSessionPool } from "./AcpSessionPool.ts";
import { createAcpSession } from "./channelSession.ts";
import { readCatalogHistory } from "../catalog/catalogHistory.ts";
import { diagnosticProbeFor } from "../protocol/diagnosticProbe.ts";
import type { Logger } from "../../../shared/logging/logger.ts";
import type { AgentLaunch } from "../../agents/types.ts";
import type { IsolatedSessionLease } from "../service.ts";
import type { AcpSessionOptions } from "../types.ts";
import { bindAcpSession } from "./channelSession.ts";

/** 每个运行时实例持有自己的连接池、Agent 选择与会话租约索引。 */
export class RuntimeConnections implements AcpProtocolResources {
  private pool?: AcpSessionPool;
  private shared?: AcpSharedConnectionPoolPort;
  private readonly configAgents = new Map<string,string>();
  private readonly configurations = new Map<string, AcpSessionPool>();
  private readonly preparationObservers = new Map<
    string,
    (event: AcpConnectionPreparationEvent) => void
  >();
  private adapter?: AgentAdapter;
  private candidate?: {
    readonly revision: number;
    readonly adapter: AgentAdapter;
    readonly pool: AcpSessionPool;
    readonly key: string;
    session?: AcpSessionPort;
  };
  private selected?: NonNullable<AcpProtocolResources["selection"]>;
  private selectionNeedsUpdate = false;
  private sessions = new WeakMap<AcpSessionPort, AcpSessionPool>();
  private readonly ordinary = new Set<AcpSessionPort>();
  private closing?: Promise<void>;
  private disposed = false;
  private readonly isolated = new Set<() => Promise<void>>();
  private sharedPool(factory: () => Promise<AcpConnectionPort>, key: string) {
    return this.shared ??= this.base.createPool(factory, key);
  }

  async openIsolated(adapter: AgentAdapter, launch: AgentLaunch, options: AcpSessionOptions): Promise<IsolatedSessionLease> {
    this.assertOpen();
    const key = `isolated:${crypto.randomUUID()}`;
    const factory = async () => {
      const transport = await this.agents.openTransport(adapter, launch, { isolated: true });
      if (!transport) throw new Error("当前环境无法启动独立 Agent");
      try { return this.base.createConnection(transport, adapter.maxConcurrentRequests ?? 1, adapter.diagnosticPrivacy); }
      catch (cause) { const cleanup = async () => { await transport.kill(); await transport.dispose?.(); }; try { await cleanup(); } catch (failure) { throw new AcpUnconfirmedCleanupError(failure, cleanup); } throw cause; }
    };
    this.shared = this.sharedPool(factory, key);
    const pool = this.shared.scope(key, factory);
    if (!pool.acquireChannel || !this.shared.retireConfiguration) throw new Error("当前运行时不支持独立配置回收");
    const lease = await pool.acquireChannel({ background: true });
    const { session } = bindAcpSession({ openChannel: () => lease }, { ...options, agentId: adapter.id, clientInfo: adapter.clientInfo, dialect: adapter.createDialect?.({}) }, this.logger);
    let disposing: Promise<void> | undefined;
    const dispose = () => disposing ??= (async () => {
      try { await session.closeSession(); } finally {
        await lease.release(() => Promise.resolve());
        await this.shared?.retireConfiguration?.(key);
        this.isolated.delete(dispose);
      }
    })();
    this.isolated.add(dispose);
    return { session, request: (method, params) => lease.port.request(method, params, { timeoutMs: 15000 }), dispose };
  }

  constructor(
    private readonly base: AcpConnectionInternals,
    private readonly agents: Pick<
      AgentsService,
      "selectedId" | "buildLaunch" | "openTransport" | "afterInitialize"
    >,
    private readonly logger: Logger,
    private readonly supportsCustomAnswers: (agentId: string) => boolean = () =>
      false,
  ) {}

  get selection() {
    return this.disposed ? undefined : this.selected;
  }

  private assertOpen(): void {
    if (this.disposed || this.closing)
      throw new Error("ACP runtime is stopping");
  }

  private factory(
    adapter: AgentAdapter,
    toolPaths: object,
    onConnection?: (event: AcpConnectionPreparationEvent) => void,
  ) {
    const launch = this.agents.buildLaunch(adapter, toolPaths, null);
    return async (): Promise<AcpConnectionPort> => {
      const notify = (event: AcpConnectionPreparationEvent) => {
        try {
          onConnection?.(event);
        } catch {
          /* Observers must not affect connection lifecycle. */
        }
      };
      notify({ kind: "starting" });
      try {
        const transport = await this.agents.openTransport(adapter, launch);
        if (!transport) throw new Error("当前环境无法启动 agent 进程");
        let connection: AcpConnectionPort;
        try {
          connection = this.base.createConnection(
            transport,
            adapter.maxConcurrentRequests ?? 1,
            adapter.diagnosticPrivacy,
          );
        } catch (error) {
          const cleanup = async () => {
            await transport.kill();
            await transport.dispose?.();
          };
          try {
            await cleanup();
          } catch (failure) {
            throw new AcpUnconfirmedCleanupError(failure, cleanup);
          }
          throw error;
        }
        try {
          const handshake = createAcpSession(
            connection,
            {
              agentId: adapter.id,
              clientInfo: adapter.clientInfo,
              onElicitation: () => Promise.resolve({ action: "cancel" }),
            },
            this.logger,
          );
          notify({ kind: "handshake" });
          const negotiated = await handshake.initialize({ timeoutMs: 30_000 });
          await this.agents.afterInitialize?.(adapter, launch, negotiated);
          await handshake.closeSession();
          connection.configureDiagnosticProbe(diagnosticProbeFor(negotiated));
          notify({ kind: "ready" });
          return connection;
        } catch (error) {
          const cleanup = () => this.base.releaseConnection(connection, true);
          try {
            await cleanup();
          } catch (failure) {
            throw new AcpUnconfirmedCleanupError(failure, cleanup);
          }
          throw error;
        }
      } catch (error) {
        notify({
          kind: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    };
  }

  private configured(adapter: AgentAdapter, toolPaths: object) {
    const launch = this.agents.buildLaunch(adapter, toolPaths, null);
    const key = JSON.stringify([
      adapter.id,
      launch,
      adapter.clientInfo,
      adapter.maxConcurrentRequests ?? 1,
    ]);
    const factory = this.factory(adapter, toolPaths, (event) =>
      this.preparationObservers.get(key)?.(event),
    );
    this.shared = this.sharedPool(factory, key);
    let pool = this.configurations.get(key);
    if (!pool) {
      pool = new AcpSessionPool(this.shared.scope(key, factory), this.logger);
      this.configurations.set(key, pool);
      this.configAgents.set(key,adapter.id);
    }
    return { key, pool };
  }

  async prepare(
    adapter: AgentAdapter,
    agentKey: string,
    toolPaths: object,
  ): Promise<void> {
    this.assertOpen();
    if (!this.pool) {
      const configured = this.configured(adapter, toolPaths);
      this.pool = configured.pool;
      this.shared!.selectConfiguration(configured.key);
      this.adapter = adapter;
      this.setSelection(agentKey, this.agents.selectedId);
    }
    const pool = this.poolFor(agentKey);
    await pool.connections.warm();
    this.assertOpen();
    if (this.poolFor(agentKey) !== pool)
      throw new Error("ACP connection pool changed");
  }

  private poolFor(agentKey: string): AcpSessionPool {
    if (
      !this.pool ||
      this.selectionNeedsUpdate ||
      this.selected?.agentKey !== agentKey
    )
      throw new Error("Agent 配置已改变，请重新切换 Agent 后重试");
    return this.pool;
  }

  async prepareSwitch(
    adapter: AgentAdapter,
    toolPaths: object,
    onConnection?: (event: AcpConnectionPreparationEvent) => void,
  ): Promise<number> {
    this.assertOpen();
    const configured = this.configured(adapter, toolPaths);
    if (onConnection)
      this.preparationObservers.set(configured.key, onConnection);
    try {
      const revision = await this.shared!.prepareConfiguration(
        configured.key,
        this.factory(adapter, toolPaths, (event) =>
          this.preparationObservers.get(configured.key)?.(event),
        ),
      );
      this.candidate = {
        revision,
        adapter,
        pool: configured.pool,
        key: configured.key,
      };
      return revision;
    } catch (error) {
      this.preparationObservers.delete(configured.key);
      throw error;
    }
  }

  async openCandidate(revision: number, options: AcpProtocolSessionOptions) {
    this.assertOpen();
    const candidate = this.candidate;
    if (candidate?.revision !== revision) throw new Error("切换已失效");
    const session = await candidate.pool.acquireSession(
      this.sessionOptions(candidate.adapter, options),
    );
    if (candidate !== this.candidate || this.closing || this.disposed || candidate.session) {
      await candidate.pool.release(session);
      throw new Error("切换已失效");
    }
    // 暂不加入旧的普通租约集合，避免提交清理时把刚恢复的会话一并释放。
    candidate.session = session;
    this.sessions.set(session, candidate.pool);
    return session;
  }

  /** 其他项目的代表会话仅用于抽查，核对后立即归还租约。 */
  async checkHistory(revision: number, sample: HistoryCheck) {
    const candidate = this.candidate;
    if (candidate?.revision !== revision) throw new Error("切换已失效");
    const session = await candidate.pool.acquireSession(this.sessionOptions(candidate.adapter, {
      background: true,
      requestTimeoutMs: 15_000,
      onQuestion: () => Promise.resolve(null),
      onPermissionRequest: () => Promise.resolve({ outcome: "cancelled" }),
    }));
    try {
      await session.initialize({ timeoutMs: 15_000 });
      if (!session.agentInfo?.agentCapabilities.loadSession)
        throw new Error("该版本未声明恢复会话能力");
      if (sample.additionalDirectories?.length && !supportsRelatedDirectories(session))
        throw new Error("当前运行方式不支持隔离的关联目录");
      await session.loadSession(sample.sessionId, sample.cwd);
      if (session.sessionId !== sample.sessionId)
        throw new Error("原会话身份不一致");
    } finally {
      await candidate.pool.release(session);
    }
  }

  private async discardOrdinary(only?: AcpSessionPool) {
    await Promise.all(
      [...this.ordinary].map(async (session) => {
        const pool = this.sessions.get(session);
        if (only && pool !== only) return;
        this.sessions.delete(session);
        this.ordinary.delete(session);
        await pool?.discard(session);
      }),
    );
  }

  async commitSwitch(revision: number, publish?: () => void): Promise<void> {
    this.assertOpen();
    const candidate = this.candidate;
    if (candidate?.revision !== revision)
      throw new Error("ACP switch is not ready or is superseded");
    this.selectionNeedsUpdate = true;
    try {
      // 项目层已请求停止普通会话；这里只归还其租约，保留任务通道。
      if (!publish) await this.discardOrdinary();
      await this.shared!.commitSwitch(revision, publish);
      if (publish) await this.discardOrdinary();
      if (candidate.session) this.ordinary.add(candidate.session);
      this.pool = candidate.pool;
      this.adapter = candidate.adapter;
      this.candidate = undefined;
    } catch (error) {
      this.selectionNeedsUpdate = false;
      throw error;
    } finally {
      this.preparationObservers.delete(candidate.key);
    }
  }

  async abortSwitch(revision: number): Promise<void> {
    await this.shared?.abortSwitch(revision);
    if (this.candidate?.revision === revision) {
      this.preparationObservers.delete(this.candidate.key);
      this.candidate = undefined;
    }
  }

  setSelection(agentKey: string, agentId: string): void {
    this.assertOpen();
    this.selected = Object.freeze({ agentKey, agentId });
    this.selectionNeedsUpdate = false;
  }

  async open(
    agentKey: string,
    options: AcpProtocolSessionOptions = {},
  ): Promise<AcpSessionPort> {
    this.assertOpen();
    const pool = this.poolFor(agentKey);
    const session = await pool.acquireSession(
      this.sessionOptions(this.adapter, options),
    );
    if (
      this.disposed ||
      this.closing ||
      this.pool !== pool ||
      this.selectionNeedsUpdate ||
      this.selected?.agentKey !== agentKey
    ) {
      await pool.release(session);
      throw new Error("ACP 会话所属配置已切换或关闭");
    }
    this.sessions.set(session, pool);
    this.ordinary.add(session);
    return session;
  }

  /** A bound background task must not prepare or replace the foreground pool. */
  async openBackground(
    adapter: AgentAdapter,
    toolPaths: object,
    options: AcpProtocolSessionOptions,
  ): Promise<AcpSessionPort> {
    this.assertOpen();
    const { pool } = this.configured(adapter, toolPaths);
    const session = await pool.acquireSession(
      this.sessionOptions(adapter, options),
    );
    if (this.disposed || this.closing) {
      await pool.release(session);
      this.assertOpen();
    }
    this.sessions.set(session, pool);
    return session;
  }

  openModelProbe(source: AcpSessionPort, adapter: AgentAdapter): AcpSessionPort {
    this.assertOpen();
    const pool = this.sessions.get(source);
    if (!source.isInitialized || !pool)
      throw new Error("当前会话的 ACP 连接尚未就绪");
    return pool.openModelProbe(
      source,
      this.sessionOptions(adapter, {
        background: true,
        requestTimeoutMs: 15_000,
        onQuestion: () => Promise.resolve(null),
        onPermissionRequest: () => Promise.resolve({ outcome: "cancelled" }),
      }),
    );
  }

  private sessionOptions(
    adapter: AgentAdapter | undefined,
    options: AcpProtocolSessionOptions,
  ) {
    const { onQuestion, ...sessionOptions } = options;
    const agentId = adapter?.id;
    return {
      ...sessionOptions,
      agentId,
      processConfigRevision: adapter?.mcpManagement?.native?.processConfig?.revision,
      supportsCustomAnswers:
        agentId === undefined
          ? undefined
          : () => this.supportsCustomAnswers(agentId),
      clientInfo: adapter?.clientInfo,
      cancellationGraceMs: adapter?.cancellationGraceMs,
      dialect: adapter?.createDialect?.({ onQuestion }),
      onElicitation:
        options.onElicitation ?? (() => Promise.resolve({ action: "cancel" })),
    };
  }

  has(session: AcpSessionPort): boolean {
    return this.sessions.has(session);
  }

  readProjectHistory(
    session: AcpSessionPort,
    workspacePath: string,
    isCurrent: () => boolean,
  ) {
    return readCatalogHistory(session, workspacePath, isCurrent);
  }

  promote(session: AcpSessionPort): void {
    this.sessions.get(session)?.promote(session);
  }

  async release(
    session: AcpSessionPort,
    options?: { forReload?: boolean },
  ): Promise<void> {
    const pool = this.sessions.get(session);
    // 切换关联失败时保留原通道，以便同一条会话重试关闭。
    if (pool && options?.forReload) await session.closeRemoteForReload?.();
    this.sessions.delete(session);
    this.ordinary.delete(session);
    await pool?.release(session);
  }

  async recover(session: AcpSessionPort): Promise<void> {
    const pool = this.sessions.get(session);
    if (!pool) throw new Error("会话不属于当前连接池");
    await pool.recover(session);
  }

  async restore(
    session: AcpSessionPort,
    options: AcpProtocolRestoreOptions,
  ): Promise<void> {
    const checkCurrent = () => {
      this.assertOpen();
      if (!this.has(session) || !options.isCurrent())
        throw new Error("恢复已停止");
    };
    checkCurrent();
    if (session.agentInfo?.agentCapabilities.loadSession !== true)
      throw new Error("Agent 未声明恢复原会话的能力");
    const stopReplay = session.onEvent(options.onReplay);
    try {
      await session.loadSession(
        options.sessionId,
        options.workspacePath,
        options.mcpServers?.length ||
          options.additionalDirectories !== undefined ||
          options.scopeReload
          ? {
              mcpServers: options.mcpServers,
              additionalDirectories: options.additionalDirectories,
              scopeReload: options.scopeReload,
            }
          : undefined,
      );
    } finally {
      stopReplay();
    }
    checkCurrent();
    const { modelId, modeId } = options;
    if (
      modelId &&
      session.models?.currentModelId !== modelId &&
      session.models?.availableModels.some((model) => model.modelId === modelId)
    ) {
      await session.setModel(modelId);
      checkCurrent();
    }
    for (const config of options.configuration) {
      if (config.category === "model") continue;
      const current = session.configOptions.find(
        (entry) => entry.id === config.id,
      );
      if (
        current &&
        current.currentValue !== config.currentValue &&
        current.options.some((option) => option.value === config.currentValue)
      ) {
        await session.setConfigOption(config.id, config.currentValue);
        checkCurrent();
      }
    }
    if (
      modeId &&
      session.modes?.currentModeId !== modeId &&
      session.modes?.availableModes.some((mode) => mode.id === modeId)
    ) {
      await session.setMode(modeId);
      checkCurrent();
    }
  }

  async retireAgent(agentId: string) {
    if (!this.shared?.retireConfiguration) return;
    for (const [key, id] of this.configAgents) {
      if (id !== agentId) continue;
      const pool = this.configurations.get(key);
      if (pool) await this.discardOrdinary(pool);
      await this.shared.retireConfiguration(key);
      if (this.pool === this.configurations.get(key)) {
        this.pool = undefined;
        this.adapter = undefined;
        this.selected = undefined;
      }
      this.configurations.delete(key);
      this.configAgents.delete(key);
    }
  }

  close(options?: { force?: boolean }): Promise<void> {
    if (this.closing) return this.closing;
    if (!this.shared) return Promise.resolve();
    this.closing = this.shared.shutdown(options).finally(() => {
      this.pool = undefined;
      this.shared = undefined;
      this.configurations.clear();
      this.configAgents.clear();
      this.preparationObservers.clear();
      this.adapter = undefined;
      this.candidate = undefined;
      this.selected = undefined;
      this.selectionNeedsUpdate = false;
      this.sessions = new WeakMap();
      this.ordinary.clear();
      this.closing = undefined;
    });
    return this.closing;
  }

  async dispose(options?: { force?: boolean }): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.isolated].map((dispose) => dispose()));
    await this.close(options);
  }
}
