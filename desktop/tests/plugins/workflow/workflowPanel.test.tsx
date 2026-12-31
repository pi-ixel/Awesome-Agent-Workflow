import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { panelSession } from "../../helpers/panelLocation.tsx";
import { WorkflowPanel } from "../../../src/plugins/workflow/ui/WorkflowPanel.tsx";
import type { CanvasSnapshot, RunSummary, WorkflowCatalog } from "../../../src/plugins/workflow/types.ts";
import { fakeWorkflowService, runSummary, findStep } from "./helpers.ts";

/**
 * 移植自 commit 24877d9 的 tests/ui/workflowPanel.test.tsx：以可编程的
 * WorkflowService 测试替身驱动（原用例 spy core/workflowService.request）。
 * 「需要回答」用例未移植：权限/问答直答卡本期不挂（面板内只读会话流，
 * ADR 024 §9 开放问题 1）。
 */
const flow: WorkflowCatalog = {
  id: "aaw-dev", name: "AAW dev", revision: "r1",
  nodes: [
    { id: "ask#1", label: "需求确认", kind: "agent", steps: ["确认需求"] },
    { id: "world-read#1", label: "CodeCheck", kind: "python", steps: ["调用检查器"] },
  ],
  entry: "first",
  structure: { rootFlow: "main", flows: { main: { id: "main", label: "AAW dev", entry: "first", phases: [
    { id: "first", run: ["ask#1"], routes: [{ next: "second", conditional: false }] },
    { id: "second", run: ["world-read#1"], routes: [{ next: "$complete", conditional: false }] },
  ] } } },
};
const run: RunSummary = runSummary({ runId: "run-1", name: "AAW dev", status: "running", args: { workflowId: "aaw-dev", workflowRevision: "r1" } });
const linkedSnapshot = (nodes: unknown[], actors: unknown[] = []): CanvasSnapshot =>
  ({ runId: "run-1", run, catalog: flow, execution: null, active: true, hasLease: true, retries: [], nodes, actors } as unknown as CanvasSnapshot);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("已结束的运行仍回到原详情，不触发再次运行", async () => {
  const fake = fakeWorkflowService();
  fake.setRuns([run]);
  fake.setSnapshot("run-1", linkedSnapshot([]));
  const wrapper = panelSession();
  const again = vi.fn();
  const open = () =>
    render(<WorkflowPanel service={fake.service} onRunAgain={again} />, {
      wrapper,
    });
  const view = open();
  await findStep("CodeCheck，未触发");
  view.unmount();
  fake.setRuns([{ ...run, status: "completed" }]);
  open();
  await findStep("CodeCheck，未触发");
  expect(again).not.toHaveBeenCalled();
});

it("renders persisted node state and opens the node's adopted session in the central SessionView", async () => {
  const fake = fakeWorkflowService();
  fake.setRuns([run]);
  fake.setSnapshot("run-1", linkedSnapshot(
    [{ siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "running", actorSiteId: "ask#1", actorOrdinal: 1, callPath: [], scope: {}, result: null, candidates: [] }],
    [{ siteId: "ask#1", ordinal: 1, name: "设计", sessionId: "wf-session-1" }],
  ));
  const opened: string[] = [];
  render(<WorkflowPanel service={fake.service} onOpenSession={(sessionId) => opened.push(sessionId)} />);
  expect(await findStep("需求确认，运行中")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "CodeCheck，未触发" })).toBeInTheDocument();
  // 节点详情：头部「打开会话」直达本轮会话（走中央 SessionView；节点会话
  // 已收养进标准会话体系，面板内不再有只读会话流）。
  fireEvent.click(screen.getByRole("button", { name: "需求确认，运行中" }));
  expect(await screen.findByText("第 1 轮")).toBeInTheDocument();
  expect(screen.queryByLabelText("会话流")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开本轮会话" }));
  await vi.waitFor(() => {
    expect(opened).toEqual(["wf-session-1"]);
  });
  // 本期无直答交互：核验/问答动作没有被面板越权发起
  expect(fake.calls.filter((call) => call.method === "authorizeRetry" || call.method === "reconcile")).toEqual([]);
});

it("says so when an executed Agent round has no linked session, and never for Python nodes", async () => {
  const fake = fakeWorkflowService();
  fake.setRuns([run]);
  fake.setSnapshot("run-1", linkedSnapshot([
    { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "running", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [] },
  ]));
  render(<WorkflowPanel service={fake.service} />);
  fireEvent.click(await findStep("需求确认，运行中"));
  expect(await screen.findByText("这一轮没有关联会话。")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "打开本轮会话" })).not.toBeInTheDocument();
  // Python 节点不谈会话，不假装有 Agent 会话
  fireEvent.click(screen.getByRole("button", { name: "CodeCheck，未触发" }));
  expect(screen.queryByText("这一轮没有关联会话。")).not.toBeInTheDocument();
});

it("does not show an abandoned running action as active", async () => {
  const fake = fakeWorkflowService();
  fake.setRuns([run]);
  fake.setSnapshot("run-1", { ...linkedSnapshot([]), active: false, hasLease: true, nodes: [
    { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "running", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [] },
  ] as CanvasSnapshot["nodes"] });
  render(<WorkflowPanel service={fake.service} />);
  expect(await findStep("需求确认，已中断")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "检查并解除占用" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "停止" })).not.toBeInTheDocument();
});

it("lets the user look at a submitted result and adopt it from 处置", async () => {
  const candidate = { status: "ready", reference: "需求引用", evidence: "原始证据" };
  const fake = fakeWorkflowService();
  fake.setRuns([{ ...run, status: "stopped" }]);
  fake.setSnapshot("run-1", { ...linkedSnapshot([]), run: { ...run, status: "stopped" }, active: false, hasLease: false, nodes: [
    { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "running", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [{ id: "c1", state: "submitted", result: candidate, createdAt: 1 }] },
  ] as CanvasSnapshot["nodes"] });
  render(<WorkflowPanel service={fake.service} />);
  fireEvent.click(await findStep("需求确认，已中断"));
  expect(screen.getByText(/Agent 已提交的结果 1 · 流程尚未接受/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "处置…" }));
  expect(screen.getByRole("button", { name: "采用已提交的结果" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "执行并继续运行" }));
  await vi.waitFor(() => {
    const call = fake.calls.find((item) => item.method === "reconcile");
    expect(call?.args).toMatchObject({ runId: "run-1", site: "ask#1#1", resolution: { executed: true, result: candidate } });
    expect(fake.calls.some((item) => item.method === "resume")).toBe(true);
  });
});

it("offers 处置 on a failed script instead of marking it complete", async () => {
  const fake = fakeWorkflowService();
  const stopped: RunSummary = { ...run, status: "stopped" };
  fake.setRuns([stopped]);
  fake.setSnapshot("run-1", { runId: "run-1", run: stopped, catalog: flow, execution: null, active: false, hasLease: false, retries: [], actors: [], checkpoints: [{ seq: 1, prefix: [], callPath: [], phase: "second", createdAt: 1, available: true, current: true }], nodes: [
    { siteId: "world-read#1", phaseId: "second", kind: "world-run", ordinal: 1, status: "failed", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: { exitCode: 1, stdout: "", stderr: "failed" }, candidates: [], checkpoint: 1 },
  ] });
  render(<WorkflowPanel service={fake.service} />);
  fireEvent.click(await findStep("CodeCheck，失败"));
  expect(screen.getByRole("button", { name: "处置…" })).toBeEnabled();
  // 结果待处置时不给「继续运行」：要先处置。
  expect(screen.queryByRole("button", { name: "继续运行" })).toBeNull();
});

it("a blocked run says where and why it stopped; the step keeps its own status", async () => {
  const blocked: RunSummary = { ...run, status: "blocked", result: { status: "blocked", stage: "first", reason: "补齐信息后从这一步重跑", stop: { phase: "first", callPath: [], route: 1, explain: "信息不全" } } };
  const fake = fakeWorkflowService();
  fake.setRuns([blocked]);
  fake.setSnapshot("run-1", { runId: "run-1", run: blocked, catalog: flow, execution: null, active: false, hasLease: false, retries: [], actors: [], nodes: [
    { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "completed", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: { status: "ready", evidence: "missing information" }, candidates: [] },
  ] });
  render(<WorkflowPanel service={fake.service} />);
  // 步骤做完了就是已完成；流程停下画在它之后的去向上，横幅写原因与处理办法。
  expect(await findStep("需求确认，已完成")).toBeInTheDocument();
  expect(screen.getByText("之后停下：信息不全")).toBeInTheDocument();
  expect(screen.getByText("在「需求确认」之后停下：信息不全")).toBeInTheDocument();
  expect(screen.getByText("补齐信息后从这一步重跑")).toBeInTheDocument();
  expect(screen.getByText("已阻塞 · 需求确认")).toBeInTheDocument();
});

it("shows a persisted runtime failure after the page reloads", async () => {
  const stopped: RunSummary = { ...run, status: "stopped", failure: { code: "CONDITION_NOT_BOOLEAN", detail: null } };
  const fake = fakeWorkflowService();
  fake.setRuns([stopped]);
  fake.setSnapshot("run-1", { runId: "run-1", run: stopped, catalog: flow, execution: null, active: false, hasLease: false, retries: [], nodes: [], actors: [] });
  render(<WorkflowPanel service={fake.service} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("连线条件未返回布尔值");
});

it("shows the failure detail and jumps straight to 处置 from the banner", async () => {
  // D1/D5 回归：停摆横幅必须带出引擎记录的具体错误与动作标识，
  // 并提供直达处置的入口，而不是让用户在画布上猜哪个节点卡了。
  const stopped: RunSummary = { ...run, status: "stopped", failure: { code: "ACTION_OUTCOME_REQUIRES_RECONCILIATION", detail: "world-read#1#2: PYTHON_OUTCOME_UNKNOWN" } };
  const fake = fakeWorkflowService();
  fake.setRuns([stopped]);
  fake.setSnapshot("run-1", { runId: "run-1", run: stopped, catalog: flow, execution: null, active: false, hasLease: false, retries: [], actors: [], checkpoints: [{ seq: 1, prefix: [], callPath: [], phase: "second", createdAt: 1, available: true, current: true }], nodes: [
    { siteId: "world-read#1", phaseId: "second", kind: "world-run", ordinal: 2, status: "running", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [], checkpoint: 1 },
  ] });
  render(<WorkflowPanel service={fake.service} />);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("脚本执行中断，不确定有没有执行完。");
  expect(alert).toHaveTextContent("world-read#1#2: PYTHON_OUTCOME_UNKNOWN");
  fireEvent.click(screen.getByRole("button", { name: "去处理" }));
  expect(await screen.findByRole("button", { name: "重跑这一步" })).toHaveAttribute("aria-pressed", "true");
  // 「去处理」已选中卡住的节点：画布节点与详情标题都在展示 CodeCheck
  expect(screen.getAllByText("CodeCheck").length).toBeGreaterThanOrEqual(2);
});

it("marks findings as handled once the run has settled, and pending while active", async () => {
  // D8 回归：终态画布上「有发现」的已完成节点不得再标「需处理」——运行落定
  // 后不会再有人处置它；进行中才它是待办。
  const findings = { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "completed", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: { decision: "findings", report: "# 独立评审报告" }, candidates: [] };
  const renderWith = async (active: boolean, theRun: RunSummary, expected: string) => {
    const fake = fakeWorkflowService();
    fake.setRuns([theRun]);
    fake.setSnapshot(theRun.runId, { runId: theRun.runId, run: theRun, catalog: flow, execution: null, active, hasLease: active, retries: [], nodes: [findings], actors: [] });
    render(<WorkflowPanel service={fake.service} />);
    expect(await findStep(expected)).toBeInTheDocument();
    cleanup();
  };
  // 落定后：同一节点不再标「需处理」（D8）——先渲染落定态再渲染进行中，
  // 避免首个 mock 快照异步落地晚于第二次渲染导致的状态串场。
  await renderWith(false, { ...run, runId: "run-2" }, "需求确认，已完成 · 曾报告发现");
  // 进行中：状态词仍是「已完成」（八词之一），待处置提醒作为附注出现。
  await renderWith(true, run, "需求确认，已完成");
});

it("reloads the graph after a failed service startup", async () => {
  let unavailable = true;
  const fake = fakeWorkflowService();
  fake.setRuns([]);
  fake.service.refresh = async () => {
    await Promise.resolve();
    if (unavailable) throw new Error("service unavailable");
    fake.setRuns([run]);
  };
  render(<WorkflowPanel service={fake.service} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("service unavailable");
  unavailable = false;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  fake.setSnapshot("run-1", linkedSnapshot([
    { siteId: "ask#1", phaseId: "first", kind: "ask", ordinal: 1, status: "completed", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [] },
  ]));
  expect(await findStep("需求确认，已完成")).toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("renders the selected run's captured definition instead of the current template", async () => {
  const customFlow: WorkflowCatalog = {
    id: "custom", name: "自定义流程", revision: "r1",
    nodes: [{ id: "custom-agent", label: "自定义节点", kind: "agent", steps: [] }],
    entry: "custom-phase",
    structure: { rootFlow: "main", flows: { main: { id: "main", label: "自定义", entry: "custom-phase", phases: [
      { id: "custom-phase", run: ["custom-agent"], routes: [{ next: "$complete", conditional: false }] },
    ] } } },
  };
  const customRun: RunSummary = runSummary({ runId: "custom-run", name: "自定义流程", status: "running", args: { workflowId: "custom", workflowRevision: "r1" } });
  const fake = fakeWorkflowService();
  fake.setRuns([customRun]);
  fake.setSnapshot("custom-run", { runId: "custom-run", run: customRun, catalog: customFlow, execution: null, active: true, hasLease: true, retries: [], actors: [], nodes: [
    { siteId: "custom-agent", phaseId: "custom-phase", kind: "ask", ordinal: 1, status: "running", actorSiteId: "", actorOrdinal: 0, callPath: [], scope: {}, result: null, candidates: [] },
  ] });
  render(<WorkflowPanel service={fake.service} />);
  expect(await findStep("自定义节点，运行中")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "需求确认，未触发" })).not.toBeInTheDocument();
  expect(screen.getAllByText("自定义流程").length).toBeGreaterThan(0);
});

it("shows one service-exit banner with the tail of the diagnostics log", async () => {
  const fake = fakeWorkflowService();
  const running: RunSummary = { ...run, status: "running" };
  fake.setRuns([running]);
  fake.setSnapshot("run-1", { runId: "run-1", run: running, catalog: flow, execution: null, active: true, hasLease: true, retries: [], actors: [], nodes: [] });
  fake.service.focusRun("run-1");
  render(<WorkflowPanel service={fake.service} />);
  await screen.findByRole("region", { name: "流程运行" });
  act(() => fake.emit({ type: "service-exit", runId: "", code: 1, stderrTail: ["[1] database is locked"] }));
  const alerts = screen.getAllByRole("alert");
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toHaveTextContent("工作流服务意外退出（退出码 1）。");
  expect(alerts[0]).toHaveTextContent("点「重试」重新启动服务。");
  expect(alerts[0]).toHaveTextContent("[1] database is locked");
  expect(alerts[0]).not.toHaveTextContent("service-stderr.log");
  // 引擎已自动重启并连上：提示收起，不再让人点「重试」。
  act(() => fake.emit({ type: "service-reconnected", runId: "" }));
  expect(screen.queryByText("工作流服务意外退出（退出码 1）。")).toBeNull();
});

it("asks before continuing an old run whose agent was never recorded", async () => {
  const fake = fakeWorkflowService();
  const stopped: RunSummary = { ...run, status: "stopped" };
  fake.setRuns([stopped]);
  fake.setSnapshot("run-1", { ...linkedSnapshot([]), run: stopped, active: false, hasLease: false });
  const resume = vi.spyOn(fake.service, "resume").mockRejectedValueOnce(new Error("RUN_AGENT_UNCONFIRMED")).mockResolvedValue();
  render(<WorkflowPanel service={fake.service} />);
  fireEvent.click(await screen.findByRole("button", { name: "继续运行" }));
  const confirm = within(await screen.findByRole("group", { name: "确认 Agent" }));
  expect(resume).toHaveBeenLastCalledWith("run-1", undefined);
  fireEvent.click(confirm.getByRole("button", { name: "继续运行" }));
  await vi.waitFor(() => expect(resume).toHaveBeenLastCalledWith("run-1", { useCurrentAgent: true }));
  expect(screen.queryByRole("group", { name: "确认 Agent" })).toBeNull();
});
