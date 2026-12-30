import { expect, it } from "vitest";
import { resolveAutoPermission } from "../../../src/plugins/project/interactions/permissionPolicy.ts";
import { sessionChildren } from "../../../src/plugins/codeagentSdk/sessions/forks.ts";
import { historyModel } from "../../../src/plugins/codeagentSdk/sessions/sessionCatalog.ts";
import { modelDisplay } from "../../../src/plugins/project/conversation/modelDisplay.ts";

it("自动审批只限有完整目标的已知 SDK 操作，不继承永久授权，ACP 策略不变", () => {
  const once = { optionId: "o", name: "一次", kind: "allow_once" } as const;
  const always = { optionId: "a", name: "长期", kind: "allow_always" } as const;
  const permission = {
    sessionId: "s",
    requestId: "r",
    callId: "c",
    operation: "read",
    targets: ["D:/project/src"],
  };
  const auto = (patch: Record<string, unknown>) =>
    resolveAutoPermission("auto-allow", [always, once], {
      sdkPermission: { ...permission, ...patch },
    });
  expect(auto({})).toEqual({ outcome: "selected", optionId: "o" });
  expect(auto({ callId: undefined })).toEqual({
    outcome: "selected",
    optionId: "o",
  });
  expect(
    auto({
      operation: "mcp__plugin_aaw_session__list",
      targets: ["aaw-visual"],
    }),
  ).toEqual({ outcome: "selected", optionId: "o" });
  for (const bad of [
    { operation: "mcp__unknown__call" },
    { operation: "novel" },
    { callId: null },
    { requestId: "  " },
    { operation: undefined },
    { targets: [] },
    { targets: ["*"] },
    { callId: "" },
    { sessionId: "" },
    { requestId: "" },
  ])
    expect(auto(bad)).toBeNull();
  expect(
    resolveAutoPermission("auto-allow", [always], {
      sdkPermission: permission,
    }),
  ).toBeNull();
  expect(
    resolveAutoPermission("ask", [once], { sdkPermission: permission }),
  ).toBeNull();
  expect(resolveAutoPermission("auto-allow", [always])).toEqual({
    outcome: "selected",
    optionId: "a",
  });
});

it("Fork 父子核对把旧 default 和空快照视为未绑定，不能跨真实工作区认领", () => {
  const children = ["default", "", undefined, "ws_a", "ws_b"].map(
    (workspaceID, index) => ({
      id: "s" + index,
      parentID: "parent",
      directory: "D:/A",
      workspaceID,
    }),
  );
  for (const id of ["default", null]) {
    expect(sessionChildren(children, "parent", "D:/A", id)).toEqual(
      children.slice(0, 3),
    );
  }
  expect(sessionChildren(children, "parent", "D:/A", "ws_a")).toEqual([
    children[3],
  ]);
});

it("end_turn 保留最后一次成功主回复的完整模型，工具、子任务和失败不覆盖", () => {
  const info = {
    role: "assistant",
    finish: "end_turn",
    providerID: "openai",
    modelID: "GLM-5.3-CodeAgent",
  };
  const model = historyModel([
    { info },
    ...[
      { finish: "tool_calls" },
      { summary: true },
      { subagent: true },
      { parentSessionID: "child" },
      { error: {} },
    ].map((delta) => ({ info: { ...info, modelID: "ignore", ...delta } })),
  ]);
  expect(model).toBe("openai/GLM-5.3-CodeAgent");
  expect(modelDisplay(model!)).toBe("GLM-5.3-CodeAgent");
  expect(modelDisplay("provider/a/b")).toBe("a/b");
});
