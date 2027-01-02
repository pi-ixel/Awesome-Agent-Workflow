import {
  deriveTransport,
  type AcpConnectionService,
} from "../../acpConnection/service.ts";
import type { AcpTransport } from "../../host/types.ts";
import type { AgentAdapter, AgentLaunch } from "../registry/adapterTypes.ts";
import type { HostDiscoveryCommands } from "../../host/types.ts";

/** Resolve Agent-specific launch arguments before opening the selected host transport. */
export async function createAgentTransport(
  launch: AgentLaunch,
  options: {
    createTransport: AcpConnectionService["createTransport"];
    isolated?: boolean;
    adapter?: AgentAdapter;
    commands: HostDiscoveryCommands;
    signal?: AbortSignal;
  },
): Promise<AcpTransport | null> {
  options.signal?.throwIfAborted();
  launch =
    (await options.adapter?.prepareLaunch?.(
      launch,
      options.commands,
      options.signal,
    )) ?? launch;
  options.signal?.throwIfAborted();
  const createRawTransport = (target: AgentLaunch) =>
    options.createTransport({
      command: target.command,
      cwd: target.cwd ?? undefined,
      extraEnv: target.extraEnv,
      ...(target.proxyPolicy && { proxyPolicy: target.proxyPolicy }),
      isolated: options.isolated,
    });
  if (options.adapter?.createTransport) {
    let raw: AcpTransport | null = null;
    let derived: AcpTransport | null;
    try {
      derived = await options.adapter.createTransport(launch, {
        createRawTransport: async (target) =>
          (raw = await createRawTransport(target)),
        commands: options.commands,
        isolated: options.isolated,
        signal: options.signal,
      });
    } catch (error) {
      // 增强层拿到进程后出错：进程没人接手，当场回收，免得进程和连接额度一起漏掉。
      void (raw as AcpTransport | null)?.kill().catch(() => {});
      throw error;
    }
    if (!derived) {
      void (raw as AcpTransport | null)?.kill().catch(() => {});
      return null;
    }
    // 增强层包装同一进程时，连接额度仍需认出它已在启动时计入。
    return raw ? deriveTransport(derived, raw) : derived;
  }
  return createRawTransport(launch);
}
