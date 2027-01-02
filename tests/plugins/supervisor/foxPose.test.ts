import { describe, expect, it } from "vitest";
import type {
  Matter,
  Work,
} from "../../../src/plugins/supervisor/matters/model.ts";
import { resolveMatterDockPose } from "../../../src/plugins/supervisor/ui/fox/pose.ts";

function sampleWork(extra: Partial<Work> = {}): Work {
  return {
    id: "w1",
    title: "实现改动",
    task: "实现改动",
    project: "D:/work/web",
    how: "new",
    reason: "",
    after: [],
    references: [],
    status: "planned",
    note: "",
    reply: "",
    seenAt: 0,
    pushes: 0,
    ...extra,
  };
}

function sampleMatter(extra: Partial<Matter> = {}): Matter {
  return {
    id: "m1",
    title: "大促满减",
    goal: "满 300 减 50",
    criteria: [],
    decisions: [],
    sources: [],
    unsure: [],
    works: [],
    origin: { kind: "user", text: "做满减" },
    taskId: null,
    result: "",
    changes: [],
    trace: [],
    next: 2,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

describe("resolveMatterDockPose", () => {
  it("已结束显示笃定收尾态", () => {
    const ended = sampleMatter({ outcome: "completed" });
    expect(resolveMatterDockPose(ended, ["m1"], true, true)).toBe("settled");
  });

  it("待用户确认、回答或账本待授权时显示汇报等待态", () => {
    const waiting = sampleMatter({
      approved: { at: 1, basis: "开始" },
      waiting: { kind: "question", text: "按 85 折做行吗？", at: 2 },
    });
    expect(resolveMatterDockPose(waiting, [], false)).toBe("waiting");

    const asking = sampleMatter({ approved: { at: 1, basis: "开始" } });
    expect(resolveMatterDockPose(asking, ["m1"], false)).toBe("waiting");

    const pendingPermission = sampleMatter({
      approved: { at: 1, basis: "开始" },
      works: [sampleWork({ status: "running" })],
    });
    expect(resolveMatterDockPose(pendingPermission, [], true, true)).toBe(
      "waiting",
    );
  });

  it("Supervisor 正在核对思考时优先显示审阅态，否则有执行会话推进中时显示工作敲键盘态", () => {
    const running = sampleMatter({
      approved: { at: 1, basis: "开始" },
      works: [sampleWork({ status: "running" })],
    });
    expect(resolveMatterDockPose(running, [], true)).toBe("reviewing");
    expect(resolveMatterDockPose(running, [], false)).toBe("working");
  });

  it("商量中或暂无活动会话时显示审阅态", () => {
    const discussing = sampleMatter();
    expect(resolveMatterDockPose(discussing, [], false)).toBe("reviewing");
  });
});
