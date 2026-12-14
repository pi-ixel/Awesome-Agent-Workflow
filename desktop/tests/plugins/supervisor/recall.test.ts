/** 找旧会话、安排接着用和召回和分出新会话（迭代 2 验收用例 A、B、C 组）。 */
import { describe, expect, it } from "vitest";
import { pathKey } from "../../../src/shared/panelPaths.ts";
import {
  api,
  createHarness,
  ended,
  oldSession,
  settle,
  web,
} from "./harness.ts";

const arranged = (sessionId: string, agentId = "agent") => ({
  workspacePath: web,
  agentId,
  sessionId,
  title: `旧会话 ${sessionId}`,
});

async function recall(
  harness: ReturnType<typeof createHarness>,
  sessionId: string,
  title = "再修登录页",
) {
  const id = await harness.engine.create(
    { title, project: web, arrangement: arranged(sessionId) },
    "user",
  );
  await harness.engine.start(id);
  await settle();
  return id;
}

describe("查找", () => {
  it("返回命中片段和判断依据，不打开会话", async () => {
    const harness = createHarness({
      sessions: [
        oldSession("a", {
          snippet: "令牌过期导致 500",
          turn: 2,
          editedFiles: ["src/login.ts", "src/other.ts"],
          isArchived: true,
        }),
      ],
      dirty: ["src/login.ts"],
    });
    const output = await harness.tools.runChatTool("session_find", {
      query: "令牌",
    });
    expect(output).toContain("令牌过期导致 500");
    expect(output).toContain("上下文已用 41%");
    expect(output).toContain("已归档");
    expect(output).toContain("其中还没提交：src/login.ts");
    expect(output).toContain("可以接着用");
    expect(harness.opened).toEqual([]);
  });

  it("Agent 没报上下文用量时写明未知", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      hasUsage: false,
    });
    expect(await harness.tools.runChatTool("session_find", {})).toContain(
      "上下文用量未知",
    );
  });

  it("运行中的会话标明原因，不能选来接着用", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.setActivity("a", "running");
    expect(await harness.finder.find()).toMatchObject({
      sessions: [{ blocked: "运行中", state: "运行中" }],
    });
    await expect(
      harness.tools.runChatTool("follow_up_propose", {
        title: "再修登录页",
        sessionId: "a",
      }),
    ).rejects.toThrow("运行中");
  });

  it("别的项目的会话找得到，但不能用来做这个项目的事", async () => {
    const harness = createHarness({
      sessions: [oldSession("b", { project: pathKey(api) })],
    });
    expect((await harness.finder.find()).total).toBe(1);
    await expect(
      harness.tools.runChatTool("follow_up_propose", {
        title: "再修登录页",
        project: "web",
        sessionId: "b",
      }),
    ).rejects.toThrow("不能用来做别的项目的事");
  });

  it("工作流跑完的会话能接着用，没跑完的不能", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const publish = (status: "running" | "waiting" | "completed") =>
      harness.groups.setState({
        byPath: {
          [pathKey(web)]: [
            {
              id: "run",
              title: "登录改造",
              status,
              members: [{ sessionId: "a", title: "开发" }],
            },
          ],
        },
      });
    for (const status of ["running", "waiting"] as const) {
      publish(status);
      expect((await harness.finder.get("a"))?.blocked).toBe(
        "所在的工作流还没结束",
      );
    }
    publish("completed");
    expect(await harness.finder.get("a")).toMatchObject({
      blocked: "",
      run: { title: "登录改造", step: "开发" },
    });
    await recall(harness, "a");
    expect(harness.opened[0]?.resumeSessionId).toBe("a");
  });
});

describe("安排", () => {
  it("没写项目时用会话所在的项目；人能改成新建，过程里记下前后", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    await harness.tools.runChatTool("follow_up_propose", {
      title: "再修登录页",
      sessionId: "a",
    });
    const { id } = harness.store.getState().items[0]!;
    expect(harness.item(id)).toMatchObject({
      project: web,
      arrangement: { sessionId: "a" },
    });
    await harness.engine.edit(id, { arrangement: null }, "user");
    expect(harness.item(id).trace.at(-1)?.text).toBe(
      "安排由接着用「旧会话 a」改为新建会话",
    );
    await harness.engine.start(id);
    await settle();
    expect(harness.opened[0]?.resumeSessionId).toBeUndefined();
  });

  it("Supervisor 也能换会话或改成新建", async () => {
    const harness = createHarness({
      sessions: [oldSession("a"), oldSession("b")],
    });
    const id = await harness.engine.create(
      { title: "再修登录页", project: web, arrangement: arranged("a") },
      "supervisor",
    );
    await harness.tools.runChatTool("follow_up_update", { id, sessionId: "b" });
    expect(harness.item(id).arrangement?.sessionId).toBe("b");
    await harness.tools.runChatTool("follow_up_update", {
      id,
      sessionId: "none",
    });
    expect(harness.item(id).arrangement).toBeUndefined();
  });

  it("换了项目就去掉原来的安排", async () => {
    const harness = createHarness();
    const id = await harness.engine.create(
      { title: "再修登录页", project: web, arrangement: arranged("a") },
      "user",
    );
    await harness.engine.edit(id, { project: api }, "user");
    expect(harness.item(id).arrangement).toBeUndefined();
  });

  it("重启后安排还在", async () => {
    const first = createHarness();
    const id = await first.engine.create(
      { title: "再修登录页", project: web, arrangement: arranged("a") },
      "user",
    );
    const second = createHarness({ saved: first.saved() });
    expect(second.item(id).arrangement).toEqual(arranged("a"));
  });

  it("同一个会话正被另一条使用时不能再选，并指出是哪条", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const other = await harness.engine.create(
      { title: "晚一步的事", project: web, arrangement: arranged("a") },
      "user",
    );
    await recall(harness, "a", "先开始的事");
    expect((await harness.finder.get("a"))?.blocked).toBe(
      "正用于「先开始的事」",
    );
    await expect(harness.engine.start(other)).rejects.toThrow("先开始的事");
    expect(harness.item(other).status).toBe("proposed");
  });
});

describe("召回", () => {
  it("在原会话继续，带上这期间的变化、新目标和完成标准", async () => {
    const harness = createHarness({
      sessions: [oldSession("a", { editedFiles: ["src/login.ts"] })],
      commits: [
        { hash: "abc1234", subject: "改登录校验", files: ["src/login.ts"] },
      ],
    });
    const id = await harness.engine.create(
      {
        title: "再修登录页",
        goal: "提交时不再报错",
        criteria: "登录测试通过",
        project: web,
        arrangement: arranged("a"),
      },
      "user",
    );
    await harness.engine.start(id);
    await settle();
    expect(harness.opened).toHaveLength(1);
    expect(harness.sent).toHaveLength(1);
    const { sessionId, text } = harness.sent[0]!;
    expect(sessionId).toBe("a");
    for (const part of [
      "提交时不再报错",
      "登录测试通过",
      "abc1234 改登录校验",
      "其中改到了你之前改过的文件：src/login.ts",
    ])
      expect(text).toContain(part);
    expect(harness.item(id)).toMatchObject({
      status: "running",
      session: { sessionId: "a" },
    });
  });

  it("没发出去时重新发送，变化说明不丢", async () => {
    const harness = createHarness({
      sessions: [oldSession("a")],
      commits: [{ hash: "abc1234", subject: "改登录校验", files: [] }],
    });
    harness.flags.canSend = false;
    const id = await recall(harness, "a");
    expect(harness.item(id)).toMatchObject({ attention: "unsent" });
    harness.flags.canSend = true;
    await harness.engine.retry(id);
    await settle();
    expect(harness.sent[0]?.text).toContain("abc1234");
  });

  it("做过别的事的会话，汇报只记到正在做的那件", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const first = await recall(harness, "a", "第一件");
    harness.emit("a", ended("completed"));
    await settle();
    await harness.engine.complete(first);
    const before = harness.item(first);
    const second = await recall(harness, "a", "第二件");
    const report = await harness.reportTool("a");
    await report("follow_up_report", { kind: "progress", text: "已定位" });
    expect(harness.item(second).note).toBe("已定位");
    expect(harness.item(first)).toEqual(before);
  });

  it("同目录的会话共用工具时，汇报只认正在执行的那个", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const first = await recall(harness, "a", "第一件");
    const report = await harness.reportTool("a");
    harness.emit("a", ended("completed"));
    await settle();
    const before = harness.item(first);
    // 已经停下：此时的调用来自别处，例如同目录里的 Supervisor 对话。
    await expect(
      report("follow_up_report", { kind: "question", text: "要不要先提交？" }),
    ).rejects.toThrow("这里不用汇报");
    expect(harness.item(first)).toEqual(before);
    // 另一个会话在执行时，记到它那条上。
    const second = await harness.engine.create(
      { title: "第二件", project: web },
      "user",
    );
    await harness.engine.start(second, true);
    await settle();
    await report("follow_up_report", { kind: "progress", text: "已定位" });
    expect(harness.item(second).note).toBe("已定位");
    expect(harness.item(first)).toEqual(before);
  });

  it("人正在旧会话里说话时等那一轮结束，只发一次", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.busy.add("a");
    const id = await recall(harness, "a");
    expect(harness.sent).toEqual([]);
    harness.busy.delete("a");
    harness.emit("a", ended("completed"));
    await settle();
    expect(harness.sent).toHaveLength(1);
    expect(harness.item(id).status).toBe("running");
  });

  it("会话在运行时开始，先排队，停下后自动接着用", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const id = await harness.engine.create(
      { title: "再修登录页", project: web, arrangement: arranged("a") },
      "user",
    );
    harness.setActivity("a", "running");
    await harness.engine.start(id);
    await settle();
    expect(harness.item(id).status).toBe("queued");
    harness.setActivity("a", "completed");
    await settle();
    expect(harness.sent).toMatchObject([{ sessionId: "a" }]);
  });

  it("打不开时回到等你确认并说明原因，不自动新建", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.flags.openError = "会话不存在";
    const id = await recall(harness, "a");
    expect(harness.item(id)).toMatchObject({
      status: "proposed",
      note: "没能接着用「旧会话 a」：会话不存在",
    });
    expect(harness.item(id).approved).toBeUndefined();
    expect(harness.opened).toHaveLength(1);
    expect(harness.needsUser).toEqual([id]);
  });

  it("沿用会话自己的 Agent，并取消归档", async () => {
    const harness = createHarness({
      sessions: [oldSession("a", { agentId: "other", isArchived: true })],
    });
    const id = await harness.engine.create(
      {
        title: "再修登录页",
        project: web,
        arrangement: arranged("a", "other"),
      },
      "user",
    );
    await harness.engine.start(id);
    await settle();
    expect(harness.opened[0]).toMatchObject({
      agentId: "other",
      resumeSessionId: "a",
    });
    expect(harness.unarchived).toEqual(["a"]);
  });
});

describe("分出一个", () => {
  const forkOf = (sessionId: string, agentId = "agent") =>
    ({ ...arranged(sessionId, agentId), isFork: true }) as const;
  async function fork(
    harness: ReturnType<typeof createHarness>,
    sessionId: string,
    title = "换个写法试试",
  ) {
    const id = await harness.engine.create(
      { title, project: web, arrangement: forkOf(sessionId) },
      "user",
    );
    await harness.engine.start(id);
    await settle();
    return id;
  }

  it("带着背景和变化在新会话里做，原会话不收消息、不取消归档", async () => {
    const harness = createHarness({
      sessions: [oldSession("a", { isArchived: true })],
      commits: [{ hash: "abc1234", subject: "改登录校验", files: [] }],
    });
    const id = await fork(harness, "a");
    expect(harness.forked).toMatchObject([
      { sessionId: "a", agentId: "agent", title: "换个写法试试" },
    ]);
    expect(harness.item(id)).toMatchObject({
      status: "running",
      session: { sessionId: "f-1" },
    });
    expect(harness.sent).toHaveLength(1);
    expect(harness.sent[0]?.sessionId).toBe("f-1");
    expect(harness.sent[0]?.text).toContain("从会话「旧会话 a」分出来的");
    expect(harness.sent[0]?.text).toContain("abc1234");
    expect(harness.unarchived).toEqual([]);
    expect(harness.item(id).trace.map(({ text }) => text)).toContain(
      "开始，从「旧会话 a」分出新会话",
    );
    const report = await harness.reportTool("f-1");
    await report("follow_up_report", { kind: "progress", text: "已定位" });
    expect(harness.item(id).note).toBe("已定位");
  });

  it("同一个会话能分给几件事，也不妨碍别人接着用它", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    const reused = await recall(harness, "a", "接着做");
    expect(await harness.finder.get("a")).toMatchObject({
      blocked: "正用于「接着做」",
      forkBlocked: "",
    });
    harness.emit("a", ended("completed"));
    await settle();
    await harness.engine.complete(reused);
    await harness.engine.create(
      { title: "先分一个", project: web, arrangement: forkOf("a") },
      "user",
    );
    expect((await harness.finder.get("a"))?.blocked).toBe("");
  });

  it("已知 Agent 不支持时不能选；没连接过时开始后说明原因", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.flags.forkError = "当前 Agent 不支持会话分支";
    const id = await fork(harness, "a");
    expect(harness.item(id)).toMatchObject({
      status: "proposed",
      note: "没能从「旧会话 a」分出新会话：当前 Agent 不支持会话分支",
    });
    expect(harness.opened).toEqual([]);
    harness.forkSupport.agent = false;
    expect(await harness.finder.get("a")).toMatchObject({
      blocked: "",
      forkBlocked: "Agent 不支持分出会话",
    });
    await expect(harness.engine.start(id)).rejects.toThrow("不支持分出会话");
  });

  it("分出来但没发出去时，重新发送用同一个会话，不再分", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.flags.openError = "载入失败";
    const id = await fork(harness, "a");
    expect(harness.item(id)).toMatchObject({
      attention: "unsent",
      session: { sessionId: "f-1" },
    });
    harness.flags.openError = "";
    await harness.engine.retry(id);
    await settle();
    expect(harness.forked).toHaveLength(1);
    expect(harness.sent).toMatchObject([{ sessionId: "f-1" }]);
  });

  it("项目里有会话在跑时排队，轮到再分", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    harness.setActivity("a", "running");
    const id = await fork(harness, "a");
    expect(harness.item(id).status).toBe("queued");
    expect(harness.forked).toEqual([]);
    harness.setActivity("a", "completed");
    await settle();
    expect(harness.forked).toHaveLength(1);
  });

  it("Supervisor 能安排分出，也能改回接着用；重启后还在", async () => {
    const harness = createHarness({ sessions: [oldSession("a")] });
    await harness.tools.runChatTool("follow_up_propose", {
      title: "换个写法试试",
      sessionId: "a",
      fork: true,
    });
    const { id } = harness.store.getState().items[0]!;
    const restarted = createHarness({ saved: harness.saved() });
    expect(restarted.item(id).arrangement?.isFork).toBe(true);
    await harness.tools.runChatTool("follow_up_update", { id, fork: false });
    expect(harness.item(id).arrangement).toMatchObject({ sessionId: "a" });
    expect(harness.item(id).arrangement?.isFork).toBeUndefined();
    expect(harness.item(id).trace.at(-1)?.text).toBe(
      "安排由从「旧会话 a」分出新会话改为接着用「旧会话 a」",
    );
  });
});
