import type { Context } from "cordis";
import type { RuntimeProvider } from "../../agentRuntime/service.ts";
import type {
  RuntimeResources,
  RuntimeSessionOptions,
  SessionPort,
} from "../../agentRuntime/types.ts";
import type { AgentAdapter } from "../../agents/types.ts";
import { openTransport } from "./transport.ts";
import { SdkSession } from "./session.ts";

type Connection = Awaited<ReturnType<typeof openTransport>>;
export function createSdkProvider(
  host: Context["host"],
  agents: Context["agents"],
): RuntimeProvider {
  const selected =
    agents.configuration.getInitialState().codeagentRuntime === "sdk";
  const instances = new Map<string, Promise<Connection>>();
  const sessions = new Set<SessionPort>();
  let active: Connection | undefined;
  let selection: RuntimeResources["selection"];
  let rev = 0;
  let candidate: { rev: number; connection: Connection } | undefined;
  let closing: Promise<void> | undefined;
  function check() {
    if (closing) throw new Error("CodeAgent SDK 已关闭");
  }
  const binary = (adapter: AgentAdapter, paths: object) => {
    const path = agents.buildLaunch(adapter, paths, null).command[0];
    if (!path) throw new Error("未配置 CodeAgent 可执行文件");
    return path;
  };
  function prepare(adapter: AgentAdapter, paths: object) {
    check();
    const path = binary(adapter, paths);
    let pending = instances.get(path);
    if (!pending) {
      pending = openTransport(host, path);
      instances.set(path, pending);
      void pending.catch(() => instances.delete(path));
    }
    return pending;
  }
  function open(connection: Connection, options: RuntimeSessionOptions = {}) {
    check();
    const session = new SdkSession(connection, options);
    sessions.add(session);
    return session;
  }
  async function release(session: SessionPort) {
    if (sessions.delete(session)) await session.closeSession();
  }
  function close() {
    return (closing ??= (async () => {
      rev++;
      selection = undefined;
      candidate = undefined;
      active = undefined;
      const results = await Promise.allSettled([...sessions].map(release));
      results.push(
        ...(await Promise.allSettled(
          [...instances.values()].map(async (pending) => {
            const transport = await pending.catch(() => undefined);
            await transport?.close();
          }),
        )),
      );
      instances.clear();
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    })());
  }
  const protocol: RuntimeResources = {
    get selection() {
      return selection;
    },
    acceptsSessionTools: () => false,
    preloadsSessions: () => false,
    async prepare(adapter, key, paths) {
      if (selection && selection.agentKey !== key)
        throw new Error("CodeAgent 配置已变更，请重新切换");
      selection = { agentId: adapter.id, agentKey: key };
      const connection = await prepare(adapter, paths);
      check();
      if (selection?.agentKey !== key) throw new Error("CodeAgent 配置已切换");
      active = connection;
    },
    async prepareSwitch(adapter, paths, notify) {
      const id = ++rev;
      notify?.({ kind: "starting", shared: true });
      try {
        const connection = await prepare(adapter, paths);
        if (id !== rev) throw new Error("切换已失效");
        candidate = { rev: id, connection };
        notify?.({ kind: "ready" });
        return id;
      } catch (e) {
        notify?.({ kind: "failed", error: String(e) });
        throw e;
      }
    },
    commitSwitch(id) {
      if (!candidate || candidate.rev !== id) throw new Error("切换已失效");
      active = candidate.connection;
      candidate = undefined;
      selection = undefined;
      return Promise.resolve();
    },
    abortSwitch(id) {
      if (candidate?.rev === id) candidate = undefined;
      return Promise.resolve();
    },
    setSelection(agentKey, agentId) {
      check();
      selection = { agentKey, agentId };
    },
    open(key, options) {
      if (!active || selection?.agentKey !== key)
        throw new Error("CodeAgent 服务未就绪");
      return Promise.resolve(open(active, options));
    },
    async openBackground(adapter, paths, options) {
      return open(await prepare(adapter, paths), options);
    },
    openModelProbe() {
      throw new Error("请直接刷新模型列表");
    },
    async readProjectHistory(session, path, isCurrent) {
      if (!isCurrent()) return null;
      const { sessions: items } = await session.listSessions(path);
      return isCurrent() ? items : null;
    },
    has: (session) => sessions.has(session),
    promote() {
      /* Shared sessions do not consume foreground slots. */
    },
    release,
    async recover(session) {
      if (!sessions.has(session) || !(session instanceof SdkSession))
        throw new Error("会话已关闭");
      await session.recover();
    },
    async restore(session, options) {
      if (!sessions.has(session) || !options.isCurrent())
        throw new Error("恢复已停止");
      const off = session.onEvent(options.onReplay);
      try {
        await session.loadSession(
          options.sessionId,
          options.workspacePath,
          options,
        );
        if (!options.isCurrent()) throw new Error("恢复已停止");
        const model = options.modelId;
        if (
          model &&
          session.models?.availableModels.some((m) => m.modelId === model)
        )
          await session.setModel(model);
      } finally {
        off();
      }
    },
    close,
  };
  return {
    id: "sdk",
    supports: (id) => id === "codeagent",
    selected: (id) => id === "codeagent" && selected,
    service: { protocol, shutdown: close },
    async probe(adapter, paths) {
      const transport = await openTransport(host, binary(adapter, paths));
      try {
        return transport.version;
      } finally {
        await transport.close();
      }
    },
  };
}
