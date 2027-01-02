import { expect, it } from "vitest";
import { sdkPermissionTool } from "../../../src/plugins/codeagentSdk/sessions/permission.ts";
import { resolveAutoPermission } from "../../../src/plugins/project/interactions/permissionPolicy.ts";

const once = { optionId: "once", name: "一次", kind: "allow_once" } as const;
const always = {
  optionId: "always",
  name: "长期",
  kind: "allow_always",
} as const;
const command = "powershell -Command Get-Location";

function auto(overrides: Record<string, unknown>) {
  const tool = sdkPermissionTool(
    { permission: "Bash", patterns: [], metadata: { command }, ...overrides },
    "sdk-1",
    "perm-1",
  );
  return resolveAutoPermission("auto-allow", [always, once], tool);
}

it("SDK Bash 的危险标记优先于明确命令和旧版字符串目标，异常标记也转人工", () => {
  for (const patterns of [[], ["pwd"]]) {
    for (const is_danger of [true, "false", 0, null]) {
      expect(auto({ patterns, metadata: { command, is_danger } })).toBeNull();
    }
  }
});

it("SDK 从待办清单恢复 Bash 时只按本次命令放行，不采纳建议授权规则", () => {
  const patterns = [{ type: "addRules", rules: [{ toolName: "Bash" }] }];
  const entry = {
    permission: " bash ",
    callID: "call-1",
    patterns,
    metadata: { command, is_danger: false },
  };
  expect(auto(entry)).toEqual({ outcome: "selected", optionId: "once" });
  expect(auto({ ...entry, metadata: {} })).toBeNull();
  expect(auto({ ...entry, permission: "read" })).toBeNull();
  expect(auto({ ...entry, permission: "unknown" })).toBeNull();
});

it("SDK Bash 保留旧字符串目标，但无效命令或混乱的目标不能互相替代", () => {
  expect(auto({ patterns: ["pwd"], metadata: {} })).toEqual({
    outcome: "selected",
    optionId: "once",
  });
  for (const command of [null, 1, "", "   ", " * "]) {
    expect(auto({ metadata: { command } })).toBeNull();
    expect(auto({ patterns: ["pwd"], metadata: { command } })).toBeNull();
  }
  for (const patterns of [
    null,
    "pwd",
    ["*"],
    [{ type: "unknown", rules: [] }],
    [{ type: "addRules", rules: null }],
    ["pwd", { type: "addRules", rules: [] }],
  ]) {
    expect(auto({ patterns })).toBeNull();
  }
});

it("SDK Bash 可省略调用 ID，重复提供的身份必须有效且一致", () => {
  const tool = { callID: "call-1" };
  expect(auto({ tool, callID: tool.callID })).toEqual({
    outcome: "selected",
    optionId: "once",
  });
  for (const invalid of [
    { tool, callID: "other" },
    { tool, callID: "" },
    { tool: { callID: null } },
    { callID: " " },
    { callID: 5 },
  ]) {
    expect(auto(invalid)).toBeNull();
  }
});
