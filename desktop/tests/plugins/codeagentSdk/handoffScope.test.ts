import { expect, it, vi } from "vitest";
import { verifyTranscript } from "../../../src/plugins/project/sessions/switchTranscript.ts";
import type { SessionItem } from "../../../src/plugins/project/conversation/types.ts";
import { resolveAutoPermission } from "../../../src/plugins/project/interactions/permissionPolicy.ts";
import { verifyWorkspace } from "../../../src/plugins/codeagentSdk/sessions/workspace.ts";
import { historyModel } from "../../../src/plugins/codeagentSdk/sessions/sessionCatalog.ts";
import { modelDisplay } from "../../../src/plugins/project/conversation/modelDisplay.ts";

const history: SessionItem[] = Array.from(
  { length: 10 },
  (_, i): SessionItem[] => [
    {
      kind: "user",
      id: "u" + i,
      messageId: "u" + i,
      createdAt: "",
      text: "问题 " + i,
    },
    {
      kind: "assistant",
      id: "a" + i,
      messageId: "a" + i,
      createdAt: "",
      text: "   正文 " + i + "\n" + "尾".repeat(250),
      isStreaming: false,
    },
  ],
).flat();

it("双向恢复逐条核对，不能靠尾部相同、代码缩进被抹掉或遗漏最后的用户输入通过", () => {
  const source = [...history, history[0]!];
  for (const changed of [
    source.slice(-3),
    history,
    source.filter((_, i) => i !== 8 && i !== 9),
    source.map((x, i) =>
      i === 9 && x.kind === "assistant" ? { ...x, text: x.text.trim() } : x,
    ),
    source.map((x, i) =>
      i === 6 && x.kind === "user"
        ? { ...x, attachments: [{ uri: "local:a" }] }
        : x,
    ),
    source.map((x, i) =>
      i === 6 && x.kind === "user" ? { ...x, messageId: "other" } : x,
    ),
  ]) {
    expect(() => verifyTranscript(source, changed)).toThrow();
    expect(() => verifyTranscript(changed, source)).toThrow();
  }
  const first = history[1]!;
  if (first.kind !== "assistant") throw new Error();
  expect(() =>
    verifyTranscript(
      [first],
      [
        { ...first, text: "   正文 0\r\n" },
        { ...first, text: "尾".repeat(250) },
      ],
    ),
  ).not.toThrow();
  const tool = {
    kind: "tool",
    id: "t",
    title: "读取",
    status: "completed",
    rawInput: { y: 2, x: 1 },
    rawOutput: "ok",
    toolCallId: "call",
  } as SessionItem;
  expect(() =>
    verifyTranscript(
      [tool],
      [{ ...tool, rawInput: { x: 1, y: 2 } } as SessionItem],
    ),
  ).not.toThrow();
  expect(() =>
    verifyTranscript(
      [tool],
      [{ ...tool, rawOutput: "changed" } as SessionItem],
    ),
  ).toThrow();
});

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
  for (const bad of [
    { operation: "novel" },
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

it("单目录兼容旧记录，多目录核对完整根集合并拒绝重复、缺失、替换和错误身份", async () => {
  const request = vi
    .fn()
    .mockResolvedValue({
      id: "w",
      cwd: "D:/A",
      additional_roots: ["D:/B", "D:/C"],
    });
  const api = { request, subscribe: () => Promise.resolve(() => {}) };
  for (const id of [null, undefined, ""]) {
    await expect(verifyWorkspace(api, "D:/A", [], id)).resolves.toBeUndefined();
    await expect(verifyWorkspace(api, "D:/A", ["D:/B"], id)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  await expect(
    verifyWorkspace(api, "D:/A", ["D:/C", "D:/B"], "w"),
  ).resolves.toBe("w");
  for (const paths of [["D:/B", "D:/B"], ["D:/B"], ["D:/B", "D:/D"]])
    await expect(verifyWorkspace(api, "D:/A", paths, "w")).rejects.toThrow();
  await expect(
    verifyWorkspace(api, "D:/A", ["D:/B", "D:/C"], "wrong"),
  ).rejects.toThrow();
  await verifyWorkspace(api, "D:/A", ["D:/B", "D:/C"], null, true);
  expect(request).toHaveBeenLastCalledWith("workspaces.create", {
    cwd: "D:/A",
    additional_roots: ["D:/B", "D:/C"],
    permission_policy: { mode: "default" },
  });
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
