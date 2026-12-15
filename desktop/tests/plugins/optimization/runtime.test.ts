/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/unbound-method -- 内存替身保留异步端口，断言读取的是 spy。 */
import { describe, expect, it, vi } from "vitest";
import type {
  OptimizationHost,
  OptimizationRole,
} from "../../../src/contracts/optimization/types.ts";
import type { AcpRuntimeService } from "../../../src/plugins/acpRuntime/service.ts";
import type { AcpSessionEvent } from "../../../src/plugins/acpRuntime/events.ts";
import type { AgentsService } from "../../../src/plugins/agents/service.ts";
import type { NativeSkill } from "../../../src/plugins/host/types.ts";
import type {
  OptimizationSettings,
  VerificationPlan,
} from "../../../src/plugins/optimization/types.ts";
import { OptimizationRuntime } from "../../../src/plugins/optimization/engine/runtime.ts";
import {
  canApply,
  passed,
  recommendedRound,
} from "../../../src/plugins/optimization/engine/results.ts";
import {
  jsonObject,
  parsePlan,
  parseVerdict,
} from "../../../src/plugins/optimization/engine/validation.ts";

const plan: VerificationPlan = {
  regression: "保留输出文件名",
  tasks: [
    {
      id: "train",
      title: "优化用例",
      group: "training",
      prompt: "TRAIN_INPUT",
      rubric: "内容正确",
      checks: [{ command: ["node", "-e", "assert(true)"], timeoutMs: 1000 }],
    },
    {
      id: "holdout",
      title: "独立验收",
      group: "acceptance",
      prompt: "PRIVATE_ACCEPTANCE_INPUT",
      rubric: "内容正确",
      checks: [],
    },
  ],
};
it("结构化结果允许普通前言和 JSON 围栏，拒绝混杂、截断与超量结果", () => {
  const value = {
    tasks: [
      {
        prompt: '包含 {括号} 和 "引号"',
        checks: [{ command: ["node", "-e", "{test}"] }],
      },
    ],
  };
  expect(
    jsonObject(
      `方案如下：\n\u0060\u0060\u0060json\n${JSON.stringify(value)}\n\u0060\u0060\u0060`,
    ),
  ).toEqual(value);
  expect(() => jsonObject('{"results":[{"passed":true,"score":100}')).toThrow(
    "混杂",
  );
  expect(() => jsonObject('{"passed":true')).toThrow("完整");
  expect(() => jsonObject(" ".repeat(1024 * 1024 + 1))).toThrow("1 MiB");
});
const skill = {
  name: "example",
  path: "source/example",
  source: "source",
  revision: "rev",
  kind: "directory",
  status: "正常",
  realPath: "source/example",
  isLink: false,
  description: "示例",
  preview: "",
} satisfies NativeSkill;
const query = { provider: "icode", profile: null, projects: [] };
function fixture(
  options: {
    repeats?: number;
    failChecks?: boolean;
    failAt?: number;
    blockAt?: number;
    failAcceptance?: boolean;
  } = {},
) {
  const persisted = new Map<string, unknown>();
  const versions = new Map<string, string>([
    ["baseline/example", "old"],
    ["material", "empty"],
  ]);
  let sequence = 0;
  let role: OptimizationRole = "executor";
  let candidatePath: string | null = null;
  let prompts = 0;
  let failure = options.failAt;
  let blocking = options.blockAt;
  let cancelPending: (() => void) | undefined;
  const cancel = vi.fn(() => cancelPending?.());
  const inputs: { role: OptimizationRole; text: string }[] = [];
  const verify = vi.fn(async () => {});
  const adapter = {
    id: "chrys",
    displayName: "iCode",
    buildLaunch: () => ({ command: ["icode", "acp"], cwd: null, extraEnv: {} }),
    skillIsolation: {
      provider: "icode",
      verify,
      launch: (base: object) => base,
    },
  };
  const host: OptimizationHost = {
    models: async () => [],
    create: async () => ({
      id: "job",
      name: "example",
      original: skill.path,
      baseline: { path: "baseline/example", digest: "old" },
      material: { path: "material", digest: "empty" },
    }),
    fork: async (_id, from, purpose) => {
      const path = `${purpose}/${++sequence}/example`;
      const digest = versions.get(from)!;
      versions.set(path, digest);
      return { path, digest };
    },
    inspect: async (_id, path) => ({ path, digest: versions.get(path)! }),
    artifacts: async () => [{ path: "output", text: "artifact" }],
    diff: async () => [],
    configure: async (input) => {
      role = input.role;
      candidatePath = input.skill;
      return { id: String(sequence), profile: "isolated", environment: {} };
    },
    release: vi.fn(async () => {}),
    apply: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    load: async () =>
      [...persisted.values()].map((value) => structuredClone(value)),
    save: async (id, value) => {
      persisted.set(id, structuredClone(value));
    },
  };
  const acp = {
    openIsolated: async () => {
      const currentRole = role;
      const currentPath = candidatePath;
      let listener: ((event: AcpSessionEvent) => void) | undefined;
      return {
        request: async () => ({}),
        dispose: vi.fn(async () => {}),
        session: {
          initialize: async () => ({
            agentInfo: { name: "iCode", version: "test-1" },
          }),
          newSession: async () => ({}),
          sessionId: "session",
          setModel: async () => {},
          cancel,
          onEvent: (receive: typeof listener) => {
            listener = receive;
            return () => {
              listener = undefined;
            };
          },
          prompt: async (text: string) => {
            inputs.push({ role: currentRole, text });
            prompts++;
            if (failure === prompts) {
              failure = undefined;
              throw new Error("connection lost");
            }
            if (blocking === prompts) {
              blocking = undefined;
              await new Promise<void>((resolve) => {
                cancelPending = resolve;
              });
              cancelPending = undefined;
            }
            let answer = "执行完成";
            if (currentRole === "optimizer") {
              if (text.includes("制定可执行")) answer = JSON.stringify(plan);
              else {
                versions.set(currentPath!, "new");
                answer = "改进说明";
              }
            }
            if (currentRole === "evaluator") {
              const isCandidate =
                versions.get(currentPath ?? "") === "new" ||
                inputs.some(
                  (input) =>
                    input.role === "optimizer" &&
                    !input.text.includes("制定可执行"),
                );
              const isPass =
                isCandidate &&
                !(
                  options.failAcceptance &&
                  text.includes("PRIVATE_ACCEPTANCE_INPUT")
                );
              answer = JSON.stringify({
                passed: isPass,
                regressionPassed: true,
                score: isCandidate ? 90 : 30,
                reason: "已核对实际产物",
              });
            }
            listener?.({
              type: "agent_message_chunk",
              sessionId: "session",
              text: answer,
            });
            return { stopReason: "end_turn" };
          },
        },
      };
    },
  } as unknown as AcpRuntimeService;
  const deps = {
    host,
    acp,
    agents: { resolve: () => adapter } as unknown as AgentsService,
    process: {
      exists: async () => true,
      run: vi.fn(async () => ({
        ok: !options.failChecks,
        code: options.failChecks ? 1 : 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
      })),
    },
    notify: vi.fn(),
  };
  const runtime = new OptimizationRuntime(deps);
  const setting = {
    agentId: "chrys",
    modelId: "model",
    launch: adapter.buildLaunch(),
  };
  const settings: OptimizationSettings = {
    goal: "改善输出",
    maxRounds: 3,
    repeats: options.repeats ?? 1,
    durationMinutes: null,
    roles: { optimizer: setting, executor: setting, evaluator: setting },
  };
  return {
    runtime,
    deps,
    host,
    settings,
    inputs,
    verify,
    versions,
    persisted,
    cancel,
  };
}
describe("能力优化闭环", () => {
  it("应用后记录写入失败保留真实应用状态，阻止重复应用并允许恢复", async () => {
    const f = fixture();
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    vi.spyOn(f.host, "save").mockRejectedValueOnce(new Error("disk full"));
    await expect(f.runtime.apply("job", 1)).rejects.toThrow("写入失败");
    expect(f.runtime.state.getState().jobs[0]?.isApplied).toBe(true);
    expect(f.runtime.state.getState().error).toContain("disk full");
    await expect(f.runtime.apply("job", 1)).rejects.toThrow("尚未可靠保存");
    expect(f.host.apply).toHaveBeenCalledOnce();
    await f.runtime.restore("job");
    expect(f.runtime.state.getState().jobs[0]?.isApplied).toBe(false);
    expect(f.runtime.state.getState().error).toBeNull();
  });
  it("退出等待正在进行的应用和记录写入结束", async () => {
    const f = fixture();
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    let finish: (() => void) | undefined;
    vi.mocked(f.host.apply).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const applying = f.runtime.apply("job", 1);
    let isClosed = false;
    const closing = f.runtime.shutdown().then(() => {
      isClosed = true;
    });
    await Promise.resolve();
    expect(isClosed).toBe(false);
    finish!();
    await Promise.all([applying, closing]);
    expect(isClosed).toBe(true);
    expect((f.persisted.get("job") as { isApplied: boolean }).isApplied).toBe(
      true,
    );
  });
  it("同等条件验证基线和候选，提前达标停止，只有人工操作才应用", async () => {
    const f = fixture();
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    const job = f.runtime.state.getState().jobs[0]!;
    expect(job.status).toBe("completed");
    expect(job.rounds).toHaveLength(1);
    expect(job.results).toHaveLength(4);
    expect(passed(job, 1)).toBe(true);
    expect(canApply(job, 1)).toBe(true);
    expect(recommendedRound(job)).toBe(1);
    expect(f.host.apply).not.toHaveBeenCalled();
    expect(
      f.inputs
        .filter((input) => input.role === "optimizer")
        .every((input) => !input.text.includes("PRIVATE_ACCEPTANCE_INPUT")),
    ).toBe(true);
    await f.runtime.apply("job", 1);
    expect(f.host.apply).toHaveBeenCalledOnce();
    await f.runtime.restore("job");
    expect(f.host.restore).toHaveBeenCalledOnce();
  });
  it("重复次数一致，所有角色前后都检查来源", async () => {
    const f = fixture({ repeats: 2 });
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    const job = f.runtime.state.getState().jobs[0]!;
    expect(job.results).toHaveLength(8);
    expect(f.verify).toHaveBeenCalledTimes(34);
    const paths = job.results.map((result) => result.workspace.path);
    expect(new Set(paths).size).toBe(paths.length);
  });
  it("脚本失败不能由评估模型改判为通过", async () => {
    const f = fixture({ failChecks: true });
    await f.runtime.create(skill, query, null, { ...f.settings, maxRounds: 1 });
    await f.runtime.start("job", JSON.stringify(plan));
    const job = f.runtime.state.getState().jobs[0]!;
    expect(job.status).toBe("completed");
    expect(
      job.results.find(
        (result) => result.round === 1 && result.taskId === "train",
      )?.regressionPassed,
    ).toBe(false);
    expect(canApply(job, 1)).toBe(false);
  });
  it("验收失败继续后续轮次，不向优化角色暴露输入", async () => {
    const f = fixture({ failAcceptance: true });
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    const job = f.runtime.state.getState().jobs[0]!;
    expect(job.rounds).toHaveLength(3);
    expect(passed(job, 3)).toBe(false);
    expect(canApply(job, 3)).toBe(true);
    expect(
      f.inputs
        .filter((input) => input.role === "optimizer")
        .some((input) => input.text.includes("PRIVATE_ACCEPTANCE_INPUT")),
    ).toBe(false);
  });
  it("断联保留完整用例，重启不自动执行，手动继续只补未完成部分", async () => {
    const f = fixture({ failAt: 3 });
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    expect(f.runtime.state.getState().jobs[0]?.status).toBe("interrupted");
    expect(f.runtime.state.getState().jobs[0]?.results).toHaveLength(1);
    const inputs = f.inputs.length;
    const resumed = new OptimizationRuntime(f.deps);
    await resumed.ready;
    expect(f.inputs).toHaveLength(inputs);
    await resumed.start("job");
    expect(resumed.state.getState().jobs[0]?.status).toBe("completed");
    expect(
      f.inputs.filter(
        (input) =>
          input.role === "executor" && input.text.includes("TRAIN_INPUT"),
      ),
    ).toHaveLength(2);
  });
  it("技能快照改变后拒绝复用验证", async () => {
    const f = fixture();
    await f.runtime.create(skill, query, null, f.settings);
    f.versions.set("baseline/example", "outside");
    await f.runtime.start("job", JSON.stringify(plan));
    expect(f.inputs).toHaveLength(0);
    expect(f.runtime.state.getState().jobs[0]?.error).toContain("快照已变化");
  });
  it("先占唯一运行位，拒绝并发任务", async () => {
    const f = fixture();
    await f.runtime.create(skill, query, null, f.settings);
    const run = f.runtime.start("job", JSON.stringify(plan));
    await expect(f.runtime.start("job", JSON.stringify(plan))).rejects.toThrow(
      "已有一个",
    );
    await run;
  });
  it("人工停止取消当前会话，未完成用例不记为验证结果", async () => {
    const f = fixture({ blockAt: 1 });
    await f.runtime.create(skill, query, null, f.settings);
    const running = f.runtime.start("job", JSON.stringify(plan));
    await vi.waitFor(() => expect(f.inputs).toHaveLength(1));
    await f.runtime.stop();
    await running;
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(f.runtime.state.getState().jobs[0]?.status).toBe("interrupted");
    expect(f.runtime.state.getState().jobs[0]?.results).toHaveLength(0);
    await f.runtime.start("job");
    expect(f.runtime.state.getState().jobs[0]?.status).toBe("completed");
  });
  it("可选时长达到上限会取消，默认配置不设置上限", async () => {
    const f = fixture({ blockAt: 1 });
    expect(f.settings.durationMinutes).toBeNull();
    await f.runtime.create(skill, query, null, {
      ...f.settings,
      durationMinutes: 1,
    });
    vi.useFakeTimers();
    try {
      const running = f.runtime.start("job", JSON.stringify(plan));
      await vi.advanceTimersByTimeAsync(1);
      expect(f.inputs).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(60000);
      await running;
      expect(f.runtime.state.getState().jobs[0]?.error).toContain("时长上限");
    } finally {
      vi.useRealTimers();
    }
  });
  it("即使第一次执行就中断，也不能重写已确认的验证方案", async () => {
    const f = fixture({ failAt: 1 });
    await f.runtime.create(skill, query, null, f.settings);
    await f.runtime.start("job", JSON.stringify(plan));
    await expect(
      f.runtime.savePlan("job", { ...plan, regression: "替换标准" }),
    ).rejects.toThrow("固定");
    await f.runtime.start(
      "job",
      JSON.stringify({ ...plan, regression: "替换标准" }),
    );
    expect(f.inputs).toHaveLength(1);
    expect(f.runtime.state.getState().jobs[0]?.plan).toEqual(plan);
  });
});
it("方案与评估结果校验拒绝缺少验收、重复ID、失控脚本和伪成功", () => {
  expect(() =>
    parsePlan({
      ...plan,
      tasks: [
        {
          ...plan.tasks[0],
          checks: [{ command: ["npm", "test"], timeoutMs: 1000 }],
        },
        plan.tasks[1],
      ],
    }),
  ).toThrow("内联");
  expect(() => parsePlan({ ...plan, tasks: [plan.tasks[0]] })).toThrow(
    "独立验收",
  );
  expect(() =>
    parsePlan({
      ...plan,
      tasks: [plan.tasks[0], plan.tasks[0], plan.tasks[1]],
    }),
  ).toThrow("重复");
  expect(() =>
    parsePlan({
      ...plan,
      tasks: [
        { ...plan.tasks[0], checks: [{ command: [], timeoutMs: 0 }] },
        plan.tasks[1],
      ],
    }),
  ).toThrow("argv");
  expect(() => parseVerdict({ passed: "true", score: 100 })).toThrow("无效");
});
