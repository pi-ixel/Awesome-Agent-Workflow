import type { Inventory } from "../../../contracts/agent/inventory.ts";
import type { PromptReceipt } from "../../../contracts/agent/session.ts";
import type {
  RuntimeResources,
  SessionPort,
  RuntimeSessionOptions,
} from "../types.ts";
import type { SessionEvent } from "../events.ts";
import {
  capability,
  operationKeys,
  supportsRelatedDirectories,
  type Declarations,
  type Capabilities,
  type Operation,
} from "./capabilities.ts";
import { RuntimeDispatchError } from "./errors.ts";
import { supportsImagePrompt } from "../../../contracts/agent/content.ts";

export interface Activity {
  sessions: number;
  running: number;
  subscriptions: number;
  unknownEvents: number;
  dispatched: number;
  lastDispatchMs?: number;
  lastError?: "unknown" | "not_sent" | "unsupported" | "rejected";
}
export const newActivity = (): Activity => ({
  sessions: 0,
  running: 0,
  subscriptions: 0,
  unknownEvents: 0,
  dispatched: 0,
});
const channels = new WeakMap<SessionPort, ReturnType<typeof createChannel>>();
export function registerChannel(
  port: SessionPort,
  definition: Declarations,
  activity: Activity,
) {
  activity.sessions++;
  channels.set(port, createChannel(port, definition, activity));
}
export function retireChannel(port: SessionPort) {
  channels.get(port)?.dispose();
}
export function sessionDomains(port: SessionPort) {
  let channel = channels.get(port);
  if (!channel) {
    // 独立诊断租约和协议测试也经相同的同步派发与事件过滤。
    channel = createChannel(port, undefined, newActivity());
    channels.set(port, channel);
  }
  return channel.api;
}

export function draftModelDomain(port: Pick<SessionPort, "prepareDraft">) {
  return {
    canPrepare: typeof port.prepareDraft === "function",
    prepare: (...args: Parameters<NonNullable<SessionPort["prepareDraft"]>>) =>
      port.prepareDraft?.(...args),
  };
}

function createChannel(
  port: SessionPort,
  definition: Declarations | undefined,
  activity: Activity,
) {
  let closed = false;
  const reported: Partial<Record<"tools" | "skills", Inventory>> = {};
  let reportOwner: string | undefined;
  let running = false;
  let last: Capabilities | undefined;
  let stopChanges: (() => void) | undefined;
  const listeners = new Set<(snapshot: Capabilities) => void>();
  const consumers = new Set<(event: SessionEvent) => void>();
  let disconnect: (() => void) | undefined;
  const catalogState: Partial<Record<"tools" | "skills", "ready" | "failed">> =
    {};
  function selectOwner(id: string) {
    if (id === reportOwner) return;
    delete reported.tools;
    delete reported.skills;
    delete catalogState.tools;
    delete catalogState.skills;
    reportOwner = id;
  }
  const status = (key: Operation) => {
    if (!definition) return undefined;
    const base = capability(definition, key, port, running, closed);
    if (
      closed ||
      base.state === "unsupported" ||
      reportOwner !== port.sessionId
    )
      return base;
    const kind =
      key === "tools.catalog"
        ? "tools"
        : key === "skills.list"
          ? "skills"
          : undefined;
    if (!kind) return base;
    if (catalogState[kind] === "failed")
      return {
        state: "unknown" as const,
        reason: "清单读取失败，请刷新后重试",
      };
    if (catalogState[kind] === "ready" || reported[kind])
      return { state: "available" as const };
    return base;
  };
  const snapshot = () => {
    if (!definition) throw new Error("会话尚未登记提供方");
    return Object.freeze(
      Object.fromEntries(operationKeys.map((key) => [key, status(key)])),
    ) as Capabilities;
  };
  const refresh = () => {
    if (!listeners.size) return;
    const next = snapshot();
    if (
      last &&
      operationKeys.every(
        (key) =>
          last?.[key].state === next[key].state &&
          last[key].reason === next[key].reason,
      )
    )
      return;
    last = next;
    for (const listener of listeners) listener(next);
  };
  const setRunning = (value: boolean) => {
    if (value === running) return;
    running = value;
    activity.running += value ? 1 : -1;
    refresh();
  };
  const assertOpen = (key: Operation) => {
    if (closed) throw new RuntimeDispatchError("not_sent", "会话已释放");
    const result = status(key);
    if (result?.state === "unsupported")
      throw new RuntimeDispatchError(
        "unsupported",
        result.reason ?? "当前操作不可用",
      );
    // 刷新失败时保留上次结果供查看，不能再用它发出写请求。
    // 仅主动报告清单状态的提供方依赖清单。普通文本和 ACP 的配置选项不依赖它。
    if (
      result &&
      result.state !== "available" &&
      (key === "context.summarize" ||
        key === "conversation.command" ||
        (key === "model.setModel" && port.catalogState))
    )
      throw new RuntimeDispatchError(
        "not_sent",
        result.reason ?? "当前操作尚未就绪",
      );
  };
  const subscribe = (receive: (event: SessionEvent) => void) => {
    assertOpen("conversation.subscribe");
    const forward = (event: SessionEvent) => receive(event);
    consumers.add(forward);
    if (!disconnect) {
      disconnect = port.onEvent((event) => {
        if (closed) return;
        if (
          event.type === "unknown_notification" ||
          event.type === "agent_extension"
        ) {
          activity.unknownEvents++;
          return;
        }
        if (
          event.sessionId &&
          port.sessionId &&
          event.sessionId !== port.sessionId
        )
          return;
        if (event.type === "agent_runtime") {
          selectOwner(event.sessionId);
          const observedAt = Date.now();
          if (event.runtime.toolNames && event.runtime.toolInventoryKnown)
            reported.tools = {
              names: event.runtime.toolNames,
              scope: "session",
              observedAt,
            };
          if (event.runtime.skillNames)
            reported.skills = {
              names: event.runtime.skillNames,
              scope: "session",
              observedAt,
            };
          refresh();
        }
        if (event.type === "turn_started") setRunning(true);
        if (event.type === "turn_ended") setRunning(false);
        if (
          event.type === "config_options" ||
          event.type === "current_mode_update" ||
          event.type === "available_commands"
        )
          refresh();
        // 处理事件时可能重建会话。新订阅者从下一条事件开始接收。
        for (const receiver of [...consumers])
          if (!closed && consumers.has(receiver)) receiver(event);
      });
      activity.subscriptions++;
    }
    return () => {
      if (!consumers.delete(forward) || consumers.size || !disconnect) return;
      activity.subscriptions--;
      disconnect();
      disconnect = undefined;
    };
  };
  const send: SessionPort["prompt"] = (input, options) => {
    const started = performance.now();
    try {
      assertOpen("conversation.send");
      if (running && definition?.conversation.steer === "unsupported")
        throw new RuntimeDispatchError(
          "not_sent",
          "当前会话正在处理请求，请等待本轮结束",
        );
      if (
        typeof input !== "string" &&
        input.some((block) => block.type === "image")
      )
        assertOpen("conversation.image");
      // 必须同步进入提供方。已就绪的普通文本不得等待目录或能力查询。
      const result = options ? port.prompt(input, options) : port.prompt(input);
      activity.lastDispatchMs = performance.now() - started;
      activity.dispatched++;
      return result.catch((error: unknown) => {
        activity.lastError =
          error instanceof RuntimeDispatchError ? error.outcome : "unknown";
        throw error;
      });
    } catch (error) {
      activity.lastError =
        error instanceof RuntimeDispatchError ? error.outcome : "not_sent";
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  };
  const prompt = (
    input: Parameters<SessionPort["prompt"]>[0],
    beforeDispatch?: () => void,
    afterDispatch?: (receipt?: PromptReceipt) => void,
    verifyDispatch?: () => Promise<void>,
  ) => afterDispatch || verifyDispatch
    ? send(input, { beforeDispatch, afterDispatch, ...(verifyDispatch && { verifyDispatch }) })
    : beforeDispatch ? send(input, { beforeDispatch }) : send(input);
  const cancel = () => {
    if (!closed) {
      assertOpen("conversation.cancel");
      port.cancel();
    }
  };
  const model = {
    observe(listener: () => void) {
      return port.onCatalogChanged?.(listener);
    },
    get status() {
      return port.catalogState?.models;
    },
    get refresh() {
      const read = port.refreshModels?.bind(port);
      if (!read) return undefined;
      return async (cwd: string) => {
        assertOpen("model.list");
        const models = await read(cwd);
        refresh();
        return models;
      };
    },
    current: () => port.models?.currentModelId,
    list: () => Promise.resolve(port.models?.availableModels ?? []),
    setModel: (...args: Parameters<SessionPort["setModel"]>) => {
      assertOpen("model.setModel");
      return port.setModel(...args).then(() => refresh());
    },
    setMode: (...args: Parameters<SessionPort["setMode"]>) => {
      assertOpen("model.setMode");
      return port.setMode(...args).then(() => refresh());
    },
    setOption: (...args: Parameters<SessionPort["setConfigOption"]>) => {
      assertOpen("model.setOption");
      return port.setConfigOption(...args).then(() => refresh());
    },
  };
  const reads = { tools: 0, skills: 0 };
  async function inventory(kind: "tools" | "skills"): Promise<Inventory> {
    assertOpen(kind === "tools" ? "tools.catalog" : "skills.list");
    const sessionId = port.sessionId;
    if (!sessionId) throw new Error("会话尚未绑定");
    const catalog = port.runtimeCatalog;
    if (catalog) {
      selectOwner(sessionId);
      const request = ++reads[kind];
      const valid = () =>
        !closed && port.sessionId === sessionId && reads[kind] === request;
      try {
        const names = await catalog[kind]();
        if (!valid()) throw new Error("会话或清单请求已切换");
        catalogState[kind] = "ready";
        const subscribe = catalog.subscribe?.bind(catalog);
        return {
          names,
          scope: catalog.scope,
          observedAt: Date.now(),
          ...(subscribe && {
            onInvalidated: (listener: () => void) =>
              subscribe((changed) => {
                if (changed === kind && !closed && port.sessionId === sessionId)
                  listener();
              }),
          }),
        };
      } catch (error) {
        if (valid()) catalogState[kind] = "failed";
        throw error;
      } finally {
        if (valid()) refresh();
      }
    }
    const evidence = reported[kind];
    if (!evidence || reportOwner !== sessionId)
      throw new Error("当前会话尚未上报清单，无法确认已加载的项目");
    return evidence;
  }
  const api = {
    connection: {
      initialize: async (...args: Parameters<SessionPort["initialize"]>) => {
        assertOpen("connection.prepare");
        const result = await port.initialize(...args);
        refresh();
        return result;
      },
      get refreshForNewSession() {
        return port.refreshForNewSession?.bind(port);
      },
    },
    capabilities: {
      snapshot,
      refresh,
      status,
      subscribe(listener: (value: Capabilities) => void) {
        if (closed) throw new Error("会话已释放");
        listeners.add(listener);
        if (listeners.size === 1) {
          const stop = subscribe(() => {});
          const off = port.onCatalogChanged?.(refresh);
          stopChanges = () => {
            stop();
            off?.();
            stopChanges = undefined;
          };
        }
        return () => {
          listeners.delete(listener);
          if (!listeners.size) stopChanges?.();
        };
      },
    },
    session: {
      list: (...args: Parameters<SessionPort["listSessions"]>) => {
        assertOpen("session.list");
        return port.listSessions(...args);
      },
      release: () => port.closeSession(),
      get canFork() {
        return (
          !!port.supportsFork && definition?.session.fork !== "unsupported"
        );
      },
      get canForkCursor() {
        return (
          !!port.supportsForkCursor &&
          definition?.session.forkCursor !== "unsupported"
        );
      },
      get canReviewForks() {
        return !!definition && definition.session.children !== "unsupported";
      },
      get requiresReplyCursor() {
        return port.requiresReplyCursor === true;
      },
      get canLoad() {
        return (
          definition?.session.load !== "unsupported" &&
          port.agentInfo?.agentCapabilities.loadSession === true
        );
      },
      get readsArchive() {
        return definition
          ? definition.session.archiveEvidence === "implemented"
          : !port.runtimeId;
      },
      create: (...args: Parameters<SessionPort["newSession"]>) => {
        assertOpen("session.create");
        return port.newSession(...args);
      },
      load: (...args: Parameters<SessionPort["loadSession"]>) => {
        assertOpen("session.load");
        return port.loadSession(...args);
      },
      fork: (...args: Parameters<NonNullable<SessionPort["forkSession"]>>) => {
        assertOpen("session.fork");
        if (!port.forkSession || !port.supportsFork)
          throw new RuntimeDispatchError("unsupported", "当前会话不支持分叉");
        if (
          args[2]?.cursorId &&
          (!port.supportsForkCursor ||
            definition?.session.forkCursor === "unsupported")
        )
          throw new RuntimeDispatchError(
            "unsupported",
            "当前会话不支持指定位置分叉",
          );
        return port.forkSession(...args);
      },
    },
    conversation: { subscribe, send, cancel },
    model,
    tools: {
      get mcp() {
        return closed || definition?.tools.refresh === "unsupported"
          ? undefined
          : port.mcp;
      },
      get requestExtension() {
        const extension = port.requestAgentExtension?.bind(port);
        if (!extension || definition?.tools.bind === "unsupported")
          return undefined;
        return (...args: Parameters<typeof extension>) => {
          assertOpen("tools.bind");
          return extension(...args);
        };
      },
      get acceptsSessionTools() {
        return (
          definition?.tools.bind !== "unsupported" &&
          port.acceptsSessionTools !== false
        );
      },
      get supportsRelated() {
        return supportsRelatedDirectories(port);
      },
      catalog: () => inventory("tools"),
    },
    skills: { list: () => inventory("skills") },
    get extensions() {
      const extension = port.extensions;
      if (!extension) return undefined;
      const owner = port.sessionId;
      const run = async <T>(key: Operation, dispatch: () => Promise<T>) => {
        assertOpen(key);
        if (!owner || port.sessionId !== owner || port.extensions !== extension)
          throw new RuntimeDispatchError("not_sent", "会话已切换");
        return dispatch();
      };
      return {
        context: {
          inspect: () => run("context.inspect", () => extension.context()),
          summarize: (input: Parameters<typeof extension.summarize>[0]) =>
            run("context.summarize", () => extension.summarize(input)),
        },
        changes: {
          summary: () => run("changes.summary", () => extension.diff()),
          forTurn: (id: string) =>
            run("changes.forTurn", () => extension.diff(id)),
          revert: (input: Parameters<typeof extension.revert>[0]) =>
            run("changes.revert", () => extension.revert(input)),
        },
        session: {
          children: () => run("session.children", () => extension.children()),
        },
        conversation: {
          command: (input: Parameters<typeof extension.command>[0]) =>
            run("conversation.command", () => extension.command(input)),
        },
      };
    },
    changes: {
      canReadJournal: (enabled?: boolean) =>
        !!enabled && definition?.changes.forTurn !== "unsupported",
    },
    execution: {
      stop: cancel,
      status: () => (closed ? "closed" : running ? "running" : "idle"),
    },
    binding(steer: boolean) {
      return {
        prompt,
        promptBlocks: prompt,
        cancel,
        supportsSteer:
          steer && definition?.conversation.steer !== "unsupported",
        supportsImages: supportsImagePrompt(port.agentInfo?.agentCapabilities),
        listModels: model.list,
        setModel: model.setModel,
        setMode: model.setMode,
        setOption: (configId: string, value: string) =>
          model.setOption(configId, value),
      };
    },
  };
  return {
    api,
    dispose() {
      if (closed) return;
      closed = true;
      if (definition) activity.sessions--;
      stopChanges?.();
      if (disconnect) {
        activity.subscriptions--;
        disconnect();
        disconnect = undefined;
      }
      consumers.clear();
      setRunning(false);
      refresh();
      listeners.clear();
    },
  };
}

// 审批响应在源会话内完成，不能由当前焦点决定哪一个请求生效。
export function interactionDomain(options: RuntimeSessionOptions) {
  const { onPermissionRequest, onQuestion, onElicitation } = options;
  return {
    replyPermission: onPermissionRequest,
    answer: onQuestion,
    form: onElicitation,
  };
}

export function resourceDomains(resources: RuntimeResources) {
  return {
    connection: {
      prepare: (...args: Parameters<RuntimeResources["prepare"]>) =>
        resources.prepare(...args),
      recover: (...args: Parameters<RuntimeResources["recover"]>) =>
        resources.recover(...args),
      close: (...args: Parameters<RuntimeResources["close"]>) =>
        resources.close(...args),
    },
    session: {
      list: (...args: Parameters<RuntimeResources["readProjectHistory"]>) =>
        resources.readProjectHistory(...args),
      restore: (...args: Parameters<RuntimeResources["restore"]>) =>
        resources.restore(...args),
    },
    execution: {
      acquire: (...args: Parameters<RuntimeResources["open"]>) =>
        resources.open(...args),
      promote: (...args: Parameters<RuntimeResources["promote"]>) =>
        resources.promote(...args),
      release: (...args: Parameters<RuntimeResources["release"]>) =>
        resources.release(...args),
    },
  };
}
