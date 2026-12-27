import { createCodeAgentDialect, normalizePermission } from "./dialect.ts";
import { codeAgentSkillPackages } from "./skillPackages.ts";
import { codeAgentMcpManagement } from "./mcpManagement.ts";
import { prepareCodeAgentLaunch } from "./executable.ts";
import type { AgentAdapter } from "../../registry/adapterTypes.ts";
import {
  executableConfiguration,
  configuredExecutable,
  initializeConfiguration,
  migrateSettings,
} from "./settings.ts";

/** Standard ACP plus isolated tool/subagent, plan and configuration compatibility. */
export const codeAgentAdapter: AgentAdapter = {
  inlineEditRequirements: {
    acp: {
      effort: "none",
      unverified: "尚未验证只读工具限制和独立连接，取消超时可能中断主聊天。",
    },
    sdk: {
      effort: "verified",
      unverified: "尚未验证 SDK 能禁用写入和执行工具，并单独取消行内请求。",
    },
  },
  runtimeStores: ["acp", "sdk"],
  journalDiff: true,
  maxConcurrentRequests: 3,
  async deleteSession(host, launch, sessionId) {
    if (!host.deleteAgentSession || !launch.cwd)
      throw new Error("当前宿主不支持彻底删除会话");
    if (
      launch.command.length !== 2 ||
      launch.command[1] !== "acp" ||
      Object.keys(launch.extraEnv).length
    )
      throw new Error("无法核验 CodeAgent 启动配置");
    await host.deleteAgentSession("codeagent", sessionId, launch.cwd);
  },
  supportsSteer: true,
  imageOnlyPromptFallback: true,
  matchesImageReplaySuffix: (suffix) =>
    /^\s*\[已分析用户附件图片\]/u.test(suffix),
  readHistoryEvidence: async (host, sessionId, cwd) =>
    (await host.readAgentHistoryEvidence?.("codeagent", sessionId, cwd)) ??
    null,
  usageModelId: (model) =>
    model && !model.includes("/") ? `w3/${model}` : model,
  id: "codeagent",
  mcpManagement: codeAgentMcpManagement,
  skillLibrary: "codeagent",
  slashSkillSource: "catalog",
  skillPackages: codeAgentSkillPackages,
  promptUsageBasis: "prompt-total",
  displayName: "CodeAgent",
  promptUsage: { accounting: "turn-delta" },
  settingsDefaults: { executablePath: "", sdkExecutablePath: "" },
  migrateSettings,
  configuredExecutable,
  executableConfiguration,
  initializeConfiguration,
  cancellationGraceMs: 5000,
  createDialect: () => createCodeAgentDialect(),
  normalizePermission,
  prepareLaunch: prepareCodeAgentLaunch,
  buildLaunch({ executablePath, workspacePath }) {
    return {
      command: [executablePath?.trim() || "codeagent", "acp"],
      cwd: workspacePath,
      extraEnv: {},
    };
  },
  clientInfo: { name: "aaw-desktop", version: "0.1.0" },
  notes: [
    "启动命令：codeagent acp",
    "增强：真实工具名、子代理进度与历史、模型/模式确认、TodoWrite 计划与轮次后标题刷新；标准权限与表单。",
    "标准取消后等待 5 秒，仍未结束则终止当前 Agent 进程树；不代表对端已回滚工具操作。",
  ],
};
