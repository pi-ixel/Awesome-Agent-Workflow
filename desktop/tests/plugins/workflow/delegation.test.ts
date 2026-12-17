/** 把一件事交给工作流做：可选的起点、启动、运行的情况和最后的结果。 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkflowDelegation, delegatedRunOf, delegationOptions } from "../../../src/plugins/workflow/ui/delegation.ts";
import type { RunSessionLink, RunSessionLinks, WorkflowEntryInput, WorkflowPreflightItem, WorkflowService, WorkflowStartRequest, WorkflowSummary } from "../../../src/plugins/workflow/types.ts";
import type { WorkflowEvent } from "../../../src/plugins/workflow/engine/protocol.ts";
import { deriveCanvasSnapshot } from "../../../src/plugins/workflow/status/snapshot.ts";
import { stubWorkflowService } from "../../helpers/workflowWorkbench.ts";
import { workflowSummary } from "./helpers.ts";

const link = (label: string, node: Partial<RunSessionLink["nodes"][number]> = {}, sessionId = "s1"): RunSessionLink => ({
  sessionId, actorName: "角色", nodes: [{ siteId: label, ordinal: 1, status: "running", label, turn: "working", ...node }],
});
const run = (overrides: Partial<RunSessionLinks>): RunSessionLinks => ({
  runId: "r1", workflowName: "AAW dev", title: "登录页", status: "running", active: true, links: [], ...overrides,
});
const input = (name: string, kind: "text" | "files", required: boolean): WorkflowEntryInput => ({ name, kind, required, label: name, placeholder: "" });

function delegationWith(service: Partial<WorkflowService>) {
  const listeners = new Set<(event: WorkflowEvent) => void>();
  const opened: string[] = [];
  const created = createWorkflowDelegation({
    workflow: {
      ...stubWorkflowService(),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ...service,
    },
    sessionLookup: () => undefined,
    openRun: (project, runId) => opened.push(`run ${project} ${runId}`),
    openSession: (project, sessionId) => opened.push(`session ${project} ${sessionId}`),
  });
  return { ...created, opened, emit: (event: WorkflowEvent) => listeners.forEach((listener) => listener(event)) };
}

afterEach(() => void vi.useRealTimers());

it("只列写一段需求就能启动的起点，多个起点时带上起点名", () => {
  const base = workflowSummary();
  const entry = base.meta!.entries[0]!;
  const withEntries = (id: string, ...entries: (typeof entry)[]): WorkflowSummary => ({ ...base, id, meta: { ...base.meta!, entries } });
  expect(delegationOptions([
    base,
    withEntries("two", entry, { ...entry, id: "review", label: "只做评审", description: "" }),
    withEntries("files", { ...entry, inputs: [input("requirement", "text", true), input("design", "files", true)] }),
    withEntries("none", { ...entry, inputs: [] }),
    { ...base, id: "broken", meta: null },
  ])).toEqual([
    { workflowId: "aaw-dev", entry: "dev", name: "AAW 轻量开发", description: "输入需求" },
    { workflowId: "two", entry: "dev", name: "AAW 轻量开发：从需求开始", description: "输入需求" },
    { workflowId: "two", entry: "review", name: "AAW 轻量开发：只做评审", description: "测试用工作流" },
  ]);
});

it("运行的情况和侧栏说法一致", () => {
  expect(delegatedRunOf(run({ links: [link("设计"), link("开发", {}, "s2")] }))).toMatchObject({ kind: "running", step: "设计、开发", sessionIds: ["s1", "s2"] });
  expect(delegatedRunOf(run({ links: [link("设计"), link("开发", { turn: "completed" }, "s2")] }))).toMatchObject({ kind: "waiting", step: "开发", label: "等你回复", sessionId: "s2" });
  expect(delegatedRunOf(run({ stopping: true, links: [link("设计")] })).kind).toBe("stopping");
  const stopped = (status: string, failed = false) => delegatedRunOf(run({ active: false, status, failed, links: [link("设计", { status: "completed" })] }));
  expect(stopped("waiting")).toMatchObject({ kind: "waiting", step: "设计", label: "等你确认" });
  expect(stopped("blocked")).toMatchObject({ kind: "waiting", label: "已阻塞" });
  expect(stopped("completed").kind).toBe("completed");
  expect(stopped("stopped", true).kind).toBe("failed");
  // 停在没做完的一步：要先处理；后来重做成功的不算。
  expect(stopped("stopped", true).isStuck).toBeUndefined();
  const failed = (...nodes: RunSessionLink["nodes"][number][]) =>
    delegatedRunOf(run({ active: false, status: "stopped", failed: true, links: [{ sessionId: "s1", actorName: "角色", nodes }] })).isStuck;
  const step = (ordinal: number, status: string) => ({ siteId: "dev", ordinal, status, label: "开发" });
  expect(failed(step(1, "running"))).toBe(true);
  expect(failed(step(1, "failed"), step(2, "completed"))).toBeUndefined();
  expect(stopped("stopped")).toMatchObject({ kind: "stopped", label: "停止" });
  expect(stopped("running")).toMatchObject({ kind: "stopped", label: "中断" });
});

describe("启动", () => {
  const start = vi.fn((request: WorkflowStartRequest) => Promise.resolve({ runId: `run:${request.workflowId}` }));
  const withItems = (items: readonly WorkflowPreflightItem[]) => {
    start.mockClear();
    const made = delegationWith({ preflight: () => Promise.resolve({ revision: "rev", items }), start });
    made.setLibrary([workflowSummary()]);
    return made.delegate.start({ project: "D:/other", workflowId: "aaw-dev", entry: "dev", text: "做导出", title: "导出" });
  };
  it("在指定项目里启动，提醒都接受并交还给调用方", async () => {
    expect(await withItems([{ id: "git", label: "Git", status: "warn", message: "有未提交的改动", hint: "" }])).toEqual({ runId: "run:aaw-dev", warnings: ["Git：有未提交的改动"] });
    expect(start).toHaveBeenCalledWith(
      { workflowId: "aaw-dev", entry: "dev", inputs: { requirement: "做导出" }, title: "导出", workspacePath: "D:/other" },
      { revision: "rev", acceptedWarnings: ["git"] },
    );
  });
  it("检查不通过时不启动，说明原因", async () => {
    await expect(withItems([{ id: "agent", label: "Agent", status: "fail", message: "没有配置", hint: "去设置里选一个" }])).rejects.toThrow("Agent，没有配置。去设置里选一个");
    expect(start).not.toHaveBeenCalled();
  });
});

it("继续别的项目里的运行；记录删掉后说明原因", async () => {
  const resume = vi.fn(() => Promise.resolve());
  let runs = [{ runId: "r1", project: "D:/other" }];
  const made = delegationWith({ resume, runsAcrossProjects: () => Promise.resolve(runs as never) });
  await made.delegate.resume("D:/other", "r1");
  expect(resume).toHaveBeenCalledWith("r1", { project: "D:/other" });
  runs = [];
  await expect(made.delegate.resume("D:/other", "r1")).rejects.toThrow("已经删除");
  expect(made.delegate.statusOf("r1")?.kind).toBe("gone");
});

it("有会话在等人时直接打开它，否则打开运行", () => {
  const runs = [run({ links: [link("开发", { turn: "completed" })] }), run({ runId: "r2", links: [link("设计")] })];
  const made = delegationWith({ otherSessionLinks: () => [{ project: "D:/other", runs }] });
  made.delegate.open("D:/other", "r1");
  made.delegate.open("D:/other", "r2");
  expect(made.opened).toEqual(["session D:/other s1", "run D:/other r2"]);
});

it("运行停下后给出结果、各步骤最后一轮的结论和失败原因", async () => {
  vi.useFakeTimers();
  const node = (siteId: string, ordinal: number, result: unknown) => ({ siteId, ordinal, kind: "agent", status: "completed", result, callPath: [] });
  const outcomeOf = async (run: object, nodes: readonly object[]) => {
    const snapshot = deriveCanvasSnapshot({ version: 1, active: false, run: { runId: "r1", name: "AAW dev", ...run }, nodes, actors: [], retries: [] });
    const made = delegationWith({ snapshot: () => ({ getState: () => snapshot, getInitialState: () => snapshot, subscribe: () => () => {} }) });
    const outcome = made.delegate.outcome("r1");
    await vi.advanceTimersByTimeAsync(600);
    return outcome;
  };
  const reviews = [node("评审", 1, { decision: "要返工" }), node("评审", 2, { decision: "没有问题" })];
  expect(await outcomeOf({ status: "completed" }, [...reviews, node("交付", 1, "导出做好了，测试全部通过")])).toEqual({
    text: "导出做好了，测试全部通过", evidence: "评审：没有问题", reason: "",
  });
  expect(await outcomeOf({ status: "failed", failure: { code: "WORKFLOW_X", detail: "ACP agent 对 session/prompt 返回错误 -32603: Internal error: 额度用完了" } }, reviews)).toEqual({
    text: "没有问题", evidence: "评审：没有问题", reason: "额度用完了",
  });
});
