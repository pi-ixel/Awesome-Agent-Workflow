import { describe, expect, it, vi } from "vitest";
import { createSessionStore } from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { configThoughtLevel } from "../../../../src/plugins/agentRuntime/service.ts";
import type { SessionConfigOption } from "../../../../src/plugins/agentRuntime/types.ts";

const levels = (current: string): SessionConfigOption[] => [
  {
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "m1",
    options: [{ value: "m1", name: "M1" }],
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    currentValue: current,
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  },
];

describe("推理强度", () => {
  it("从 Agent 的配置项里认出推理强度；Codex 旧写法 reasoning_effort 也认；只有一档不算", () => {
    expect(configThoughtLevel(levels("high"))).toEqual({
      configId: "thought_level",
      current: "high",
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    });
    expect(
      configThoughtLevel([
        {
          id: "reasoning_effort",
          name: "思考强度",
          category: null,
          currentValue: "medium",
          options: [
            { value: "low", name: "低" },
            { value: "medium", name: "中" },
          ],
        },
      ])?.configId,
    ).toBe("reasoning_effort");
    expect(
      configThoughtLevel([
        { ...levels("high")[1]!, options: [{ value: "high", name: "High" }] },
      ]),
    ).toBeNull();
    expect(configThoughtLevel(levels("high").slice(0, 1))).toBeNull();
  });

  it("选了立即发给 Agent；Agent 回了新配置就以它为准", () => {
    const session = createSessionStore();
    const setOption = vi.fn(() => Promise.resolve());
    session.getState().bindSession({
      prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
      cancel: () => {},
      setOption,
    });
    session.getState().setSessionConfig(levels("high"));
    session.getState().switchThoughtLevel("low");
    expect(setOption).toHaveBeenCalledWith("thought_level", "low");
    expect(session.getState().thoughtLevel?.current).toBe("low");
    session.getState().handleEvent({
      type: "config_options",
      sessionId: "s",
      configOptions: levels("medium"),
    } as never);
    expect(session.getState().thoughtLevel?.current).toBe("medium");
    session.getState().clear();
  });

  it("切换失败退回原档位，并在会话里说明", async () => {
    const session = createSessionStore();
    session.getState().bindSession({
      prompt: () => Promise.resolve({ stopReason: "end_turn" as const }),
      cancel: () => {},
      setOption: () => Promise.reject(new Error("不支持")),
    });
    session.getState().setSessionConfig(levels("high"));
    session.getState().switchThoughtLevel("low");
    await vi.waitFor(() =>
      expect(session.getState().thoughtLevel?.current).toBe("high"),
    );
    expect(
      session
        .getState()
        .items.some(
          (item) =>
            item.kind === "system" && item.text.includes("推理强度切换失败"),
        ),
    ).toBe(true);
    session.getState().clear();
  });
});
