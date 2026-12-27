import { expect, it, vi } from "vitest";
import { declarations } from "../../../src/plugins/acpRuntime/sessions/operations.ts";
import { createRuntime } from "../../../src/plugins/agentRuntime/core/registry.ts";
import type { InlineEdit } from "../../../src/plugins/agentRuntime/service.ts";
import { antigravityAgentAdapter } from "../../../src/plugins/agents/enhancements/antigravity/adapter.ts";
import { codeAgentAdapter } from "../../../src/plugins/agents/enhancements/codeagent/adapter.ts";
import { codexAgentAdapter } from "../../../src/plugins/agents/enhancements/codex/adapter.ts";
import { chrysAgentAdapter } from "../../../src/plugins/agents/enhancements/icode/adapter.ts";
import { createInlineInspection } from "../../../src/plugins/project/workspace/inlineEligibility.ts";
import { emptyWorkspace } from "../../../src/plugins/project/workspace/types.ts";

const folder = "D:/ordinary-folder";
const workspace = { ...emptyWorkspace, selectedPath: folder };
const adapters = [
  codeAgentAdapter,
  chrysAgentAdapter,
  codexAgentAdapter,
  antigravityAgentAdapter,
];

function fixture() {
  const agents = {
    selectedId: codeAgentAdapter.id,
    resolve: vi.fn((id?: string) => adapters.find((a) => a.id === id) ?? null),
  };
  const runtime = createRuntime();
  // 空运行服务只用于注册所有权，不能准备、发送或证明任何通道可用。
  const register = (id: string) =>
    runtime.register({
      id,
      isDefault: true,
      declarations,
      service: createRuntime(),
    });
  const capabilities = vi.fn<InlineEdit["capabilities"]>(
    runtime.inlineEdit.capabilities,
  );
  const inspect = createInlineInspection(agents, { capabilities });
  return { agents, register, capabilities, inspect };
}

it.each([
  [codeAgentAdapter, "acp"],
  [codeAgentAdapter, "sdk"],
  [chrysAgentAdapter, "acp"],
  [codexAgentAdapter, "acp"],
] as const)("无 Git、无会话也能查通道限制 %#", (adapter, id) => {
  const { agents, register, capabilities, inspect } = fixture();
  agents.selectedId = adapter.id;
  register(id);
  expect(inspect(workspace, "d:\\ordinary-folder")).toEqual({
    channel: {
      agentId: adapter.id,
      displayName: adapter.displayName,
      runtimeId: id,
    },
    reason: "unverified",
    message: adapter.inlineEditRequirements?.[id]?.unverified,
  });
  expect(capabilities.mock.calls).toEqual([[{ adapter }]]);
});

it("手动选择只影响本次查询，Agent 失效时不回退", () => {
  const { agents, register, inspect } = fixture();
  register("acp");
  const selected = (id?: string) =>
    inspect(workspace, folder, id).channel?.agentId;
  expect(selected(chrysAgentAdapter.id)).toBe(chrysAgentAdapter.id);
  expect(inspect(workspace, folder, "removed").reason).toBe("agent");
  expect(inspect(workspace, folder, "").reason).toBe("agent");
  expect(inspect(workspace, folder, antigravityAgentAdapter.id).reason).toBe(
    "unsupported",
  );
  expect(selected()).toBe(codeAgentAdapter.id);
  agents.selectedId = codexAgentAdapter.id;
  expect(selected()).toBe(codexAgentAdapter.id);
});

it("运行插件卸载或切换后重新查资格，不沿用旧结果", () => {
  const { register, inspect } = fixture();
  const unregister = register("acp");
  const first = inspect(workspace, folder);
  expect(first.channel?.runtimeId).toBe("acp");
  expect(first).not.toHaveProperty("efforts");
  unregister();
  expect(inspect(workspace, folder).reason).toBe("runtime");
  register("sdk");
  expect(inspect(workspace, folder).channel?.runtimeId).toBe("sdk");
});

it("已关闭服务、已移除或私有项目不读取 Agent", () => {
  const { agents, capabilities, inspect } = fixture();
  const privateProject = { ...workspace, privatePaths: [folder] };
  for (const state of [undefined, emptyWorkspace, privateProject])
    expect(inspect(state, folder).reason).toBe("project");
  expect(inspect(workspace, folder + "/other").reason).toBe("project");
  expect(agents.resolve).not.toHaveBeenCalled();
  expect(capabilities).not.toHaveBeenCalled();
});

it("身份不符、错误或缺少绑定时不返回伪造支持项或泄露异常", () => {
  const { capabilities, inspect } = fixture();
  capabilities
    .mockImplementationOnce(() => {
      throw new Error("private-launch-config");
    })
    .mockReturnValueOnce({
      agentId: chrysAgentAdapter.id,
      requiresIsolatedConnection: false,
      available: false,
      reason: "unverified",
      message: "other-agent",
      efforts: [],
    })
    .mockReturnValueOnce({
      agentId: codeAgentAdapter.id,
      requiresIsolatedConnection: true,
      available: true,
      efforts: ["high"],
    });
  for (let i = 0; i < 3; i++) {
    const result = inspect(workspace, folder);
    expect(result.reason).toBe("unverified");
    expect(result.channel).toBeUndefined();
    expect(result.message).not.toMatch(/private-launch-config|other-agent/);
    expect(result).not.toHaveProperty("efforts");
  }
});
