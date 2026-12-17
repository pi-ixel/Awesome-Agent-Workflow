import { asRecord } from "../../../shared/valueGuards.ts";
import { readHistory } from "./sessionMessages.ts";
import { workspaceNames } from "./inventory.ts";
import { nativeWorkspaceId } from "./workspace.ts";
import type {
  CodeAgentSdkConnection,
  SessionLeaseScope,
} from "../../host/service.ts";
import type { Context } from "cordis";
import type { ProjectMcpHost } from "../../../contracts/mcp/runtime.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import { isAbsolutePath, pathKey } from "../../../shared/panelPaths.ts";

type Listener = (event: Record<string, unknown>) => void;
type Stop = () => Promise<void>;

export interface SdkTransport {
  readonly plugins?: readonly string[];
  forSession?(
    scope: SessionLeaseScope,
    forSwitch?: boolean,
  ): Promise<SdkTransport>;
  release?(): Promise<void>;
  reloadPlugins?(id: string, current: () => boolean): Promise<void>;
  readonly projectMcp?: ProjectMcpHost;
  readonly modelPreferences?: Pick<
    Context["host"]["storage"],
    "getItem" | "setItem"
  >;
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
  subscribe(directory: string, listener: Listener): Promise<() => void>;
}

interface Stream {
  listeners: Set<Listener>;
  ready: Promise<void>;
  stop?: Stop;
}

const logger = createLogger("codeagent-sdk");

/** 一个运行实例按目录复用订阅。重连、回放与派发结果由会话适配器核对。 */
export async function openTransport(
  host: Context["host"],
  binaryPath: string,
  scope?: SessionLeaseScope,
  prepared?: CodeAgentSdkConnection,
): Promise<SdkTransport & { version: string; close(): Promise<void> }> {
  if (!host.codeagentSdk)
    throw new Error("SDK_UNSUPPORTED 当前宿主不支持 CodeAgent SDK");
  const sdk = host.codeagentSdk;
  let connection = await (scope
    ? (prepared?.leaseForSwitch?.(scope) ?? sdk.open(binaryPath, scope))
    : sdk.open(binaryPath));
  let workspace: string | null = null;
  let reopening: Promise<void> | undefined;
  const streams = new Map<string, Stream>();
  const retiring = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;

  function assertOpen() {
    if (closing) throw new Error("SDK_NOT_SENT CodeAgent 连接已关闭");
  }

  function release(stop?: Stop) {
    if (!stop) return;
    const pending = stop().catch(() => {
      logger.warn("CodeAgent 事件流退订未确认");
    });
    retiring.add(pending);
    void pending.then(() => retiring.delete(pending));
  }

  function retire(key: string, stream: Stream) {
    if (streams.get(key) !== stream) return;
    streams.delete(key);
    stream.listeners.clear();
    release(stream.stop);
  }

  function stale(error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    return reason.startsWith("SDK_NOT_SENT SDK_DISCONNECTED ");
  }

  // 只有原生端明确未发送且句柄失效时才重新发现。多个目录共用一次重建。
  function renew(previous: typeof connection) {
    assertOpen();
    if (previous !== connection) return Promise.resolve();
    return (reopening ??= sdk
      .open(binaryPath)
      .then(async (next) => {
        if (closing) {
          await next.close();
          return;
        }
        connection = next;
        for (const [key, stream] of [...streams]) {
          if (!stream.stop) continue;
          const listeners = [...stream.listeners];
          retire(key, stream);
          for (const listener of listeners)
            listener({ type: "transport.disconnected" });
        }
        await previous
          .close()
          .catch(() => logger.warn("CodeAgent 失效句柄释放失败"));
      })
      .finally(() => {
        reopening = undefined;
      }));
  }

  function start(directory: string, key: string): Stream {
    const stream: Stream = { listeners: new Set(), ready: Promise.resolve() };
    streams.set(key, stream);
    const receive: Listener = (event) => {
      if (streams.get(key) !== stream) return;
      if (
        typeof event.directory === "string" &&
        pathKey(event.directory) !== key
      )
        return;
      const disconnected =
        event.type === "transport.disconnected" ||
        event.type === "server.disconnected" ||
        event.type === "server.instance.disposed";
      const listeners = [...stream.listeners];
      // 回调可以同步发起重连，必须先摘除旧流。
      if (disconnected) retire(key, stream);
      for (const listener of listeners) {
        if (closing || (!disconnected && !stream.listeners.has(listener)))
          continue;
        try {
          listener(event);
        } catch {
          logger.warn("CodeAgent 会话事件处理失败");
        }
      }
    };

    // 注册第一个监听器后再开始握手，避免漏掉早于订阅回执的事件。
    stream.ready = Promise.resolve()
      .then(async () => {
        assertOpen();
        const previous = connection;
        let stop: Stop;
        try {
          stop = await previous.subscribe(directory, workspace, (event) => {
            if (connection === previous) receive(event);
          });
          if (previous !== connection) {
            release(stop);
            throw new Error("SDK_NOT_SENT SDK_DISCONNECTED SDK 连接已释放");
          }
        } catch (error) {
          if (scope || !stale(error)) throw error;
          await renew(previous);
          assertOpen();
          if (streams.get(key) !== stream) throw error;
          stop = await connection.subscribe(directory, workspace, receive);
        }
        if (streams.get(key) !== stream) {
          release(stop);
          throw new Error("SDK_NOT_SENT CodeAgent 事件流已失效");
        }
        stream.stop = stop;
      })
      .catch((error: unknown) => {
        retire(key, stream);
        throw error;
      });
    return stream;
  }

  // 替换前保留原连接。只允许原生 ID、完整回放和实际工具清单均匹配的空闲候选接手。
  async function reloadPlugins(id: string, current: () => boolean) {
    if (!scope || closing || !current()) throw new Error("会话繁忙");
    const previous = connection;
    const { directory } = scope;
    const candidate = await sdk.open(binaryPath, {
      ...scope,
      operation: "session.get",
      source: id,
      parent: undefined,
    });
    const pending: { stream: Stream; stop: Stop }[] = [];
    const assertCurrent = () => {
      if (closing || previous !== connection || !current())
        throw new Error("会话已变化");
    };
    const params = { directory, sessionID: id };
    const asTransport = (client: typeof connection): SdkTransport => ({
      request: client.request.bind(client),
      subscribe: () => Promise.reject(new Error()),
    });
    try {
      assertCurrent();
      const info = asRecord(await candidate.request("session.get", params));
      if (info?.id !== id || nativeWorkspaceId(info.workspaceID) !== workspace)
        throw new Error("候选工作区不一致");
      const plugins = candidate.plugins ?? [];
      if (plugins.length) {
        const statuses = asRecord(
          await candidate.request("mcp.status", { directory }),
        );
        const names = await workspaceNames(
          asTransport(candidate),
          directory,
          workspace,
          "tools",
          assertCurrent,
        );
        for (const name of plugins) {
          const row = asRecord(statuses?.[name]);
          const prefix = "mcp__" + name.replaceAll(":", "_") + "__";
          if (
            row?.scope !== "dynamic" ||
            row.status !== "connected" ||
            !names.some((tool) => tool.startsWith(prefix))
          ) {
            throw new Error("候选服务工具未就绪");
          }
        }
      }
      const [old, next] = await Promise.all(
        [previous, candidate].map((client) =>
          readHistory(asTransport(client), directory, id, current),
        ),
      );
      if (JSON.stringify(old) !== JSON.stringify(next))
        throw new Error("原会话历史不一致");
      for (const stream of streams.values()) {
        if (!stream.stop) throw new Error("原订阅尚未建立");
        const stop = await candidate.subscribe(
          directory,
          workspace,
          (event) => {
            if (connection === candidate && !closing)
              for (const receive of stream.listeners) receive(event);
          },
        );
        pending.push({ stream, stop });
      }
      assertCurrent();
      if (
        pending.length !== streams.size ||
        pending.some(({ stream }) => !stream.listeners.size)
      )
        throw new Error("订阅已变化");
      connection = candidate;
      for (const { stream, stop } of pending) {
        release(stream.stop);
        stream.stop = stop;
      }
      await previous.close().catch(() => logger.warn("原会话释放失败"));
    } finally {
      if (connection !== candidate) {
        for (const { stop } of pending) release(stop);
        await candidate.close();
      }
    }
  }
  return {
    ...(scope
      ? {
          reloadPlugins,
          release(this: { close: () => Promise<void> }) {
            return this.close();
          },
        }
      : sdk.sessionLeases
        ? {
            forSession: (next: SessionLeaseScope, forSwitch = false) => {
              assertOpen();
              return openTransport(
                host,
                binaryPath,
                next,
                forSwitch ? connection : undefined,
              );
            },
          }
        : {}),
    get plugins() {
      return scope ? connection.plugins : undefined;
    },
    projectMcp: host.mcp?.project,
    modelPreferences: host.storage,
    get version() {
      return connection.version;
    },
    async request(method, params) {
      assertOpen();
      const previous = connection;
      try {
        const value = await previous.request(method, params);
        if (scope && (method === scope.operation || method === "session.get")) {
          const info = asRecord(value);
          workspace = nativeWorkspaceId(info?.workspaceID);
        }
        return value;
      } catch (error) {
        if (scope || !stale(error) || closing) throw error;
        const read = [
          "session.list",
          "session.get",
          "session.messages",
          "session.status",
          "mcp.status",
          "config.providers",
          "config.get",
          "global.config.get",
          "workspaces.skills",
          "workspaces.tools",
          "skill.list",
          "permission.list",
          "question.list",
          "command.list",
        ].includes(method);
        try {
          await renew(previous);
        } catch (reopenError) {
          if (!read) throw error;
          throw reopenError;
        }
        assertOpen();
        if (!read) throw error;
        return connection.request(method, params);
      }
    },
    async subscribe(directory, listener) {
      assertOpen();
      if (!isAbsolutePath(directory))
        throw new Error("SDK_NOT_SENT 事件订阅需要绝对目录");
      const key = pathKey(directory);
      const stream = streams.get(key) ?? start(directory, key);
      // 每次订阅独立计数，即使调用方传入同一个函数。
      const receive: Listener = (event) => listener(event);
      stream.listeners.add(receive);
      await stream.ready;
      if (streams.get(key) !== stream)
        throw new Error("SDK_NOT_SENT CodeAgent 事件流已失效");
      return () => {
        if (stream.listeners.delete(receive) && !stream.listeners.size)
          retire(key, stream);
      };
    },
    close() {
      if (!closing) {
        for (const [key, stream] of streams) retire(key, stream);
        // 已建立的订阅先退订。仍在握手的订阅由关闭原生句柄取消。
        closing = Promise.allSettled([...retiring, reopening]).then(() =>
          connection.close(),
        );
      }
      return closing;
    },
  };
}
