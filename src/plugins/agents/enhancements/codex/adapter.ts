import type { AgentAdapter } from "../../registry/adapterTypes.ts";
import { createCodexTransport } from "./bridge.ts";
import {
  CODEX_AGENT_ID,
  CODEX_COMMAND,
  prepareCodexLaunch,
  configuredExecutable,
  executableConfiguration,
  initializeConfiguration,
} from "./settings.ts";

/** OpenAI Codex CLI (codex app-server) 原生桥接适配器。 */
export const codexAgentAdapter: AgentAdapter = {
  inlineEditRequirements: {
    acp: {
      effort: "verified",
      unverified: "尚未验证能禁用执行工具和外部 MCP，并隔离主聊天的连接。",
    },
  },
  id: CODEX_AGENT_ID,
  displayName: "Codex",
  icon: { src: "/model-icons/openai.svg", mono: true },
  supportsSteer: true,
  // 一个进程同时跑多个会话：不写时一个连接一次只跑一轮，后开的会话要等前一个整轮结束。
  maxConcurrentRequests: 5,
  cancellationGraceMs: 5000,
  // 每轮结果带本轮 token 用量；上下文占比另由 usage_update 报。
  turnUsageBasis: "prompt-total",
  promptUsage: { accounting: "turn" },
  settingsDefaults: { executablePath: "" },
  configuredExecutable,
  executableConfiguration,
  initializeConfiguration,
  prepareLaunch: prepareCodexLaunch,
  createTransport: createCodexTransport,
  async deleteSession(host, launch, sessionId) {
    if (!host.deleteAgentSession || !launch.cwd) {
      throw new Error("当前宿主不支持彻底删除会话");
    }
    if (
      launch.command.length !== 2 ||
      launch.command[1] !== "app-server" ||
      Object.keys(launch.extraEnv).length
    ) {
      throw new Error("无法核验 Codex 启动配置");
    }
    await host.deleteAgentSession(CODEX_AGENT_ID, sessionId, launch.cwd);
  },
  buildLaunch({ executablePath, workspacePath }) {
    return {
      command: [executablePath?.trim() || CODEX_COMMAND, "app-server"],
      cwd: workspacePath,
      extraEnv: {},
    };
  },
  clientInfo: { name: "aaw-desktop", version: "0.1.0" },
  notes: [
    "启动命令：codex app-server（原生单进程多会话 JSON-RPC 桥接，零 Node / 零 Sidecar）",
    "能力：推理强度按模型给出的档位切换、只读沙箱模式、权限审批、中断竞态保护；插话与其他 Agent 一致，先停当前一轮再发。",
    "标准取消后等待 5 秒，仍未结束则终止当前 Agent 进程树。",
  ],
};
