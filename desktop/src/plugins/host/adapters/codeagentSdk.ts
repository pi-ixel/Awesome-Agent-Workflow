import { Channel } from "@tauri-apps/api/core";
import { asRecord, asString } from "../../../shared/valueGuards.ts";
import type { HostResources } from "../lifecycle/effects.ts";
import type {
  CodeAgentSdkConnection,
  CodeAgentSdkHost,
  SessionLeaseScope,
} from "../service.ts";
import type { NativeInvoke } from "./invoke.ts";

/** 一个连接只拥有自己的订阅。关闭句柄时 Rust 同步取消它的全部在途请求和流。 */
export function createCodeAgentSdkHost(
  invoke: NativeInvoke,
  resources: HostResources,
): CodeAgentSdkHost {
  const open = (
    binaryPath: string,
    scope?: SessionLeaseScope,
    preparedHandle?: string,
  ): Promise<CodeAgentSdkConnection> =>
    resources.acquire<CodeAgentSdkConnection>(async () => {
      const result = asRecord(
        await invoke("codeagent_sdk_open", {
          binaryPath,
          ...(scope && { scope }),
          ...(preparedHandle && { preparedHandle }),
        }),
      );
      const handle = asString(result?.handle);
      const version = asString(result?.version);
      if (!handle) throw new Error("SDK_NOT_SENT CodeAgent 连接句柄无效");
      const streams = new Map<string, Channel<unknown>>();
      let isClosed = false;
      const close = resources.own(async () => {
        isClosed = true;
        for (const channel of streams.values()) channel.onmessage = () => {};
        streams.clear();
        await invoke("codeagent_sdk_close", { handle });
      });
      if (!version) {
        await close();
        throw new Error("SDK_NOT_SENT CodeAgent 版本无效");
      }

      const active = () => !isClosed && resources.isActive();
      function assertOpen() {
        if (!active()) throw new Error("SDK_NOT_SENT CodeAgent 连接已关闭");
      }

      return {
        version,
        ...(!scope && {
          async leaseForSwitch(next: SessionLeaseScope) {
            assertOpen();
            return open(binaryPath, next, handle);
          },
        }),
        plugins: Array.isArray(result?.plugins)
          ? result.plugins.filter(
              (name): name is string => typeof name === "string",
            )
          : [],
        async request(method, params) {
          assertOpen();
          const response = await invoke("codeagent_sdk_request", {
            handle,
            method,
            params,
          });
          if (!active())
            throw new Error("SDK_UNKNOWN CodeAgent 连接已关闭，请核对执行结果");
          return response;
        },
        async subscribe(directory, workspace, receive) {
          assertOpen();
          const subscription = crypto.randomUUID();
          const channel = new Channel<unknown>((value) => {
            if (!active() || !streams.has(subscription)) return;
            const event = asRecord(value);
            if (!event) return;
            if (
              typeof event.type === "string" ||
              (!directory && typeof asRecord(event.payload)?.type === "string")
            )
              receive(event);
          });
          streams.set(subscription, channel);
          const unsubscribe = async () => {
            if (!streams.delete(subscription)) return;
            channel.onmessage = () => {};
            await invoke("codeagent_sdk_unsubscribe", {
              handle,
              subscription,
            });
          };
          try {
            await invoke("codeagent_sdk_subscribe", {
              handle,
              directory,
              workspace,
              subscription,
              channel,
            });
            assertOpen();
            return unsubscribe;
          } catch (error) {
            // 在握手应答丢失时也回收可能已安装的订阅，保留原始错误。
            await unsubscribe().catch(() => {});
            throw error;
          }
        },
        close: () => close(),
      };
    });
  return { sessionLeases: true, open };
}
