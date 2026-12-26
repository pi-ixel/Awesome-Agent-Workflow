import type {
  AcpChannel,
  AcpConnectionDiagnostic,
  AcpDiagnosticProbePlan,
  AcpProbeResult,
  AcpChannelOptions,
  AcpConnectionPort,
  AcpSessionConnection,
  NotificationHandler,
  ServerRequestHandler,
} from "../types.ts";
import {
  JsonRpcConnection,
  type JsonRpcConnectionOptions,
} from "../protocol/JsonRpcConnection.ts";
import type { AcpTransport } from "../../host/types.ts";
import {
  AcpClosedError,
  AcpMethodNotFoundError,
  AcpResponseError,
  AcpTimeoutError,
} from "../protocol/errors.ts";
import { RequestScheduler } from "../pool/RequestScheduler.ts";
import { parseElicitationForm } from "../../../contracts/acp/elicitation.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import { ACP_FORK_WAIT_MS } from "../../../contracts/acp/protocol.ts";
import { withDeadline } from "../../../shared/asyncDeadline.ts";

type Channel = {
  id?: string;
  ready?: boolean;
  activePrompts?: number;
  cwd?: string;
  project?: AcpChannelOptions["project"];
  notification?: NotificationHandler;
  server?: ServerRequestHandler;
  failed?: (reason: string) => void;
  background: boolean;
  elicitation: boolean;
  closed: boolean;
  closing: boolean;
  controller: AbortController;
};
let turnOrdinal = 0;

interface TurnActivity {
  readonly session: { readonly scope: string; readonly sessionId: string };
  readonly ordinal: number;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

/** Owns one transport and routes isolated protocol session channels. */
export class AcpConnection implements AcpConnectionPort {
  private initialized = false;
  private creatingForks = 0;
  private diagnosticProbePlan?: AcpDiagnosticProbePlan;
  private lastProbe: AcpProbeResult | null = null;
  private probing?: Promise<AcpProbeResult>;
  private readonly rpc: JsonRpcConnection;
  private readonly scheduler: RequestScheduler;
  private readonly channels = new Set<Channel>();
  private readonly routes = new Map<string, Channel>();
  private readonly early: Array<[string, Readonly<Record<string, unknown>>]> =
    [];
  private initializing?: Promise<unknown>;
  private handshakeSignature?: string;
  private admissionError?: Error;
  private stopping = false;
  private creating = 0;
  private creatingModelProbes = 0;
  private failureReason?: Error;
  private readonly failureListeners = new Set<(reason: Error) => void>();
  onUnavailable(listener: (reason: Error) => void): () => void {
    this.failureListeners.add(listener);
    const error = this.failureReason ?? this.admissionError;
    if (error) listener(error);
    return () => {
      this.failureListeners.delete(listener);
    };
  }
  private reportUnavailable(error: Error): void {
    for (const listener of this.failureListeners) {
      try {
        listener(error);
      } catch {
        /* Isolate resource observers. */
      }
    }
  }
  get available(): boolean {
    return !this.stopping && !this.failureReason && !this.admissionError;
  }
  get idleRequestRevision(): number | undefined {
    return this.scheduler.idleRequestRevision;
  }

  canAdmit(background: boolean): boolean {
    return this.available && this.scheduler.canAdmit(background);
  }

  canAdmitSoon(background: boolean): boolean {
    return this.available && this.scheduler.canAdmitSoon(background);
  }

  whenIdle(): Promise<void> {
    return this.scheduler.whenIdle();
  }

  whenReleased(): Promise<void> {
    return this.scheduler.whenReleased();
  }

  get runningRequests(): number {
    return this.scheduler.runningRequests;
  }
  get boundSessions(): number {
    return this.channels.size;
  }
  /** Session-only counters for diagnostics; temporary channels are excluded. */
  get diagnosticSessions(): AcpConnectionDiagnostic["sessions"] {
    return [...this.routes.entries()]
      .filter(([, channel]) => !channel.closed)
      .map(([id, channel]) => ({
        id,
        running: (channel.activePrompts ?? 0) > 0,
        state: channel.ready ? "ready" as const : "loading" as const,
        ...(channel.project ? { project: channel.project } : {}),
      }));
  }
  get diagnosticSnapshot(): AcpConnectionDiagnostic {
    return {
      id: this.rpc.id,
      ...(this.transport.processHandle === undefined ? {} : { processHandle: this.transport.processHandle }),
      state: this.stopping
        ? "closing"
        : this.failureReason || this.admissionError
          ? "failed"
          : this.initialized
            ? "ready"
            : "initializing",
      sessions: this.diagnosticSessions,
      probe: this.lastProbe,
    };
  }
  configureDiagnosticProbe(plan: AcpDiagnosticProbePlan): void {
    this.diagnosticProbePlan = plan;
  }
  probe(timeoutMs = 5000): Promise<AcpProbeResult> {
    if (this.probing) return this.probing;
    const finish = (result: Omit<AcpProbeResult, "at">): AcpProbeResult =>
      (this.lastProbe = { at: Date.now(), ...result });
    if (!this.available || !this.initialized || !this.diagnosticProbePlan)
      return Promise.resolve(finish({ status: "unavailable" }));
    const cwd = [...this.channels].find((channel) => channel.ready && !channel.closed && channel.project && channel.cwd)?.cwd;
    const plan = this.diagnosticProbePlan(cwd);
    if ("status" in plan) return Promise.resolve(finish(plan));
    if (this.rpc.inFlightRequests > 0) return Promise.resolve(finish({ status: "busy" }));
    const task = this.scheduler.requestIfIdle(async () => {
      const started = performance.now();
      try {
        await this.rpc.request(plan.method, plan.params, { timeoutMs, cancelOnTimeout: true });
        return finish({ status: "success", durationMs: Math.round(performance.now() - started) });
      } catch (error) {
        return finish({ status: "error", message: error instanceof AcpTimeoutError
          ? "测试超时，已请求取消；对端可能仍在处理"
          : error instanceof Error ? error.message : String(error) });
      }
    });
    if (!task) return Promise.resolve(finish({ status: "busy" }));
    this.probing = task.finally(() => { this.probing = undefined; });
    return this.probing;
  }
  constructor(
    private readonly transport: AcpTransport,
    maxConcurrent: number,
    diagnostics: Pick<JsonRpcConnectionOptions, "logger" | "recordRaw" | "diagnosticPrivacy"> = {},
    private readonly onDisposed: () => void = () => {},
    private readonly markTurn?: (mark: TurnActivity) => void,
  ) {
    this.scheduler = new RequestScheduler(maxConcurrent);
    const failure = (reason: string) => {
      if (this.failureReason) return;
      this.failureReason = new AcpClosedError(reason);
      this.scheduler.close(this.failureReason);
      for (const c of this.channels) {
        try {
          c.failed?.(reason);
        } catch {
          /* One consumer must not block sibling invalidation. */
        }
      }
      this.early.length = 0;
      if (!this.stopping) this.reportUnavailable(this.failureReason);
    };
    this.rpc = new JsonRpcConnection(transport, {
      ...diagnostics,
      onFailure: failure,
      onExit: () => failure("ACP connection exited"),
    });
    this.rpc.setNotificationHandler((method, params) => {
      const c =
        typeof params.sessionId === "string"
          ? this.routes.get(params.sessionId)
          : undefined;
      if (c) c.notification?.(method, params);
      else if (this.creating && typeof params.sessionId === "string") {
        if (this.early.length >= 256) {
          if (this.creatingModelProbes || this.creatingForks) return;
          failure("Early session notification buffer exceeded");
          return;
        }
        this.early.push([method, params]);
      }
    });
    this.rpc.setServerRequestHandler((method, params) => {
      const scope =
        typeof params.requestId === "string" ||
        typeof params.requestId === "number"
          ? this.rpc.requestScope(params.requestId)
          : undefined;
      const scopedId = scope?.sessionId;
      if (
        scopedId &&
        typeof params.sessionId === "string" &&
        params.sessionId !== scopedId
      )
        return Promise.reject(new Error("Conflicting session scope"));
      const id =
        typeof params.sessionId === "string" ? params.sessionId : scopedId;
      const owner = [...this.channels].find(
        (channel) => channel === scope?.owner,
      );
      const c = id ? this.routes.get(id) : owner;
      if (owner && c !== owner)
        return Promise.reject(new Error("Conflicting request owner"));
      if (
        !c?.server &&
        method === "elicitation/create" &&
        [...this.channels].some((channel) => channel.elicitation)
      )
        return Promise.resolve({
          action:
            typeof params.sessionId === "string" || parseElicitationForm(params)
              ? "cancel"
              : "decline",
        });
      if (!c?.server) return Promise.reject(new AcpMethodNotFoundError(method));
      return c.server(method, params);
    });
  }
  openChannel(options: AcpChannelOptions = {}): AcpChannel {
    return this.createChannel(options);
  }

  private createChannel(
    options: AcpChannelOptions,
    isModelProbe = false,
  ): AcpChannel {
    if (this.stopping) throw new Error("Connection is stopping");
    if (this.failureReason) throw this.failureReason;
    if (this.admissionError) throw this.admissionError;
    const c: Channel = {
      background: options.background ?? false,
      elicitation: options.elicitation ?? false,
      project: options.project,
      failed: options.onFailure,
      closed: false,
      closing: false,
      controller: new AbortController(),
    };
    const bind = (id: string) => {
      const existing = this.routes.get(id);
      if (existing && existing !== c)
        throw new Error("Session is already bound on this connection");
      if (c.id && c.id !== id)
        throw new Error("A shared session cannot change identity");
      c.id = id;
      this.routes.set(id, c);
    };
    const diagnosticScope = options.diagnosticScope ?? this.rpc.id;
    let turn: TurnActivity | undefined;
    const request: AcpSessionConnection["request"] = (
      method,
      params,
      requestOptions,
    ) => {
      if (c.closed || (c.closing && method !== "session/close"))
        return Promise.reject(new Error("Session is closed"));
      if (
        isModelProbe &&
        method !== "session/new" &&
        method !== "session/close"
      )
        return Promise.reject(new Error("模型探测通道只允许新建和关闭临时会话"));
      if (method === "session/close") {
        c.closing = true;
        c.controller.abort();
      }
      const isScopeReload =
        requestOptions?.scopeReload === true &&
        (method === "session/close" || method === "session/load");
      const execute = async () => {
        if (c.closed || (c.closing && method !== "session/close"))
          throw new Error("Session is closed");
        if (this.failureReason) throw this.failureReason;
        const hasBoundSession = c.ready === true;
        if (method === "session/load")
          bind(String((params as { sessionId: string }).sessionId));
        const isNew = method === "session/new";
        const isFork = method === "session/fork";
        const isCreation = isNew || isFork;
        if (isCreation) {
          if (c.id) throw new Error("Session is already created");
          this.creating++;
          if (isFork) this.creatingForks++;
          if (isModelProbe) this.creatingModelProbes++;
        }
        const promptSession = method === "session/prompt" ? c.id : undefined;
        if (promptSession !== undefined) {
          c.activePrompts = (c.activePrompts ?? 0) + 1;
          if (this.markTurn && c.activePrompts === 1) {
            turn = {
              session: { scope: diagnosticScope, sessionId: promptSession },
              ordinal: ++turnOrdinal,
              startedAt: Date.now(),
              endedAt: null,
            };
            this.markTurn(turn);
          }
        }
        try {
          const result = await this.rpc.request(method, params, {
            owner: c,
            verifyDispatch: requestOptions?.verifyDispatch,
            beforeDispatch: requestOptions?.verifyDispatch ? () => {
              if (c.closed || c.closing || c.controller.signal.aborted || c.id !== promptSession)
                throw new AcpClosedError("会话已失效，消息未发送");
              requestOptions.beforeDispatch?.();
            } : requestOptions?.beforeDispatch,
            afterDispatch: requestOptions?.afterDispatch,
            cancelOnTimeout: isModelProbe && isNew,
            timeoutMs:
              requestOptions?.timeoutMs === undefined
                ? options.requestTimeoutMs
                : requestOptions.timeoutMs,
          });
          const record = asRecord(result);
          if (method === "initialize") this.initialized = true;
          const newId = isCreation ? asString(record?.sessionId) : null;
          if (
            isCreation &&
            (!newId?.trim() || (isFork && newId === params?.sessionId))
          )
            throw new Error(
              `Malformed ${method} result; remote state unknown`,
            );
          if (method === "session/load" && !record)
            throw new Error(
              "Malformed session/load result; remote state unknown",
            );
          if (c.closed && (isCreation || method === "session/load")) {
            const id = isCreation ? newId : c.id;
            if (typeof id === "string" && !this.routes.has(id))
              await this.rpc.request(
                "session/close",
                { sessionId: id },
                { timeoutMs: 15000 },
              );
            throw new Error("Session closed while loading");
          }
          if (newId) {
            bind(newId);
            const replay = this.early.filter(
              (entry) => entry[1].sessionId === c.id,
            );
            for (const entry of replay) c.notification?.(...entry);
            for (let i = this.early.length - 1; i >= 0; i--)
              if (this.early[i]![1].sessionId === c.id) this.early.splice(i, 1);
          }
          if (isCreation || method === "session/load") {
            c.ready = true;
            c.cwd = asString(params?.cwd) ?? undefined;
          }
          if (method === "session/close") {
            if (c.id) this.routes.delete(c.id);
            this.channels.delete(c);
            c.closed = true;
            c.controller.abort();
          }
          return result;
        } catch (error) {
          // 临时探测的超时或关闭失败只收口自己的通道。
          if (
            !isModelProbe &&
            !isScopeReload &&
            !isFork &&
            error instanceof AcpTimeoutError
          ) {
            this.admissionError = new Error(
              "Remote request outcome unknown; connection admission quarantined",
            );
            this.scheduler.close(this.admissionError);
          }
          if (!isModelProbe && !isScopeReload && method === "session/close") {
            this.admissionError = new Error(
              "Remote session release was not confirmed",
            );
            this.scheduler.close(this.admissionError);
          }
          if ((method === "session/load" && !hasBoundSession) || isNew) {
            if (
              !isModelProbe &&
              !isScopeReload &&
              !(error instanceof AcpResponseError) &&
              !c.closed
            ) {
              this.admissionError = new Error(
                "Remote session state is unknown; connection admission quarantined",
              );
              this.scheduler.close(this.admissionError);
            }
            if (isScopeReload && !(error instanceof AcpResponseError)) {
              // 载入结果未知，保留该会话的路由以便单独确认关闭。
              c.closing = true;
            } else {
              if (c.id) this.routes.delete(c.id);
              c.closed = true;
              this.channels.delete(c);
            }
            c.controller.abort();
          }
          if (this.admissionError) this.reportUnavailable(this.admissionError);
          throw error;
        } finally {
          if (promptSession !== undefined) {
            c.activePrompts = (c.activePrompts ?? 1) - 1;
            if (!c.activePrompts && turn) {
              this.markTurn?.({ ...turn, endedAt: Date.now() });
              turn = undefined;
            }
          }
          if (isCreation) {
            if (isFork) this.creatingForks--;
            if (isModelProbe) this.creatingModelProbes--;
            if (--this.creating === 0) this.early.length = 0;
          }
        }
      };
      if (method === "initialize") {
        const signature = JSON.stringify(params);
        if (
          this.handshakeSignature !== undefined &&
          this.handshakeSignature !== signature
        )
          return Promise.reject(
            new Error("Shared connection handshake configuration mismatch"),
          );
        this.handshakeSignature = signature;
        return (this.initializing ??= execute());
      }
      if (
        [
          "session/new",
          "session/load",
          "session/fork",
          "session/list",
          "session/prompt",
        ].includes(method)
      ) {
        if (this.admissionError) return Promise.reject(this.admissionError);
        const isPrompt = method === "session/prompt";
        // 后台上限只管预载。开始对话的会话不再受它限制，否则没被用户打开过的几个会话
        // （插件打开的、启动时预载的）落在同一条连接上，会一轮等一轮。
        if (isPrompt) c.background = false;
        const admission = {
          prompt: isPrompt,
          background: c.background,
          signal: c.controller.signal,
        };
        if (method === "session/fork" && requestOptions?.timeoutMs === null) {
          return new Promise((resolve, reject) => {
            void this.scheduler
              .request(async () => {
                const outcome = execute();
                void outcome.then(resolve, reject);
                // 分支迟到的响应继续由原通道接收，等待期限结束后释放调度额度。
                await withDeadline(
                  outcome,
                  ACP_FORK_WAIT_MS,
                  "分支仍在等待响应",
                ).catch(() => undefined);
              }, admission)
              .catch(reject);
          });
        }
        return this.scheduler.request(execute, admission);
      }
      // Control requests normally bypass admission, but must not overlap a
      // diagnostic list that reserved an otherwise idle single-slot agent.
      if (this.probing) return this.probing.then(() => execute());
      return execute();
    };
    const port: AcpSessionConnection = {
      diagnosticScope,
      request,
      notify: (...args) => {
        if (c.closed || c.closing) throw new Error("Session is closed");
        return this.rpc.notify(...args);
      },
      requestScope: (id) => {
        const scope = this.rpc.requestScope(id);
        return scope?.owner === c ? scope : null;
      },
      setNotificationHandler: (handler) => {
        c.notification = handler;
      },
      setServerRequestHandler: (handler) => {
        c.server = handler;
      },
    };
    this.channels.add(c);
    return {
      port,
      openModelProbe: (probeOptions) => {
        if (isModelProbe || !this.initialized || c.closed || c.closing)
          throw new Error("当前会话的 ACP 连接尚未就绪");
        return this.createChannel({ ...probeOptions, background: true }, true);
      },
      promote: () => {
        if (!this.channels.has(c)) throw new Error("Unknown session");
        c.background = false;
        this.scheduler.promote(c.controller.signal);
      },
      escalate: () => this.kill(),
      close: () => {
        if (c.id) this.routes.delete(c.id);
        c.closed = true;
        c.controller.abort();
        this.channels.delete(c);
      },
    };
  }
  async close() {
    this.stopping = true;
    this.scheduler.close();
    const exit = await this.transport.close();
    await this.transport.dispose?.();
    this.onDisposed();
    return exit;
  }
  async kill() {
    this.stopping = true;
    this.scheduler.close();
    const exit = await this.transport.kill();
    await this.transport.dispose?.();
    this.onDisposed();
    return exit;
  }
}
