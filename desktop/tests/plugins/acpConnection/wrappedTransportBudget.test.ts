import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopAcpConnection } from "../../../src/plugins/acpConnection/lifecycle/connectionService.ts";
import { ACP_CONNECTION_POOL_SIZE } from "../../../src/plugins/acpConnection/types.ts";
import { createAgentTransport } from "../../../src/plugins/agents/launch/agentTransport.ts";
import { forwardingTransport } from "../../helpers/forwardingTransport.ts";
import type { AgentAdapter } from "../../../src/plugins/agents/registry/adapterTypes.ts";
import type { HostCommands } from "../../../src/plugins/host/types.ts";
import type { HostService } from "../../../src/plugins/host/service.ts";
import { standardAcpPeer } from "../../helpers/standardAcpPeer.ts";

const bases: DesktopAcpConnection[] = [];
afterEach(async () => {
  for (const base of bases.splice(0)) await base.shutdown().catch(() => {});
});

function base() {
  const host = {
    isNative: () => false,
    openDevelopmentAcpTransport: vi.fn(() =>
      Promise.resolve(standardAcpPeer().client),
    ),
  } as unknown as HostService;
  const service = new DesktopAcpConnection(host, {});
  bases.push(service);
  return service;
}

const wrappingAdapter = {
  id: "wrapped",
  displayName: "wrapped",
  notes: [],
  clientInfo: { name: "test" },
  buildLaunch: () => ({ command: ["x"], cwd: null, extraEnv: {} }),
  createTransport: async (launch, context) => {
    const raw = await context.createRawTransport(launch);
    return raw ? forwardingTransport(raw) : null;
  },
} satisfies AgentAdapter;

describe("增强层包装的进程通道", () => {
  it("建连时按同一物理进程计额度，能占满全部连接", async () => {
    const service = base();
    for (let index = 0; index < ACP_CONNECTION_POOL_SIZE; index++) {
      const transport = await createAgentTransport(
        { command: ["x"], cwd: null, extraEnv: {} },
        {
          createTransport: service.createTransport.bind(service),
          adapter: wrappingAdapter,
          commands: {} as HostCommands,
        },
      );
      expect(() => service.createConnection(transport!, 1)).not.toThrow();
    }
  });

  it("增强层拿到进程后出错或放弃，进程当场回收、额度不漏", async () => {
    const service = base();
    const failing = (mode: "throw" | "null") =>
      ({
        ...wrappingAdapter,
        createTransport: async (launch, context) => {
          await context.createRawTransport(launch);
          if (mode === "throw") throw new Error("包装失败");
          return null;
        },
      }) satisfies AgentAdapter;
    const launch = { command: ["x"], cwd: null, extraEnv: {} };
    const options = (adapter: AgentAdapter) => ({
      createTransport: service.createTransport.bind(service),
      adapter,
      commands: {} as HostCommands,
    });
    for (let index = 0; index < ACP_CONNECTION_POOL_SIZE; index++) {
      await expect(
        createAgentTransport(launch, options(failing("throw"))),
      ).rejects.toThrow("包装失败");
      await expect(
        createAgentTransport(launch, options(failing("null"))),
      ).resolves.toBeNull();
    }
    await vi.waitFor(async () => {
      const transport = await createAgentTransport(
        launch,
        options(wrappingAdapter),
      );
      expect(() => service.createConnection(transport!, 1)).not.toThrow();
    });
  });
});
