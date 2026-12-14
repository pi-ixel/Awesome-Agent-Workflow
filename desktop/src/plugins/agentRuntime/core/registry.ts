import type { AgentRuntimeService, RuntimeProvider } from "../service.ts";
import type { SessionPort, RuntimeResources } from "../types.ts";

export function createRuntime(): AgentRuntimeService {
  const providers = new Map<string, RuntimeProvider>();
  const owners = new WeakMap<SessionPort, RuntimeResources>();
  let active: RuntimeResources | undefined;
  let nextRevision = 0;
  const switches = new Map<
    number,
    { target: RuntimeResources; revision: number }
  >();
  let stopping: Promise<void> | undefined;
  function assertOpen() {
    if (stopping) throw new Error("Agent runtime stopping");
  }
  function resolve(agentId: string, source?: string) {
    assertOpen();
    if (source !== undefined) {
      const provider = providers.get(source);
      if (!provider || provider.supports?.(agentId) === false)
        throw new Error("原会话运行方式不可用");
      return provider;
    }
    const provider = preferred(agentId);
    if (!provider) throw new Error("当前 Agent 运行方式不可用");
    return provider;
  }
  function preferred(agentId: string) {
    const selected = [...providers.values()].filter((p) =>
      p.selected?.(agentId),
    );
    if (selected.length > 1) throw new Error("多个运行插件同时被选中");
    const provider = selected[0] ?? providers.get("acp");
    return provider?.supports?.(agentId) === false ? undefined : provider;
  }
  // 存储来源用于识别原记录，实际连接由当前运行插件的接管策略决定。
  function historyRuntime(agentId: string, source: string) {
    const selected = preferred(agentId);
    return selected?.handlesAllHistory ? selected.id : source;
  }
  function current() {
    assertOpen();
    if (!active) throw new Error("尚未准备运行环境");
    return active;
  }
  function owner(session: SessionPort) {
    const target = owners.get(session);
    if (!target) throw new Error("会话已释放");
    return target;
  }
  function bind(target: RuntimeResources, session: SessionPort) {
    owners.set(session, target);
    return session;
  }
  async function close(options?: { force?: boolean }) {
    await Promise.all(
      [...providers.values()].map((p) => p.service.protocol.close(options)),
    );
  }
  const protocol: RuntimeResources = {
    get selection() {
      return active?.selection;
    },
    historyRuntime,
    async retireInactiveAgent(agentId) {
      const selected = preferred(agentId);
      if (!selected?.handlesAllHistory) return;
      for (const provider of providers.values()) {
        if (provider !== selected) await provider.retireAgent?.(agentId);
      }
    },
    acceptsSessionTools: (agentId, source) =>
      resolve(
        agentId,
        source && historyRuntime(agentId, source),
      ).service.protocol.acceptsSessionTools?.(agentId) ?? true,
    selectedRuntime: (agentId) => preferred(agentId)?.id,
    preloadsSessions: (agentId) =>
      resolve(agentId).service.protocol.preloadsSessions?.(agentId) ?? true,
    async openHistory(source, adapter, key, paths, options) {
      const target = resolve(adapter.id, historyRuntime(adapter.id, source))
        .service.protocol;
      if (target === active && target.selection?.agentKey === key)
        return protocol.open(key, options);
      if (!target.openBackground) throw new Error("原会话运行方式无法恢复");
      return bind(target, await target.openBackground(adapter, paths, options));
    },
    async prepare(adapter, key, paths) {
      const target = resolve(adapter.id).service.protocol;
      active ??= target;
      if (active !== target) throw new Error("Agent 已切换");
      await target.prepare(adapter, key, paths);
    },
    async prepareSwitch(adapter, paths, notify, runtimeId) {
      const provider = resolve(adapter.id, runtimeId);
      const target = provider.service.protocol;
      const revision = await target.prepareSwitch(
        adapter,
        paths,
        notify,
        runtimeId,
      );
      if (stopping || providers.get(provider.id) !== provider) {
        await target.abortSwitch(revision);
        throw new Error("切换已失效");
      }
      switches.set(++nextRevision, { target, revision });
      return nextRevision;
    },
    async commitSwitch(id, commitPreference) {
      const candidate = switches.get(id);
      if (!candidate) throw new Error("切换已失效");
      await candidate.target.commitSwitch(candidate.revision);
      assertOpen();
      if (!switches.has(id)) throw new Error("切换已失效");
      // 先确认目标可用，再同步保存选择并发布前台入口。写入失败时不替换原入口。
      commitPreference?.();
      active = candidate.target;
      switches.delete(id);
    },
    async abortSwitch(id) {
      const candidate = switches.get(id);
      switches.delete(id);
      if (candidate) await candidate.target.abortSwitch(candidate.revision);
    },
    setSelection: (key, id) => current().setSelection(key, id),
    async open(key, options) {
      const target = current();
      return bind(target, await target.open(key, options));
    },
    async openBackground(adapter, paths, options) {
      const target = resolve(adapter.id).service.protocol;
      if (!target.openBackground) throw new Error("当前运行方式不支持后台任务");
      return bind(target, await target.openBackground(adapter, paths, options));
    },
    openModelProbe: (session, adapter) =>
      owner(session).openModelProbe(session, adapter),
    readProjectHistory: (session, path, isCurrent) =>
      owner(session).readProjectHistory(session, path, isCurrent),
    has: (session) => owners.get(session)?.has(session) ?? false,
    promote: (session) => owner(session).promote(session),
    async release(session, options) {
      const target = owners.get(session);
      if (target) {
        await target.release(session, options);
        owners.delete(session);
      }
    },
    recover: (session) => owner(session).recover(session),
    restore: (session, options) => owner(session).restore(session, options),
    close,
  };
  return {
    protocol,
    register(provider) {
      assertOpen();
      if (providers.has(provider.id))
        throw new Error("运行插件重复注册 " + provider.id);
      providers.set(provider.id, provider);
      return () => {
        if (providers.get(provider.id) !== provider) return;
        providers.delete(provider.id);
        const target = provider.service.protocol;
        if (active === target) active = undefined;
        for (const [id, candidate] of switches)
          if (candidate.target === target) switches.delete(id);
      };
    },
    async probe(adapter, paths, mode) {
      assertOpen();
      const provider = providers.get(mode);
      if (!provider?.probe || provider.supports?.(adapter.id) === false)
        throw new Error("无法检测该运行方式");
      return provider.probe(adapter, paths);
    },
    async openIsolated(adapter, launch, options) {
      const service = resolve(adapter.id).service;
      if (!service.openIsolated) throw new Error("当前运行方式不支持隔离任务");
      return service.openIsolated(adapter, launch, options);
    },
    shutdown(options) {
      return (stopping ??= Promise.all(
        [...providers.values()].map((p) => p.service.shutdown(options)),
      ).then(() => {
        active = undefined;
        switches.clear();
      }));
    },
  };
}
