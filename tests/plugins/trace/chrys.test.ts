import { describe, it, expect } from "vitest";
import { parseChrysTrace } from "../../../src/plugins/trace/chrys/model.ts";
import { openChrysTrace } from "../../../src/plugins/trace/chrys/reader.ts";
import { toolStatus } from "../../../src/plugins/trace/model/index.ts";
import { chrysFixture } from "./chrysFixture.ts";

describe("Chrys 轨迹", () => {
  it("两轮复用短调用 ID 时，取消和失败只归属各自的轮次", () => {
    const messages = [1, 2].flatMap((n) => [
      {
        role: "assistant",
        additional_properties: { _turn: n },
        contents: [
          {
            type: "function_call",
            name: "write_file",
            call_id: "shared",
            arguments: { path: "f" + n },
          },
        ],
      },
      {
        role: "tool",
        additional_properties: { _turn: n },
        contents: [
          {
            type: "function_result",
            call_id: "shared",
            result: "工具返回",
            additional_properties: {
              _exec_stamp: { outcome: n === 1 ? "interrupted" : "failed" },
            },
          },
        ],
      },
    ]);
    const { model } = parseChrysTrace(
      {
        snapshot: { state: { messages } },
        children: [],
        events: [],
        partial: false,
      },
      "1",
    );
    expect(
      model.files.map((f) => [f.path, f.tool.status, f.confirmedChange]),
    ).toEqual([
      ["f1", "cancelled", false],
      ["f2", "failed", false],
    ]);
  });
  it("事件与快照按调用合并，原始轮号正序，失败写入不算变更", () => {
    const { model } = parseChrysTrace(chrysFixture(), "1");
    expect(model.rounds.map((r) => r.number)).toEqual([2, 5]);
    expect(model.rounds[0]?.steps).toHaveLength(0);
    expect(model.rounds[0]?.replies).toHaveLength(1);
    expect(model.steps).toHaveLength(1);
    expect(model.steps[0]?.tools.map((t) => t.status)).toEqual([
      "success",
      "failed",
      "success",
    ]);
    expect(model.rounds[1]?.totals).toEqual({
      input: 20,
      output: 7,
      total: 27,
    });
    expect(
      model.files.filter((f) => f.confirmedChange).map((f) => f.path),
    ).toEqual(["index.ts"]);
    expect(model.agents[0]).toMatchObject({
      id: "child",
      round: "round5",
      steps: [],
    });
  });
  it("历史快照只认轮次标记，未确认调用保留，运行状态要求同一调用", () => {
    const message = {
      role: "assistant",
      contents: [
        {
          type: "function_call",
          name: "read_file",
          call_id: "pending",
          arguments: { path: "a" },
        },
      ],
      additional_properties: {
        _turn: 8,
        _turn_id: "r",
        _chrys_analytics_item_id: "item",
      },
    };
    const archive = {
      snapshot: {
        state: {
          messages: [message, { role: "assistant", contents: ["没有归属"] }],
          compressed_msgs: [{ messages: [message] }],
        },
      },
      events: [],
      children: [],
      partial: false,
    };
    const { model } = parseChrysTrace(archive, "1");
    expect(model.rounds.map((r) => r.number)).toEqual([8]);
    expect(model.orphan.steps).toHaveLength(1);
    const tools = model.rounds[0]!.steps.flatMap((s) => s.tools);
    expect(tools).toHaveLength(1);
    expect(toolStatus(tools[0]!, new Set(["other"]))).toBe("unknown");
    expect(toolStatus(tools[0]!, new Set(["pending"]))).toBe("running");
    expect(model.rounds[0]?.totals).toBeUndefined();
  });
  it("子代理明细只匹配所属实例，孤立子代理不借用父会话的轮次", () => {
    const archive = chrysFixture();
    const child = (id: string) => ({
      meta: { invocation_id: id },
      state: {
        messages: [
          {
            role: "assistant",
            contents: ["独立记录"],
            additional_properties: { _turn: 1 },
          },
        ],
      },
    });
    archive.children = [child("child"), child("other")];
    const { model } = parseChrysTrace(archive, "1");
    expect(model.agents.map((a) => a.round)).toEqual(["round5", undefined]);
    expect(model.agents[0]?.steps[0]?.round).toBe("round5");
    expect(model.orphan.steps).toEqual(model.agents[1]?.steps);
  });
  it("刷新不会把旧详情的位置解释成新记录，取消的读取不会覆盖当前结果", async () => {
    const reader = openChrysTrace(() => Promise.resolve(chrysFixture()), {
      cwd: "test",
      sessionId: "session",
    });
    const view = await reader.refresh();
    const { ref } = view!.model.steps[0]!.tools[0]!;
    const detail = () =>
      reader.detail(ref.source, ref.row.at, ref.row.fingerprint);
    expect((await detail()).text).toContain("README.md");
    await reader.refresh(() => false);
    await expect(detail()).resolves.toBeDefined();
    await reader.refresh();
    await expect(detail()).rejects.toThrow("刷新");
  });
});
