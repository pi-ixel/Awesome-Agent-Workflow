import { sessionDomains } from "../../agentRuntime/service.ts";
import type { HostAgentCommands, HostArchiveFiles } from "../../host/types.ts";
import type {
  ConfigurationRecord,
  ConfigurationScope,
} from "../../configuration/types.ts";
import type { AgentsService, AgentInitialized } from "../service.ts";
import type { AgentExtensionClient } from "../../../contracts/mcp/management.ts";
import type { AgentProtocolCheckOptions, AgentRuntimeMode } from "../types.ts";
import type { AgentProbeSessionFactory } from "../probe/types.ts";
import type {
  AgentAdapter,
  AgentLaunch,
} from "../registry/adapterTypes.ts";
import type { AcpTransport } from "../../host/types.ts";
import type { AcpConnectionService } from "../../acpConnection/service.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { bindAgentAdapters } from "../registry/registry.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import {
  agentSelectionKey,
  buildAgentLaunch,
  resolveConfiguredAgent,
} from "../registry/selection.ts";
import { createAgentConfiguration } from "../configuration/settings.ts";
import { createProtocolProbeStore } from "../probe/protocolProbeStore.ts";
import { createAgentTransport } from "../launch/agentTransport.ts";
import { runAgentProbe, testAgentConnection, type AgentProbeResources } from "../probe/agentProbe.ts";

interface ProbeTransportOwner {
  opening?: Promise<AcpTransport | null>;
  transport?: AcpTransport;
  session?: ReturnType<AgentProbeSessionFactory>;
  stopping?: Promise<void>;
}

const probeBusyMessage = "已有 ACP 诊断正在运行，请等待结束后重试";

export class DesktopAgents implements AgentsService {
  private readonly initialized = new Set<AgentInitialized>();
  registerInitialized(listener: AgentInitialized): () => void {
    this.initialized.add(listener);
    return () => { this.initialized.delete(listener); };
  }
  afterInitialize: AgentInitialized = async (adapter, launch, info) => {
    for (const listener of this.initialized) {
      if (this.lifecycle.signal.aborted) return;
      try { await listener(adapter, launch, info); }
      catch (error) { this.loggerFactory("agents").warn("Agent 初始化扩展失败", { error: String(error) }); }
    }
  };
  readonly service: AgentsService;
  private readonly lifecycle = new AbortController();
  private readonly adapters: readonly AgentAdapter[];
  private readonly probes = new Set<ProbeTransportOwner>();
  private probeSessions?: {
    readonly create: AgentProbeSessionFactory;
    readonly createTransport: AcpConnectionService["createTransport"];
    readonly lifecycle: AbortController;
  };
  private readonly preferences: ReturnType<typeof createAgentConfiguration>;
  private readonly configurationView;
  readonly configuration: AgentsService["configuration"];
  private readonly probeReports = createProtocolProbeStore();
  private readonly probeView = createSnapshotView(
    this.probeReports,
    (state) => ({
      isBusy: state.isBusy,
      phase: state.phase,
      step: state.step,
      probingAgentId: state.probingAgentId,
      result: state.result,
      resultsByAgent: state.resultsByAgent,
    }),
  );
  readonly probeState: AgentsService["probeState"] = this.probeView.snapshot;
  private probeGeneration = 0;
  private stopping?: Promise<void>;

  constructor(
    private readonly commands: HostAgentCommands,
    private readonly archives: HostArchiveFiles,
    scope: ConfigurationScope,
    readLegacy: () => ConfigurationRecord | null,
    private readonly loggerFactory = createLogger,
  ) {
    this.adapters = bindAgentAdapters(loggerFactory);
    this.preferences = createAgentConfiguration(
      scope,
      readLegacy,
      commands,
      this.lifecycle.signal,
      loggerFactory,
    );
    this.configurationView = createSnapshotView(this.preferences.store, (state) => ({
      codeagentRuntime: state.codeagentRuntime,
      activeAgentId: state.activeAgentId,
      agents: state.agents,
      discoveredAgents: state.discoveredAgents,
      isScanningAgents: state.isScanningAgents,
    }));
    this.configuration = this.configurationView.snapshot;
    const readSelectedId = () => this.selectedId;
    this.service = {
      registerInitialized: this.registerInitialized.bind(this),
      afterInitialize: this.afterInitialize,
      configuration: this.configuration,
      probeState: this.probeState,
      get selectedId() { return readSelectedId(); },
      selectionKey: this.selectionKey.bind(this),
      subscribeSelection: this.subscribeSelection.bind(this),
      subscribeLaunchConfiguration: this.subscribeLaunchConfiguration.bind(this),
      listBuiltins: this.listBuiltins.bind(this),
      resolve: this.resolve.bind(this),
      select: this.select.bind(this),
      addCustomAgent: this.addCustomAgent.bind(this),
      updateCustomAgent: this.updateCustomAgent.bind(this),
      removeCustomAgent: this.removeCustomAgent.bind(this),
      resetPreferences: this.resetPreferences.bind(this),
      executableConfiguration: this.executableConfiguration.bind(this),
      buildLaunch: this.buildLaunch.bind(this),
      openTransport: this.openTransport.bind(this),
      readArchive: this.readArchive.bind(this),
      deleteSession: this.deleteSession.bind(this),
      canDeleteSession: this.canDeleteSession.bind(this),
      readHistoryEvidence: this.readHistoryEvidence.bind(this),
      scan: this.scan.bind(this),
      registerProbeSessions: this.registerProbeSessions.bind(this),
      testConnection: this.testConnection.bind(this),
      runMcpExtension: this.runMcpExtension.bind(this),
      runProtocolCheck: this.runProtocolCheck.bind(this),
      shutdown: this.shutdown.bind(this),
    };
  }

  canDeleteSession(agentKey: string): boolean {
    try {
      const identity: unknown = JSON.parse(agentKey);
      return (
        Array.isArray(identity) &&
        typeof identity[0] === "string" &&
        !!this.resolve(identity[0])?.deleteSession &&
        !!this.archives.deleteAgentSession
      );
    } catch {
      return false;
    }
  }

  async deleteSession(
    agentKey: string,
    workspacePath: string,
    sessionId: string,
  ): Promise<void> {
    const identity: unknown = JSON.parse(agentKey);
    if (!Array.isArray(identity) || typeof identity[0] !== "string")
      throw new Error("此 Agent 不支持彻底删除会话");
    const launch = identity[1] as AgentLaunch | undefined;
    const adapter = this.resolve(identity[0]);
    if (
      !launch ||
      !Array.isArray(launch.command) ||
      launch.command.length === 0 ||
      !launch.command.every((part) => typeof part === "string") ||
      !launch.extraEnv ||
      typeof launch.extraEnv !== "object" ||
      !adapter?.deleteSession
    )
      throw new Error("无法核验会话所属的 Agent 启动配置");
    await adapter.deleteSession(
      { ...this.archives, ...this.commands },
      { ...launch, cwd: workspacePath },
      sessionId,
    );
  }

  initialize(): Promise<void> {
    return this.preferences.initialize();
  }

  get selectedId(): string {
    return this.configuration.getState().activeAgentId;
  }
  selectionKey(toolPaths: object, agentId?: string): string {
    return agentSelectionKey(this.preferences.store.getState(), toolPaths, this.adapters, agentId);
  }
  subscribeLaunchConfiguration(listener: () => void): () => void {
    let previous = this.preferences.store.getState();
    let previousKey = this.selectionKey({});
    return this.configuration.subscribe(() => {
      const state = this.preferences.store.getState();
      // 设置里也保存未应用的路径草稿，只有生效的启动命令变化才触发预热。
      const key = this.selectionKey({});
      const changed =
        key !== previousKey ||
        state.agents !== previous.agents ||
        state.discoveredAgents !== previous.discoveredAgents;
      previous = state;
      previousKey = key;
      if (changed) listener();
    });
  }
  subscribeSelection(listener: () => void): () => void {
    let id = this.selectedId;
    let adapter = this.resolve(id);
    return this.configuration.subscribe(() => {
      const nextId = this.selectedId;
      const nextAdapter = this.resolve(nextId);
      if (
        id === nextId &&
        adapter?.skillInstallation === nextAdapter?.skillInstallation
      )
        return;
      id = nextId;
      adapter = nextAdapter;
      listener();
    });
  }
  listBuiltins(): readonly AgentAdapter[] {
    return this.adapters;
  }
  resolve(id = this.selectedId, runtimeId?: string): AgentAdapter | null {
    const adapter = resolveConfiguredAgent(
      this.configuration.getState(),
      id,
      this.adapters,
    );
    if (!adapter || (runtimeId !== "acp" && runtimeId !== "sdk")) return adapter;
    const candidate = this.configurationFor(adapter, runtimeId);
    if (!candidate?.runtime) return adapter;
    return {
      ...adapter,
      configuredExecutable: () => candidate.value.trim() || undefined,
    };
  }
  select(id: string): void {
    this.lifecycle.signal.throwIfAborted();
    this.preferences.store.getState().setActiveAgentId(id);
  }
  addCustomAgent(name: string, commandText: string, supportsCustomAnswers?: boolean): string | null {
    return this.preferences.store.getState().addCustomAgent(name, commandText, supportsCustomAnswers);
  }
  updateCustomAgent(id: string, name: string, commandText: string, supportsCustomAnswers?: boolean): string | null {
    return this.preferences.store.getState().updateCustomAgent(id, name, commandText, supportsCustomAnswers);
  }
  removeCustomAgent(id: string): void {
    this.preferences.store.getState().removeCustomAgent(id);
  }
  resetPreferences(): void {
    this.preferences.store.getState().resetToDefaults();
  }
  executableConfiguration(id: string, mode?: AgentRuntimeMode) {
    return this.configurationFor(this.resolve(id), mode);
  }
  private configurationFor(adapter: AgentAdapter | null, mode?: AgentRuntimeMode) {
    return adapter?.executableConfiguration?.(
      this.preferences.store.getState(),
      {
        commands: this.commands,
        signal: this.lifecycle.signal,
        createLogger: this.loggerFactory,
      },
      mode,
    );
  }
  buildLaunch(
    adapter: AgentAdapter,
    toolPaths: object,
    workspacePath: string | null,
  ): AgentLaunch {
    return buildAgentLaunch(
      adapter,
      this.preferences.store.getState(),
      toolPaths,
      workspacePath,
    );
  }
  openTransport(
    adapter: AgentAdapter,
    launch: AgentLaunch,
    options?: { isolated?: boolean },
  ): Promise<AcpTransport | null> {
    this.lifecycle.signal.throwIfAborted();
    const factory = this.probeSessions;
    if (!factory) throw new Error("ACP 连接服务尚未就绪");
    return createAgentTransport(launch, {
      isolated: options?.isolated,
      adapter,
      commands: this.commands,
      signal: this.lifecycle.signal,
      createTransport: (options) => factory.createTransport(options),
    });
  }

  async readHistoryEvidence(adapter: AgentAdapter, sessionId: string, cwd: string) {
    this.lifecycle.signal.throwIfAborted();
    const evidence = await adapter.readHistoryEvidence?.(this.archives, sessionId, cwd);
    this.lifecycle.signal.throwIfAborted();
    return evidence ?? null;
  }
  async readArchive(adapter: AgentAdapter, sessionId: string, workspacePath: string) {
    const { signal } = this.lifecycle;
    signal.throwIfAborted();
    const events = await adapter.readArchive?.(this.archives, sessionId, workspacePath);
    signal.throwIfAborted();
    return events ?? [];
  }
  async scan(): Promise<void> {
    await this.preferences.store
      .getState()
      .scanNativeAgents(this.commands, this.lifecycle.signal);
  }

  registerProbeSessions(create: AgentProbeSessionFactory, createTransport: AcpConnectionService["createTransport"]): () => Promise<void> {
    this.lifecycle.signal.throwIfAborted();
    if (this.probeSessions) throw new Error("Agent 探查会话工厂已注册");
    const owner = { create, createTransport, lifecycle: new AbortController() };
    this.probeSessions = owner;
    return async () => {
      if (this.probeSessions !== owner) return;
      this.probeSessions = undefined;
      owner.lifecycle.abort();
      this.probeGeneration++;
      try {
        await this.stopProbes();
      } finally {
        const report = this.probeReports.getState();
        if (report.phase === "probing") report.cancel();
        else this.probeReports.setState({ isBusy: false });
      }
    };
  }
  async testConnection(
    id: string,
    toolPaths: object,
    onStep?: (step: string) => void,
  ) {
    const adapter = this.resolve(id, "acp");
    if (!adapter) return { ok: false, message: "未找到目标 Agent", stderr: "" };
    if (!this.probeSessions)
      return { ok: false, message: "ACP 探查服务尚未就绪", stderr: "" };
    const { isBusy, phase } = this.probeReports.getState();
    if (isBusy || phase === "probing")
      return { ok: false, message: probeBusyMessage, stderr: "" };
    const executable = adapter.configuredExecutable?.(
      this.preferences.store.getState(),
      toolPaths,
    );
    return this.withProbe((resources) =>
      testAgentConnection(adapter, { ...resources, executablePath: executable, onStep }),
    );
  }
  runMcpExtension<T>(
    id: string,
    toolPaths: object,
    run: (client: AgentExtensionClient) => Promise<T>,
  ): Promise<T> {
    const adapter = this.resolve(id);
    if (
      (this.configurationFor(adapter)?.runtime?.value ?? "acp") !== "acp"
    )
      return Promise.reject(
        new Error("SDK 未提供会话级 MCP 管理，未启动其他连接"),
      );
    if (!adapter?.mcpManagement)
      return Promise.reject(new Error("此 Agent 暂未提供 MCP 管理"));
    return this.withProbe(async (resources) => {
      const launch = this.buildLaunch(adapter, toolPaths, null);
      const transport = await resources.createTransport(launch, adapter);
      if (!transport) throw new Error("无法启动 Agent");
      const lease = resources.createLease(
        transport,
        adapter.maxConcurrentRequests ?? 1,
        {
          clientInfo: adapter.clientInfo,
          requestTimeoutMs: 15_000,
        },
        adapter.diagnosticPrivacy,
      );
      try {
        const session = lease.openSession();
        const handshake = await sessionDomains(session).connection.initialize();
        await this.afterInitialize(adapter, launch, handshake);
        const request = sessionDomains(session).tools.requestExtension;
        if (!request) throw new Error("当前 ACP 连接不支持扩展请求");
        return await run({
          capabilities: handshake.agentCapabilities,
          request: (method, params) => request(method, params, 15_000),
        });
      } finally {
        await lease.release();
      }
    });
  }

  async runProtocolCheck(
    id: string,
    options: AgentProtocolCheckOptions,
  ): Promise<void> {
    if (this.lifecycle.signal.aborted) return;
    const adapter = this.resolve(id, "acp");
    const report = this.probeReports.getState();
    if (!adapter || report.isBusy || report.phase === "probing") return;
    const generation = ++this.probeGeneration;
    const current = () =>
      !this.lifecycle.signal.aborted && generation === this.probeGeneration;
    report.begin(id);
    const startedAt = new Date().toISOString();
    try {
      const result = await this.withProbe((resources) =>
        runAgentProbe(adapter, {
          ...resources,
          cwd: options.cwd,
          depth: options.depth,
          onStep: (step) => {
            if (current()) report.setStep(step);
          },
          executablePath: adapter.configuredExecutable?.(
            this.preferences.store.getState(),
            options.toolPaths,
          ),
        }),
      );
      if (current()) report.finish(result);
    } catch (error) {
      if (current())
        report.finish({
          agentId: id,
          agentLabel: adapter.displayName,
          depth: options.depth,
          startedAt,
          elapsedMs: 0,
          ok: false,
          failedStep: "探查执行",
          failureReason: error instanceof Error ? error.message : String(error),
          protocolVersion: null,
          agentName: null,
          agentVersion: null,
          capabilities: null,
          models: null,
          modes: null,
          list: null,
          closeAck: null,
          events: {
            eventTypeCounts: {},
            toolKindCounts: {},
            rawMethodCounts: {},
          },
          permissionRequests: 0,
          questionRequests: 0,
          prompts: [],
        });
    }
  }

  private async withProbe<T>(
    run: (resources: AgentProbeResources) => Promise<T>,
  ): Promise<T> {
    this.lifecycle.signal.throwIfAborted();
    const factory = this.probeSessions;
    if (!factory) throw new Error("ACP 探查服务尚未就绪");
    const signal = factory.lifecycle.signal;
    signal.throwIfAborted();
    if (this.probes.size) throw new Error(probeBusyMessage);
    const owned: ProbeTransportOwner = {};
    this.probes.add(owned);
    try {
      this.probeReports.setState({ isBusy: true });
      return await run({
        signal,
        afterInitialize: this.afterInitialize,
        createLease: (...args) => {
          signal.throwIfAborted();
          return (owned.session = factory.create(...args));
        },
        createTransport: async (launch, adapter) => {
          signal.throwIfAborted();
          owned.opening = createAgentTransport(launch, {
            adapter,
            isolated: true,
            commands: this.commands,
            signal,
            createTransport: (options) =>
              factory.createTransport(options, "diagnostic"),
          });
          const transport = await owned.opening;
          owned.transport = transport ?? undefined;
          if (signal.aborted) await this.stopProbe(owned);
          signal.throwIfAborted();
          return transport;
        },
      });
    } finally {
      this.probes.delete(owned);
      if (!signal.aborted) this.probeReports.setState({ isBusy: false });
    }
  }

  private stopProbe(owned: ProbeTransportOwner): Promise<void> {
    return (owned.stopping ??= (async () => {
      if (owned.session) return owned.session.release(true);
      const transport =
        owned.transport ?? (await owned.opening?.catch(() => null));
      if (!transport) return;
      if (!transport.isClosed) await transport.kill();
      await transport.dispose?.();
    })());
  }

  private async stopProbes(): Promise<void> {
    const outcomes = await Promise.allSettled(
      [...this.probes].map((probe) => this.stopProbe(probe)),
    );
    const failures = outcomes.flatMap((outcome) =>
      outcome.status === "rejected" ? [outcome.reason as unknown] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, "Agent 探查清理失败");
  }

  shutdown(): Promise<void> {
    return (this.stopping ??= (async () => {
      this.lifecycle.abort();
      this.initialized.clear();
      this.probeSessions?.lifecycle.abort();
      this.configurationView.dispose();
      this.probeView.dispose();
      this.preferences.clear();
      this.probeReports.getState().reset();
      await this.stopProbes();
    })());
  }
}
