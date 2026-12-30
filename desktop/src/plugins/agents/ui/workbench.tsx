import type { Context } from "cordis";
import { useStore } from "zustand";
import { AgentsSettingsSection } from "./AgentsSettings.tsx";
import type { AgentSwitchGuard } from "../service.ts";
import { BrainIcon } from "../../../shared/ui/icons.tsx";
import { createAgentSwitchProgress } from "./agentSwitchProgress.ts";
import { AgentSwitchPanel } from "./AgentSwitchPanel.tsx";

export const agentSettings = {
  name: "agent-settings",
  inject: ["agents", "workbench", "project"],
  apply(ctx: Context) {
    const { agents, workbench, project } = ctx;
    let switchGuard: AgentSwitchGuard | undefined;
    const progress = createAgentSwitchProgress(
      {
        switchAgent: (id, onProgress, runtime, signal) =>
          project.sessions.switchAgent(id, onProgress, runtime, signal),
      },
      agents,
      () => switchGuard,
    );
    ctx.effect(() =>
      workbench.register("overlays", {
        id: "agent-switch-progress",
        scope: "window",
        View: () => <AgentSwitchPanel controller={progress} />,
      }),
    );
    // 切换闸（可选服务）：确认切换后先停下用到当前 Agent 连接的工作再切
    // （单 Agent 原则：插件打开的会话与普通会话同池，切换必须先清场）。
    ctx.inject(["agentSwitchGuard"], (scoped) => {
      switchGuard = scoped.agentSwitchGuard;
      scoped.effect(() => () => {
        switchGuard = undefined;
      });
    });
    ctx.effect(() =>
      workbench.register("settings", {
        id: "agents",
        order: 20,
        label: "Agent",
        Icon: BrainIcon,
        View: () => (
          <AgentsSettingsSection
            agents={agents}
            workspace={project.projects.workspace}
            switchAgent={progress.start}
            switchGuard={switchGuard}
          />
        ),
      }),
    );
  },
};

export const name = "agents-workbench";
export const inject = ["agents", "workbench"];

export function apply(ctx: Context): void {
  const { agents, workbench } = ctx;
  ctx.effect(() =>
    workbench.register("about", {
      id: "active-agent",
      label: "agent",
      Value: function ActiveAgent() {
        const configuration = useStore(agents.configuration);
        return (
          <>{agents.resolve()?.displayName ?? configuration.activeAgentId}</>
        );
      },
    }),
  );
  ctx.effect(() =>
    workbench.register("settingsReset", {
      id: "agents",
      label: "Agent 选择、自定义 Agent 和 Agent 配置",
      reset: () => agents.resetPreferences(),
    }),
  );
}
