import type { Context } from "cordis";
import type { ProjectMcpHost } from "../../../contracts/mcp/runtime.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import { isAbsolutePath, pathKey } from "../../../shared/panelPaths.ts";

type Listener = (event: Record<string, unknown>) => void;
type Stop = () => Promise<void>;

export interface SdkTransport {
  readonly projectMcp?: ProjectMcpHost;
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
): Promise<SdkTransport & { version: string; close(): Promise<void> }> {
  if (!host.codeagentSdk)
    throw new Error("SDK_UNSUPPORTED 当前宿主不支持 CodeAgent SDK");
  const sdk = host.codeagentSdk;
  let connection = await sdk.open(binaryPath);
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
          stop = await previous.subscribe(directory, null, receive);
          if (previous !== connection) {
            release(stop);
            throw new Error("SDK_NOT_SENT SDK_DISCONNECTED SDK 连接已释放");
          }
        } catch (error) {
          if (!stale(error)) throw error;
          await renew(previous);
          assertOpen();
          if (streams.get(key) !== stream) throw error;
          stop = await connection.subscribe(directory, null, receive);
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

  return {
    projectMcp: host.mcp?.project,
    get version() {
      return connection.version;
    },
    async request(method, params) {
      assertOpen();
      const previous = connection;
      try {
        return await previous.request(method, params);
      } catch (error) {
        if (!stale(error) || closing) throw error;
        const read = [
          "session.list",
          "session.get",
          "session.messages",
          "session.status",
          "mcp.status",
          "config.providers",
          "config.get",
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
