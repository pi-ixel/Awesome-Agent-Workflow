import "../helpers/workbenchOwner.ts";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AgentsSettingsSection } from "../../src/plugins/agents/ui/AgentsSettings.tsx";
import { createAgentSwitchProgress } from "../../src/plugins/agents/ui/agentSwitchProgress.ts";
import { startSdkRuntime } from "../helpers/sdkRuntime.ts";
import { standardAcpPeer } from "../helpers/standardAcpPeer.ts";

// 从真实设置入口走到运行方式注册表和连接池，只替换宿主传输。
it.each(["acp", "sdk"] as const)(
  "切换到 %s 时确认框不依赖检测，确认只准备一个目标连接",
  async (target) => {
    const { runtime, open } = startSdkRuntime(
      target === "sdk" ? "acp" : "sdk",
      true,
    );
    try {
      const { agents, agentRuntime, project } = await runtime.ready;
      const probe = vi.spyOn(agents, "probeRuntime");
      const prepare = vi.spyOn(agentRuntime.protocol, "prepareSwitch");
      const acp = vi
        .spyOn(agents, "openTransport")
        .mockImplementation(() => Promise.resolve(standardAcpPeer().client));
      const progress = createAgentSwitchProgress(project.sessions, agents);
      render(
        <AgentsSettingsSection
          agents={agents}
          workspace={project.projects.workspace}
          switchAgent={progress.start}
        />,
      );
      const row = within(
        screen.getByLabelText("agent-CodeAgent · " + target.toUpperCase()),
      );
      fireEvent.click(row.getByRole("button", { name: /CodeAgent.*内置/ }));
      expect(probe).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
      expect(acp).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "确认切换" }));
      await waitFor(() =>
        expect(progress.store.getState().current?.status).toBe("success"),
      );
      expect(probe).not.toHaveBeenCalled();
      expect(prepare).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledTimes(target === "sdk" ? 1 : 0);
      expect(acp).toHaveBeenCalledTimes(target === "acp" ? 1 : 0);
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe(target);
      if (target === "acp") {
        const protocol = agentRuntime.protocol;
        await protocol.prepare(
          agents.resolve("codeagent", "acp")!,
          protocol.selection!.agentKey,
          {},
        );
        expect(acp).toHaveBeenCalledTimes(2);
      }
    } finally {
      await runtime.shutdown();
      vi.restoreAllMocks();
    }
  },
);

it.each(["acp", "sdk"] as const)(
  "切换到 %s 时目标服务不可用也只尝试一次，保留原运行方式",
  async (target) => {
    const source = target === "sdk" ? "acp" : "sdk";
    const { runtime, open } = startSdkRuntime(source, true);
    try {
      const { agents, agentRuntime, project } = await runtime.ready;
      const probe = vi.spyOn(agents, "probeRuntime");
      const unavailable = new Error("目标不可用");
      open.mockRejectedValue(unavailable);
      const acp = vi
        .spyOn(agents, "openTransport")
        .mockRejectedValue(unavailable);
      const progress = createAgentSwitchProgress(project.sessions, agents);
      const commit = vi.fn();
      await expect(
        progress.start("codeagent", undefined, {
          runtimeId: target,
          commit,
        }),
      ).rejects.toThrow("目标不可用");
      expect(commit).not.toHaveBeenCalled();
      expect(probe).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(target === "sdk" ? 1 : 0);
      expect(acp).toHaveBeenCalledTimes(target === "acp" ? 1 : 0);
      expect(agentRuntime.protocol.selectedRuntime?.("codeagent")).toBe(source);
    } finally {
      await runtime.shutdown();
      vi.restoreAllMocks();
    }
  },
);
