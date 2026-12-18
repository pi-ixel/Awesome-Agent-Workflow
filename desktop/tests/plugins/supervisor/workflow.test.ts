/** 交给工作流做：只启动一次，跟着运行走，暂停、继续、出错和删除都对应得上。 */
import { describe, expect, it } from "vitest";
import {
  parseFollowUps,
  statusText,
} from "../../../src/plugins/supervisor/followUps/state.ts";
import { api, createHarness, fakeWorkflows, settle, web } from "./harness.ts";

const dev = { id: "dev", entry: "full", name: "轻量开发" };

async function running() {
  const h = createHarness({ hasWorkflows: true });
  const id = await h.engine.create(
    {
      title: "加导出功能",
      goal: "订单列表能导出表格",
      criteria: "导出测试通过",
      project: web,
      workflow: dev,
    },
    "user",
  );
  await h.engine.start(id);
  await settle();
  return { ...h, id };
}
const lastTrace = (h: Awaited<ReturnType<typeof running>>) =>
  h.item(h.id).trace.at(-1)!;

describe("用工作流做", () => {
  it("目标和完成标准作为需求，只启动一次运行，不另开会话", async () => {
    const h = await running();
    expect(h.workflow.started).toEqual([
      {
        project: web,
        workflowId: "dev",
        entry: "full",
        title: "加导出功能",
        text: "加导出功能\n\n订单列表能导出表格\n\n完成标准：导出测试通过",
      },
    ]);
    expect(h.opened).toEqual([]);
    expect(h.item(h.id)).toMatchObject({
      status: "running",
      run: { project: web, runId: "run-1" },
      isSent: true,
    });
    expect(lastTrace(h).text).toBe("开始，用工作流「轻量开发」");
  });

  it("依次显示做到哪一步、等你处理和待你验收", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "running", "设计");
    await settle();
    expect(h.item(h.id).note).toBe("设计");
    expect(lastTrace(h).text).toBe("做到「设计」");

    h.workflow.setRun("run-1", "waiting", "设计", { label: "等你确认" });
    await settle();
    expect(statusText(h.item(h.id))).toBe("等你处理");
    expect(h.item(h.id).note).toBe("「设计」等你确认");

    h.workflow.setRun("run-1", "running", "开发");
    await settle();
    expect(h.item(h.id)).toMatchObject({ status: "running", note: "开发" });
    expect(lastTrace(h)).toMatchObject({
      kind: "user",
      text: "已在工作流里处理",
    });

    h.workflow.control.outcome = {
      text: "订单列表可以导出表格了",
      evidence: "设计：已确认；检查：通过",
      reason: "",
    };
    h.workflow.setRun("run-1", "completed");
    await settle();
    expect(statusText(h.item(h.id))).toBe("待你验收");
    expect(h.item(h.id).result).toEqual({
      text: "订单列表可以导出表格了",
      evidence: "设计：已确认；检查：通过",
      isReported: true,
    });
    expect(h.workflow.started).toHaveLength(1);
    // 工作流自己会提醒，不重复。
    expect(h.needsUser).toEqual([]);
  });

  it("步骤之间短暂停一下不算停", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "running", "设计");
    await settle();
    const before = h.item(h.id).trace.length;
    h.workflow.setRun("run-1", "waiting", "设计", { label: "等你回复" });
    h.workflow.setRun("run-1", "running", "设计");
    await settle();
    expect(h.item(h.id)).toMatchObject({ status: "running", note: "设计" });
    expect(h.item(h.id).trace).toHaveLength(before);
  });

  it("暂停停止运行，继续接着同一次运行跑", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "running", "开发");
    await settle();
    await h.engine.pause(h.id);
    expect(h.workflow.stopped).toEqual(["run-1"]);
    h.workflow.setRun("run-1", "stopping", "开发");
    h.workflow.setRun("run-1", "stopped", "开发", { label: "停止" });
    await settle();
    expect(h.item(h.id)).toMatchObject({ status: "paused", note: "开发" });
    expect(lastTrace(h).text).toBe("暂停，停止工作流");

    await h.engine.resume(h.id);
    await settle();
    h.workflow.setRun("run-1", "running", "开发");
    await settle();
    expect(h.workflow.resumed).toEqual(["run-1"]);
    expect(h.workflow.started).toHaveLength(1);
    expect(h.item(h.id).status).toBe("running");
  });

  it("停在等你确认的地方时，继续不去碰运行，仍显示等你处理", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "waiting", "设计", { label: "等你确认" });
    await settle();
    await h.engine.pause(h.id);
    expect(h.item(h.id).status).toBe("paused");
    await h.engine.resume(h.id);
    await settle();
    expect(h.workflow.resumed).toEqual([]);
    expect(statusText(h.item(h.id))).toBe("等你处理");
  });

  it("人在工作流里停止、又在那里继续，跟进项跟着变并记为介入", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "running", "开发");
    await settle();
    h.workflow.setRun("run-1", "stopped", "开发", { label: "停止" });
    await settle();
    expect(h.item(h.id).status).toBe("paused");
    expect(lastTrace(h)).toMatchObject({
      text: "在工作流里停止",
      isIntervention: true,
    });
    h.workflow.setRun("run-1", "running", "开发");
    await settle();
    expect(h.item(h.id).status).toBe("running");
    expect(lastTrace(h)).toMatchObject({
      text: "在工作流里继续",
      isIntervention: true,
    });
  });

  it("出错时写明原因，重试接着同一次运行", async () => {
    const h = await running();
    h.workflow.control.outcome = {
      text: "",
      evidence: "",
      reason: "额度用完了",
    };
    h.workflow.setRun("run-1", "failed", "开发");
    await settle();
    expect(h.item(h.id)).toMatchObject({
      status: "attention",
      attention: "failed",
      note: "额度用完了",
    });
    await h.engine.retry(h.id);
    await settle();
    expect(h.workflow.resumed).toEqual(["run-1"]);
  });

  it("运行记录被删掉后，重试重新启动一次", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "gone");
    await settle();
    expect(h.item(h.id)).toMatchObject({
      status: "attention",
      note: "这次运行的记录已经删除",
    });
    expect(h.item(h.id).run).toBeUndefined();
    await h.engine.retry(h.id);
    await settle();
    expect(h.workflow.started).toHaveLength(2);
    expect(h.item(h.id).run?.runId).toBe("run-2");
  });

  it("没能启动时回到等你确认，写明原因", async () => {
    const h = createHarness({ hasWorkflows: true });
    h.workflow.control.startError = "Agent，没有配置";
    const id = await h.engine.create(
      { title: "加导出", project: web, workflow: dev },
      "user",
    );
    await h.engine.start(id);
    await settle();
    expect(h.item(id)).toMatchObject({
      status: "proposed",
      note: "没能用工作流「轻量开发」：Agent，没有配置",
    });
    expect(h.needsUser).toEqual([id]);
  });

  it("启动途中放弃：启动出来的运行也停下", async () => {
    const h = createHarness({ hasWorkflows: true });
    let open = () => {};
    h.workflow.control.gate = new Promise((resolve) => (open = resolve));
    const id = await h.engine.create(
      { title: "加导出", project: web, workflow: dev },
      "user",
    );
    await h.engine.start(id);
    await h.engine.drop(id);
    open();
    await settle();
    expect(h.workflow.stopped).toEqual(["run-1"]);
    expect(h.item(id)).toMatchObject({ status: "done", outcome: "dropped" });
  });

  it("应用重开后标为中断，继续时接着原来的运行", async () => {
    const first = await running();
    const h = createHarness({ saved: first.saved() });
    expect(h.item(first.id)).toMatchObject({
      status: "paused",
      isInterrupted: true,
      run: { runId: "run-1" },
      workflow: dev,
    });
    const workflow = fakeWorkflows();
    workflow.setRun("run-1", "stopped", "开发", { label: "中断" });
    h.workflows.attach(workflow.delegate);
    await settle();
    expect(h.item(first.id).isInterrupted).toBe(true);
    await h.engine.resume(first.id);
    await settle();
    expect(workflow.resumed).toEqual(["run-1"]);
  });

  it("重开后停在说不清做没做完的一步：直接说明原因，处理后接着显示运行中", async () => {
    const first = await running();
    const h = createHarness({ saved: first.saved() });
    const workflow = fakeWorkflows();
    workflow.control.outcome = { text: "", evidence: "", reason: "运行被中断" };
    workflow.setRun("run-1", "failed", "开发", { isStuck: true });
    h.workflows.attach(workflow.delegate);
    await settle();
    expect(h.item(first.id)).toMatchObject({
      status: "attention",
      attention: "failed",
      isStuck: true,
      note: "运行被中断",
    });
    expect(parseFollowUps(h.saved())[0]?.isStuck).toBe(true);
    // 没处理就继续，不去碰运行，仍然提示要处理。
    await h.engine.retry(first.id);
    await settle();
    expect(workflow.resumed).toEqual([]);
    expect(h.item(first.id).isStuck).toBe(true);
    workflow.setRun("run-1", "running", "开发");
    await settle();
    expect(h.item(first.id)).toMatchObject({ status: "running" });
    expect(h.item(first.id).isStuck).toBeUndefined();
  });

  it("应用关着的时候停在等你确认的地方，重开后显示等你处理", async () => {
    const first = await running();
    const h = createHarness({ saved: first.saved() });
    const workflow = fakeWorkflows();
    workflow.setRun("run-1", "waiting", "设计", { label: "等你确认" });
    h.workflows.attach(workflow.delegate);
    await settle();
    expect(statusText(h.item(first.id))).toBe("等你处理");
  });

  it("它自己的步骤会话不算占着项目，别人的照样排队", async () => {
    const h = await running();
    h.workflow.setRun("run-1", "running", "开发", { sessionIds: ["node-1"] });
    h.setActivity("node-1", "running");
    await settle();
    expect(h.engine.blockerOf(h.item(h.id))).toBeUndefined();
    const next = await h.begin("另一件事");
    expect(h.item(next).status).toBe("queued");
    const other = await h.begin("别的项目的事", api);
    expect(h.item(other).status).toBe("running");
  });

  it("启动检查的提醒记在过程里", async () => {
    const h = createHarness({ hasWorkflows: true });
    h.workflow.control.warnings = ["Git：有未提交的改动"];
    const id = await h.engine.create(
      { title: "加导出", project: web, workflow: dev },
      "user",
    );
    await h.engine.start(id);
    await settle();
    expect(h.item(id).trace.map(({ text }) => text)).toContain(
      "启动时的提醒：Git：有未提交的改动",
    );
  });
});

describe("安排工作流", () => {
  it("开始前可以在工作流和会话之间换，开始后不能", async () => {
    const h = createHarness({ hasWorkflows: true });
    const id = await h.engine.create({ title: "加导出", project: web }, "user");
    await h.engine.edit(id, { workflow: dev }, "user");
    expect(h.item(id).workflow).toEqual(dev);
    expect(h.item(id).trace.at(-1)!.text).toBe(
      "安排由新建会话改为用工作流「轻量开发」",
    );
    await h.engine.edit(id, { project: api }, "user");
    expect(h.item(id).workflow).toEqual(dev);
    await h.engine.edit(id, { arrangement: null }, "user");
    expect(h.item(id).workflow).toBeUndefined();
    expect(parseFollowUps(h.saved())[0]?.workflow).toBeUndefined();
  });

  it("没有可用的工作流时不能安排，其余照常", async () => {
    const h = createHarness();
    await expect(
      h.engine.create({ title: "加导出", project: web, workflow: dev }, "user"),
    ).rejects.toThrow("现在不能用");
    expect(await h.tools.runChatTool("workflow_list", {})).toContain(
      "没有可用的工作流",
    );
    const id = await h.begin("加导出");
    expect(h.item(id).session).toBeDefined();
  });

  it("安排好之后工作流被删掉，开始时说明原因，不自动换做法", async () => {
    const h = createHarness({ hasWorkflows: true });
    const id = await h.engine.create(
      { title: "加导出", project: web, workflow: dev },
      "user",
    );
    h.workflow.options.setState([], true);
    await expect(h.engine.start(id)).rejects.toThrow(
      "工作流「轻量开发」现在不能用",
    );
    expect(h.item(id).status).toBe("proposed");
  });

  it("Supervisor 能查看、选用和取消工作流，不能同时用旧会话", async () => {
    const h = createHarness({ hasWorkflows: true });
    const run = h.tools.runChatTool;
    expect(await run("workflow_list", {})).toContain("[dev/full] 轻量开发");
    const base = {
      title: "加导出",
      goal: "能导出",
      criteria: "测试通过",
      request: "加个导出",
      project: "web",
      unsure: "没找到相关会话",
    };
    await expect(
      run("follow_up_propose", {
        ...base,
        workflow: "dev/full",
        sessionId: "s",
      }),
    ).rejects.toThrow("只能传一个");
    await expect(
      run("follow_up_propose", { ...base, workflow: "nope" }),
    ).rejects.toThrow("没有工作流 nope");
    await run("follow_up_propose", { ...base, workflow: "dev/full" });
    const { id } = h.store.getState().items[0]!;
    expect(h.item(id).workflow).toEqual(dev);
    expect(await run("follow_up_get", { id })).toContain(
      "安排：用工作流「轻量开发」",
    );
    await run("follow_up_update", { id, workflow: "none" });
    expect(h.item(id).workflow).toBeUndefined();
    expect(h.workflow.started).toEqual([]);
  });
});
