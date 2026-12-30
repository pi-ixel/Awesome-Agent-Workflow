import type { AgentAdapter } from "../../registry/adapterTypes.ts";
import {
  ANTIGRAVITY_AGENT_ID,
  ANTIGRAVITY_COMMAND,
  prepareAntigravityLaunch,
  configuredExecutable,
  executableConfiguration,
  initializeConfiguration,
} from "./settings.ts";

/** Google Antigravity CLI (agy acp) 原生 ACP 适配器。 */
export const antigravityAgentAdapter: AgentAdapter = {
  id: ANTIGRAVITY_AGENT_ID,
  displayName: "Antigravity",
  icon: { src: "/model-icons/antigravity-color.svg" },
  supportsSteer: true,
  cancellationGraceMs: 5000,
  // 每轮结果带本轮 token 用量；上下文占比另由 usage_update 报。
  turnUsageBasis: "prompt-total",
  promptUsage: { accounting: "turn" },
  settingsDefaults: { executablePath: "" },
  configuredExecutable,
  executableConfiguration,
  initializeConfiguration,
  prepareLaunch: prepareAntigravityLaunch,
  buildLaunch({ executablePath, workspacePath }) {
    return {
      command: [executablePath?.trim() || ANTIGRAVITY_COMMAND, "acp"],
      cwd: workspacePath,
      extraEnv: {},
    };
  },
  clientInfo: { name: "aaw-desktop", version: "0.1.0" },
  notes: [
    "启动命令：agy acp（Google Antigravity CLI 原生 ACP 入口）",
    "标准取消后等待 5 秒，仍未结束则终止当前 Agent 进程树。",
  ],
};
