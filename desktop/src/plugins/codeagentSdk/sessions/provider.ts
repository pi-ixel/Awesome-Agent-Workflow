import { verifyWorkspace } from "./workspace.ts";
import { declarations } from "./operations.ts";
import { readMessagePage } from "./messagePage.ts";
import type { Context } from "cordis";
import { createLogger } from "../../../shared/logging/logger.ts";
import type { RuntimeProvider } from "../../agentRuntime/service.ts";
import type {
  RuntimeResources,
  RuntimeSessionOptions,
  SessionPort,
} from "../../agentRuntime/types.ts";
import type { AgentAdapter } from "../../agents/types.ts";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import { pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { openTransport } from "./transport.ts";
import { SdkSession } from "./session.ts";

type Connection = Awaited<ReturnType<typeof openTransport>>;
interface Instance {
  readonly path: string;
  readonly ready: Promise<Connection>;
  sessionCount: number;
  closing?: Promise<void>;
}

const logger = createLogger("codeagent-sdk");

export function createSdkProvider(
  host: Context["host"],
  agents: Context["agents"],
): RuntimeProvider {
  const instances = new Set<Instance>();
  const sessions = new Map<SessionPort, Instance>();
  let active: Instance | undefined;
  let selection: RuntimeResources["selection"];
  let rev = 0;
  let candidate:
    | {
        rev: number;
        instance: Instance;
        isCurrent: () => boolean;
        session?: SdkSession;
      }
    | undefined;
  let closing: Promise<void> | undefined;
  function check() {
    if (closing) throw new Error("CodeAgent SDK 已关闭");
  }
  const binary = (adapter: AgentAdapter, useDraft = false) => {
    const config = agents.executableConfiguration(adapter.id, "sdk");
    if (!config) throw new Error("未找到 CodeAgent SDK 路径设置");
    const path = useDraft
      ? config.value
      : (config.appliedValue ?? config.value);
    return path.trim() || "codeagent";
  };
  function connect(path: string): Instance {
    check();
    const instance = {
      path,
      ready: openTransport(host, path),
      sessionCount: 0,
    };
    instances.add(instance);
    void instance.ready.catch(() => {
      if (instance === active) active = undefined;
      instances.delete(instance);
    });
    return instance;
  }

  function dispose(instance: Instance) {
    return (instance.closing ??= instance.ready
      .then(
        (connection) => connection.close(),
        () => {},
      )
      .finally(() => instances.delete(instance)));
  }

  // 只保留当前连接、待确认的连接和仍有会话使用的旧连接。迟到的预热不阻塞切换。
  function retire(instance?: Instance) {
    if (
      !instance ||
      instance === active ||
      instance === candidate?.instance ||
      instance.sessionCount > 0
    )
      return;
    return dispose(instance).catch(() =>
      logger.warn("CodeAgent 旧连接关闭失败"),
    );
  }

  function prepare(path: string) {
    check();
    // 切换刚提交但偏好尚未更新时，后台任务可能仍读到旧路径。只有显式提交能替换当前连接。
    if (active && active.path !== path) throw new Error("CodeAgent 配置已切换");
    return (active ??= connect(path));
  }

  async function open(
    instance: Instance,
    options: RuntimeSessionOptions = {},
    revision?: number,
  ) {
    const connection = await instance.ready;
    check();
    const pending = candidate;
    if (
      revision === undefined
        ? instance !== active
        : pending?.rev !== revision ||
          pending.instance !== instance ||
          !pending.isCurrent() ||
          pending.session
    )
      throw new Error("CodeAgent 配置已切换");
    const session = new SdkSession(connection, options, revision !== undefined);
    if (revision !== undefined && pending) pending.session = session;
    sessions.set(session, instance);
    instance.sessionCount++;
    return session;
  }
  async function release(session: SessionPort) {
    const instance = sessions.get(session);
    if (!instance) return;
    sessions.delete(session);
    try {
      await session.closeSession();
    } finally {
      instance.sessionCount--;
      if (!closing) await retire(instance);
    }
  }
  function close() {
    return (closing ??= (async () => {
      rev++;
      selection = undefined;
      candidate = undefined;
      active = undefined;
      const results = await Promise.allSettled(
        [...sessions.keys()].map(release),
      );
      results.push(...(await Promise.allSettled([...instances].map(dispose))));
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    })());
  }
  const protocol: RuntimeResources = {
    get selection() {
      return selection;
    },
    acceptsSessionTools: () => host.codeagentSdk?.sessionLeases === true,
    preloadsSessions: () => false,
    async deleteHistory(adapter, { project, directory, roots, sessionId }) {
      check();
      if (!host.codeagentSdk?.sessionLeases)
        throw new Error("宿主不支持会话身份核验");
      const client = await openTransport(host, binary(adapter), {
        project: projectFolderPath(project),
        directory,
        roots,
        operation: "session.delete",
        source: sessionId,
        servers: [],
      });
      try {
        const ok = await client.request("session.delete", {
          directory,
          sessionID: sessionId,
        });
        if (ok !== true) throw new Error("删除回执未确认，已保留归档");
      } finally {
        await client.close();
      }
    },
    async prepare(adapter, key) {
      check();
      if (selection && selection.agentKey !== key)
        throw new Error("CodeAgent 配置已变更，请重新切换");
      selection ??= { agentId: adapter.id, agentKey: key };
      const current = selection;
      const path = binary(adapter);
      const instance = prepare(path);
      await instance.ready;
      check();
      // 前后台共享会话目录，同一个目录键也可能已切换到另一份程序。
      if (
        selection !== current ||
        instance !== active ||
        binary(adapter) !== path
      )
        throw new Error("CodeAgent 配置已切换");
    },
    async prepareSwitch(adapter, _paths, notify, runtimeId) {
      const id = ++rev;
      const previous = candidate?.instance;
      candidate = undefined;
      void retire(previous);
      notify?.({ kind: "starting", shared: true });
      try {
        const useDraft = runtimeId === "sdk";
        const path = binary(adapter, useDraft);
        // 同路径的程序也可能已升级或重启。显式切换必须由宿主重新核验，不能沿用旧句柄。
        const instance =
          !useDraft && active?.path === path ? active : connect(path);
        const isCurrent = () =>
          id === rev && path === binary(adapter, useDraft);
        candidate = { rev: id, instance, isCurrent };
        await instance.ready;
        if (!isCurrent()) throw new Error("切换已失效");
        notify?.({ kind: "ready" });
        return id;
      } catch (e) {
        await protocol.abortSwitch(id);
        notify?.({ kind: "failed", error: String(e) });
        throw e;
      }
    },
    openCandidate(id, options) {
      if (candidate?.rev !== id) throw new Error("切换已失效");
      return open(candidate.instance, options, id);
    },
    async commitSwitch(id, publish) {
      if (!candidate || candidate.rev !== id || !candidate.isCurrent())
        throw new Error("切换已失效");
      if (candidate.session?.needsBindingCommit) {
        await candidate.session.confirmBinding();
        if (!candidate || candidate.rev !== id || !candidate.isCurrent())
          throw new Error("切换已失效");
      }
      const previous = active;
      if (candidate.session) candidate.session.finishHandoff(publish);
      else publish?.();
      active = candidate.instance;
      candidate = undefined;
      selection = undefined;
      void retire(previous);
    },
    async abortSwitch(id) {
      if (candidate?.rev !== id) return;
      const discarded = candidate.instance;
      candidate = undefined;
      await retire(discarded);
    },
    setSelection(agentKey, agentId) {
      check();
      selection = { agentKey, agentId };
    },
    open(key, options) {
      if (!active || selection?.agentKey !== key)
        throw new Error("CodeAgent 服务未就绪");
      return open(active, options);
    },
    async openBackground(adapter, _paths, options) {
      return open(prepare(binary(adapter)), options);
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
      /* 共享会话不占用前台连接额度。 */
    },
    release,
    // 上层恢复会创建替代会话。旧监听器必须先退出，否则会代替新会话答复审批。
    recover: release,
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
    declarations,
    async retireAgent(agentId) {
      if (agentId !== "codeagent") return;
      const previous = active;
      active = undefined;
      selection = undefined;
      await retire(previous);
    },
    async checkHistory(
      id,
      { sessionId, cwd: directory, additionalDirectories },
    ) {
      const pending = candidate;
      if (pending?.rev !== id || !pending.isCurrent())
        throw new Error("切换已失效");
      const transport = await pending.instance.ready;
      const params = { directory, sessionID: sessionId };
      const info = asRecord(await transport.request("session.get", params));
      if (
        info?.id !== sessionId ||
        pathKey(asString(info.directory) ?? "") !== pathKey(directory)
      )
        throw new Error("原会话身份或目录不一致");
      await verifyWorkspace(
        transport,
        directory,
        additionalDirectories ?? [],
        info.workspaceID,
      );
      // 仅读取末页，不能在探测时派发审批、订阅前台事件或创建记录。
      await readMessagePage(transport, {
        ...params,
        limit: 10,
      });
      if (!pending.isCurrent()) throw new Error("切换已失效");
    },
    supports: (id) => id === "codeagent",
    selected: (id) =>
      id === "codeagent" &&
      agents.configuration.getState().codeagentRuntime === "sdk",
    service: { protocol, shutdown: close },
    async probe(adapter) {
      check();
      const transport = await openTransport(host, binary(adapter, true));
      try {
        return transport.version;
      } finally {
        await transport.close();
      }
    },
  };
}
