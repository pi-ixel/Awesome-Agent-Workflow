import { describe, expect, it, vi } from "vitest";
import { createTransportPair } from "../../../../../src/plugins/acpConnection/protocol/transport/inMemoryTransport.ts";
import { createAgentTransport } from "../../../../../src/plugins/agents/launch/agentTransport.ts";
import { antigravityAgentAdapter } from "../../../../../src/plugins/agents/enhancements/antigravity/adapter.ts";
import {
  prepareAntigravityLaunch,
  resolveAntigravityExecutable,
} from "../../../../../src/plugins/agents/enhancements/antigravity/settings.ts";
import {
  executableConfiguration,
  probe,
  probeAuthStatus,
  probeExecutable,
} from "../../../../../src/plugins/agents/enhancements/antigravity/settings.ts";
import type { AgentSettingsAccess } from "../../../../../src/plugins/agents/configuration/types.ts";
import { forwardingTransport } from "../../../../helpers/forwardingTransport.ts";
import { builtinAgentAdapters } from "../../../../../src/plugins/agents/registry/builtins.ts";
import { resolveAgentAdapter } from "../../../../../src/plugins/agents/registry/registry.ts";
import type {
  AgentAdapter,
  AgentLaunch,
  AgentTransportContext,
} from "../../../../../src/plugins/agents/registry/adapterTypes.ts";
import type { HostCommands } from "../../../../../src/plugins/host/types.ts";

/** 把同步实现包成返回 Promise 的模拟函数。 */
function resolving<A extends unknown[], R>(impl: (...args: A) => R) {
  return vi.fn((...args: A) => Promise.resolve(impl(...args)));
}

function createMockHost(overrides: Partial<HostCommands> = {}): HostCommands {
  return {
    pathExists: resolving(() => false),
    runCommand: resolving(() => ({ code: 1, stdout: "", stderr: "" })),
    ...overrides,
  };
}

describe("antigravity enhancement & createTransport hook", () => {
  it("registers antigravity in builtinAgentAdapters and resolves by id", () => {
    expect(builtinAgentAdapters.map((item) => item.id)).toContain(
      "antigravity",
    );
    const resolved = resolveAgentAdapter("antigravity", []);
    expect(resolved?.source).toBe("builtin");
    expect(resolved?.adapter.id).toBe("antigravity");
    expect(resolved?.adapter.displayName).toBe("Antigravity");
  });

  it("builds default agy acp launch and respects executablePath override", () => {
    expect(
      antigravityAgentAdapter.buildLaunch({ workspacePath: "D:/repo" }),
    ).toEqual({
      command: ["agy", "acp"],
      cwd: "D:/repo",
      extraEnv: {},
    });

    expect(
      antigravityAgentAdapter.buildLaunch({
        workspacePath: "D:/repo",
        executablePath: "C:/Tools/agy.exe",
      }),
    ).toEqual({
      command: ["C:/Tools/agy.exe", "acp"],
      cwd: "D:/repo",
      extraEnv: {},
    });
  });

  it("resolves Windows extensionless executable path to .exe/.cmd/.bat", async () => {
    const host = createMockHost({
      pathExists: resolving((p: string) => p === "C:/Tools/agy.cmd"),
    });
    const resolved = await resolveAntigravityExecutable("C:/Tools/agy", host);
    expect(resolved).toBe("C:/Tools/agy.cmd");

    const prepared = await prepareAntigravityLaunch(
      { command: ["C:/Tools/agy", "acp"], cwd: "D:/repo", extraEnv: {} },
      host,
    );
    expect(prepared.command).toEqual(["C:/Tools/agy.cmd", "acp"]);
  });

  it("rejects unsupported Windows extension and missing executable path", async () => {
    const host = createMockHost({
      pathExists: resolving(() => false),
    });
    await expect(
      resolveAntigravityExecutable("C:/Tools/agy.ps1", host),
    ).rejects.toThrow("路径类型不支持");
    await expect(
      resolveAntigravityExecutable("C:/Tools/agy.exe", host),
    ).rejects.toThrow("路径不存在");
  });

  it("probes agy on PATH via where/which and skips sh shims", async () => {
    const host = createMockHost({
      runCommand: resolving((cmd: string) =>
        cmd === "where"
          ? {
              code: 0,
              stdout: "C:/Tools/agy\r\nC:/Tools/agy.cmd\r\n",
              stderr: "",
            }
          : { code: 1, stdout: "", stderr: "" },
      ),
      pathExists: resolving((p: string) => p === "C:/Tools/agy.cmd"),
    });
    expect(await probeExecutable(host)).toBe("C:/Tools/agy.cmd");
  });

  it("reports authenticated, unauthenticated, and not-installed badges via probe", async () => {
    const createAccess = (): AgentSettingsAccess => {
      const data: Record<string, Record<string, unknown>> = {};
      const state: Record<string, Record<string, unknown>> = {};
      return {
        getAgentSettings: (id) => data[id] ?? {},
        setAgentSettings: (id, patch) => {
          data[id] = { ...(data[id] ?? {}), ...patch };
        },
        getAgentSettingsState: (id) => state[id] ?? {},
        setAgentSettingsState: (id, patch) => {
          state[id] = { ...(state[id] ?? {}), ...patch };
        },
      };
    };

    const controller = new AbortController();

    // 1. Authenticated
    const accessOk = createAccess();
    const hostOk = createMockHost({
      runCommand: resolving((cmd: string, args: readonly string[]) => {
        if (cmd === "where") {
          return { code: 0, stdout: "C:/Tools/agy.exe\r\n", stderr: "" };
        }
        if (cmd === "C:/Tools/agy.exe" && args.join(" ") === "login --status") {
          return { code: 0, stdout: "Quota: OK", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      }),
      pathExists: resolving((p: string) => p === "C:/Tools/agy.exe"),
    });
    await probe(accessOk, hostOk, controller.signal);
    const cfgOk = executableConfiguration(accessOk, {
      commands: hostOk as never,
      signal: controller.signal,
    });
    expect(cfgOk.statusBadge).toEqual({
      label: "已登录",
      tone: "ok",
      detail: "C:/Tools/agy.exe",
    });
    expect(cfgOk.autoProbe).toBe(true);

    // 2. Installed but unauthenticated
    const accessNoAuth = createAccess();
    const hostNoAuth = createMockHost({
      runCommand: resolving((cmd: string, args: readonly string[]) => {
        if (cmd === "where") {
          return { code: 0, stdout: "C:/Tools/agy.exe\r\n", stderr: "" };
        }
        if (cmd === "C:/Tools/agy.exe" && args.join(" ") === "login --status") {
          return {
            code: 1,
            stdout: "",
            stderr: "Not signed in.",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      }),
      pathExists: resolving((p: string) => p === "C:/Tools/agy.exe"),
    });
    await probe(accessNoAuth, hostNoAuth, controller.signal);
    const cfgNoAuth = executableConfiguration(accessNoAuth, {
      commands: hostNoAuth as never,
      signal: controller.signal,
    });
    expect(cfgNoAuth.statusBadge?.label).toBe("未登录");
    expect(cfgNoAuth.statusBadge?.tone).toBe("warn");
    expect(cfgNoAuth.account?.isLoggedIn).toBe(false);

    // 3. Not installed
    const accessMissing = createAccess();
    const hostMissing = createMockHost();
    await probe(accessMissing, hostMissing, controller.signal);
    const cfgMissing = executableConfiguration(accessMissing, {
      commands: hostMissing as never,
      signal: controller.signal,
    });
    expect(cfgMissing.statusBadge?.label).toBe("未安装");
    expect(cfgMissing.statusBadge?.tone).toBe("neutral");

    // Direct auth probe fallback when offline/unknown
    const hostOffline = createMockHost({
      runCommand: resolving(() => ({
        code: 1,
        stdout: "",
        stderr: "network timeout",
      })),
    });
    expect(await probeAuthStatus(hostOffline, "C:/Tools/agy.exe")).toBe(
      "unknown",
    );
  });

  it("speaks standard ACP over the raw pipe without a custom transport", () => {
    expect(antigravityAgentAdapter.createTransport).toBeUndefined();
  });

  it("invokes adapter.createTransport hook in createAgentTransport", async () => {
    const pair = createTransportPair();
    const rawFactory = resolving(() => pair.client);
    const customHook = vi.fn(
      async (launch: AgentLaunch, ctx: AgentTransportContext) => {
        const raw = await ctx.createRawTransport(launch);
        return raw ? forwardingTransport(raw) : null;
      },
    );
    const adapter: AgentAdapter = {
      ...antigravityAgentAdapter,
      prepareLaunch: undefined,
      createTransport: customHook,
    };

    const transport = await createAgentTransport(
      { command: ["agy", "acp"], cwd: "D:/repo", extraEnv: {} },
      {
        adapter,
        commands: createMockHost(),
        createTransport: rawFactory,
        isolated: true,
      },
    );

    expect(customHook).toHaveBeenCalledTimes(1);
    expect(rawFactory).toHaveBeenCalledWith({
      command: ["agy", "acp"],
      cwd: "D:/repo",
      extraEnv: {},
      isolated: true,
    });
    expect(transport).not.toBeNull();
    expect(transport).not.toBe(pair.client);
  });
});
