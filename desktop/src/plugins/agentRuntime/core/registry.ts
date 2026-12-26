import {
  registerChannel,
  retireChannel,
  newActivity,
  type Activity,
} from "./domains.ts";
import { checkDeclarations } from "./capabilities.ts";
import { createInlineEdit } from "./inlineEdit.ts";
import type { AgentRuntimeService, RuntimeProvider } from "../service.ts";
import type { SessionPort, RuntimeResources } from "../types.ts";

export function createRuntime(): AgentRuntimeService {
  const providers = new Map<string, RuntimeProvider>();
  const activity = new Map<RuntimeProvider, Activity>();
  const owners = new WeakMap<SessionPort, RuntimeResources>();
  const live = new Set<SessionPort>();
  const releasing = new WeakMap<SessionPort, Promise<void>>();
  let generation = 0;
  function retire(session: SessionPort) {
    live.delete(session);
    owners.delete(session);
    retireChannel(session);
  }
  function retireAll(target?: RuntimeResources) {
    for (const session of live)
      if (!target || owners.get(session) === target) retire(session);
  }
  let active: RuntimeResources | undefined;
  let nextRevision = 0;
  let committing = false;
  const switches = new Map<
    number,
    { provider: RuntimeProvider; target: RuntimeResources; revision: number }
  >();
  let stopping: Promise<void> | undefined;
  const inlineEdit = createInlineEdit((agentId) =>
    stopping || committing ? undefined : preferred(agentId),
  );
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
    const provider =
      selected[0] ??
      [...providers.values()].find(
        (p) => p.isDefault && p.defaultFor?.(agentId) !== false,
      );
    return provider?.supports?.(agentId) === false ? undefined : provider;
  }
  // 存储来源用于识别原记录，实际连接由当前运行插件的接管策略决定。
  function historyRuntime(agentId: string, source?: string) {
    if (source && providers.get(source)?.supports?.(agentId) === false)
      throw new Error("原会话与 Agent 不匹配");
    const selected = preferred(agentId);
    if (!selected) throw new Error("原会话运行方式不可用");
    return selected.id;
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
  async function bind(
    target: RuntimeResources,
    opening: Promise<SessionPort>,
    agentId?: string,
  ) {
    const started = generation;
    const session = await opening;
    const provider = [...providers.values()].find(
      (p) => p.service.protocol === target,
    );
    if (
      !provider ||
      stopping ||
      started !== generation ||
      (agentId && preferred(agentId) !== provider)
    ) {
      await target.release(session).catch(() => {});
      throw new Error("运行连接已失效");
    }
    registerChannel(session, provider.declarations, activity.get(provider)!);
    live.add(session);
    owners.set(session, target);
    return session;
  }
  async function close(options?: { force?: boolean }) {
    generation++;
    retireAll();
    await Promise.all([
      inlineEdit.retire(),
      ...[...providers.values()].map((p) => p.service.protocol.close(options)),
    ]);
  }
  const protocol: RuntimeResources = {
    get selection() {
      return active?.selection;
    },
    historyRuntime,
    canDeleteHistory(agentId, source) {
      const selected = preferred(agentId);
      return (
        !!selected &&
        (source === undefined ||
          source === selected.id ||
          (source === "acp" && !!selected.service.protocol.deleteHistory)) &&
        selected.declarations.session.delete !== "unsupported"
      );
    },
    async deleteHistory(adapter, target) {
      const service = resolve(adapter.id).service.protocol;
      if (!service.deleteHistory)
        throw new Error("当前运行方式无法核实原生会话删除");
      await service.deleteHistory(adapter, target);
    },
    async retireInactiveAgent(agentId) {
      const selected = preferred(agentId);
      if (!selected) return;
      for (const provider of providers.values()) {
        if (provider !== selected) await provider.retireAgent?.(agentId);
      }
    },
    acceptsSessionTools(agentId, source, revision) {
      const target =
        revision === undefined
          ? resolve(agentId, historyRuntime(agentId, source)).service.protocol
          : switches.get(revision)?.target;
      if (!target) throw new Error("切换已失效");
      return target.acceptsSessionTools?.(agentId) ?? true;
    },
    selectedRuntime: (agentId) => preferred(agentId)?.id,
    preloadsSessions: (agentId) =>
      resolve(agentId).service.protocol.preloadsSessions?.(agentId) ?? true,
    async openHistory(source, adapter, key, paths, options) {
      const target = resolve(adapter.id, historyRuntime(adapter.id, source))
        .service.protocol;
      if (target === active && target.selection?.agentKey === key)
        return protocol.open(key, options);
      if (!target.openBackground) throw new Error("原会话运行方式无法恢复");
      return bind(
        target,
        target.openBackground(adapter, paths, options),
        adapter.id,
      );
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
      switches.set(++nextRevision, { provider, target, revision });
      return nextRevision;
    },
    async openCandidate(id, options) {
      const candidate = switches.get(id);
      if (!candidate?.target.openCandidate)
        throw new Error("目标运行方式无法预先恢复当前会话");
      const { target, revision } = candidate;
      const session = await bind(
        target,
        candidate.target.openCandidate(revision, options),
      );
      if (switches.get(id) !== candidate) {
        await protocol.release(session);
        throw new Error("切换已失效");
      }
      return session;
    },
    async commitSwitch(id, commitPreference) {
      const candidate = switches.get(id);
      if (!candidate) throw new Error("切换已失效");
      let published = false;
      // 候选连接完成最后核验后，在释放旧资源之前同步保存偏好。失败可原样中止。
      const publish = () => {
        assertOpen();
        if (switches.get(id) !== candidate) throw new Error("切换已失效");
        commitPreference?.();
        void inlineEdit.retire().catch(() => {});
        generation++;
        active = candidate.target;
        switches.delete(id);
        published = true;
      };
      if (committing) throw new Error("已有切换正在提交");
      committing = true;
      try {
        await candidate.target.commitSwitch(
          candidate.revision,
          commitPreference ? publish : undefined,
        );
        if (!published) publish();
      } finally {
        committing = false;
      }
    },
    async abortSwitch(id) {
      const candidate = switches.get(id);
      switches.delete(id);
      if (candidate) await candidate.target.abortSwitch(candidate.revision);
    },
    setSelection: (key, id) => current().setSelection(key, id),
    async open(key, options) {
      if (committing) throw new Error("Agent 已切换，请重试");
      const target = current();
      return bind(target, target.open(key, options));
    },
    async openBackground(adapter, paths, options) {
      if (committing) throw new Error("Agent 已切换，请重试后台任务");
      const target = resolve(adapter.id).service.protocol;
      if (!target.openBackground) throw new Error("当前运行方式不支持后台任务");
      return bind(
        target,
        target.openBackground(adapter, paths, options),
        adapter.id,
      );
    },
    openModelProbe: (session, adapter) =>
      owner(session).openModelProbe(session, adapter),
    readProjectHistory: (session, path, isCurrent) =>
      owner(session).readProjectHistory(session, path, isCurrent),
    has: (session) => owners.get(session)?.has(session) ?? false,
    promote: (session) => owner(session).promote(session),
    release(session, options) {
      const pending = releasing.get(session);
      if (pending) return pending;
      const target = owners.get(session);
      if (!target) return Promise.resolve();
      // 普通释放立即停止派发。关联目录重载若失败，原连接要留给用户重试。
      if (!options?.forReload) retire(session);
      const task = target
        .release(session, options)
        .then(() => {
          if (options?.forReload) retire(session);
        })
        .finally(() => releasing.delete(session));
      releasing.set(session, task);
      return task;
    },
    async recover(session) {
      const target = owners.get(session);
      if (!target) return;
      await target.recover(session);
      retire(session);
    },
    restore: (session, options) => owner(session).restore(session, options),
    close,
  };
  return {
    protocol,
    inlineEdit: Object.freeze({
      capabilities: inlineEdit.capabilities,
      prepare: inlineEdit.prepare,
    }),
    diagnostics: () =>
      [...activity].map(([provider, counters]) =>
        Object.freeze({ provider: provider.id, ...counters }),
      ),
    register(provider) {
      assertOpen();
      if (providers.has(provider.id))
        throw new Error("运行插件重复注册 " + provider.id);
      if (
        provider.isDefault &&
        [...providers.values()].some((p) => p.isDefault)
      )
        throw new Error("不能注册多个默认运行插件");
      checkDeclarations(provider.declarations);
      activity.set(provider, newActivity());
      providers.set(provider.id, provider);
      return () => {
        if (providers.get(provider.id) !== provider) return;
        providers.delete(provider.id);
        void inlineEdit.retire(provider).catch(() => {});
        activity.delete(provider);
        const target = provider.service.protocol;
        retireAll(target);
        if (active === target) active = undefined;
        for (const [id, candidate] of switches)
          if (candidate.target === target) switches.delete(id);
      };
    },
    async probe(adapter, paths, mode, onStep) {
      assertOpen();
      const provider = providers.get(mode);
      if (!provider?.probe || provider.supports?.(adapter.id) === false)
        throw new Error("无法检测该运行方式");
      return provider.probe(adapter, paths, onStep);
    },
    async openIsolated(adapter, launch, options) {
      const service = resolve(adapter.id).service;
      if (!service.openIsolated) throw new Error("当前运行方式不支持隔离任务");
      return service.openIsolated(adapter, launch, options);
    },
    shutdown(options) {
      retireAll();
      return (stopping ??= Promise.all([
        inlineEdit.retire(),
        ...[...providers.values()].map((p) => p.service.shutdown(options)),
      ]).then(() => {
        active = undefined;
        switches.clear();
      }));
    },
  };
}
