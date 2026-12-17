import { act, render, screen } from "@testing-library/react";
import { createProjectForeground } from "../../../../../src/plugins/project/conversation/foreground.ts";
import { SessionStatusOverlay } from "../../../../../src/plugins/project/conversation/ui/SessionStatusOverlay.tsx";
import { createTestWorkspace } from "../../../../helpers/workspace.ts";
import { createTestProjectWorkbench } from "../../../../helpers/projectWorkbench.tsx";
import { expect, it, vi } from "vitest";
import {
  createOwnedSession,
  sessionConnection,
} from "../../../../helpers/ownedSession.ts";
import { standardAcpPeer } from "../../../../helpers/standardAcpPeer.ts";
import { createCodeAgentDialect } from "../../../../../src/plugins/agents/enhancements/codeagent/dialect.ts";
import {
  attachSession,
  createSessionStore,
} from "../../../../../src/plugins/project/conversation/sessionStore.ts";
import { nativeTaskSummary } from "../../../../../src/plugins/project/conversation/sessionStatusModel.ts";
import type { TaskChange } from "../../../../../src/contracts/agent/tasks.ts";

const sessionId = "same-session";
const a = { id: "1", subject: "分析", status: "pending" as const };
const b = { id: "2", subject: "验证", status: "pending" as const };
const change = (toolCallId: string, change: TaskChange) => ({
  type: "task_change" as const,
  sessionId,
  toolCallId,
  change,
});
const list = change("list", { kind: "list", tasks: [a, b] });
const running = change("start", {
  kind: "update",
  id: "1",
  fields: { status: "in_progress" },
});

it("按 #773 的分段 ACP 报文更新主任务，保留原始工具，迟到的子代理归属能撤销同编号更新", async ({
  onTestFinished,
}) => {
  const peer = standardAcpPeer();
  const port = createOwnedSession(peer.client, {
    dialect: createCodeAgentDialect(),
  });
  const store = createSessionStore("tasks");
  const detach = attachSession(port, store);
  onTestFinished(async () => {
    detach();
    await sessionConnection(port).kill();
  });
  await port.initialize();
  await port.newSession("D:/tasks");
  const tasks = () => store.getState().taskSnapshot?.tasks;
  function call(
    toolCallId: string,
    toolName: string,
    rawInput: object,
    output: unknown,
  ) {
    peer.update({
      sessionUpdate: "tool_call",
      toolCallId,
      title: "工具",
      status: "pending",
      rawInput: {},
      _meta: { codeAgentCLI: { toolName } },
    });
    peer.update({
      sessionUpdate: "tool_call_update",
      toolCallId,
      status: "completed",
      rawInput,
      content: [
        {
          type: "content",
          content: { type: "text", text: JSON.stringify(output) },
        },
      ],
    });
  }
  call(
    "a",
    "TaskCreate",
    { subject: a.subject, description: "核对现状" },
    { task: { id: "1", subject: a.subject } },
  );
  call(
    "b",
    "TaskCreate",
    { subject: b.subject },
    { task: { id: "2", subject: b.subject } },
  );
  call(
    "start",
    "TaskUpdate",
    { taskId: "1", status: "in_progress" },
    { success: true, taskId: "1", updatedFields: ["status"] },
  );
  await vi.waitFor(() =>
    expect(tasks()).toEqual([
      { ...a, status: "in_progress", description: "核对现状" },
      b,
    ]),
  );
  call(
    "list",
    "TaskList",
    {},
    {
      tasks: [
        { ...a, status: "in_progress", blockedBy: [] },
        { ...b, blockedBy: ["1"] },
      ],
    },
  );
  await vi.waitFor(() => expect(tasks()?.[1]?.blockedBy).toEqual(["1"]));
  expect(tasks()?.[0]?.description).toBe("核对现状");
  expect(store.getState().items.map((i) => i.kind)).toEqual(
    Array(4).fill("tool"),
  );
  call("bad", "TaskList", {}, { tasks: [{ ...a, status: "invalid" }] });
  call("partial", "TaskCreate", { subject: "残缺" }, { task: {} });
  call(
    "failed",
    "TaskUpdate",
    { taskId: "2", status: "completed" },
    { success: false },
  );
  peer.update({
    sessionUpdate: "tool_call",
    toolCallId: "parent",
    title: "探索",
    _meta: { codeAgentCLI: { toolName: "Agent" } },
  });
  call(
    "child",
    "TaskUpdate",
    { taskId: "1", status: "completed" },
    { success: true },
  );
  await vi.waitFor(() => expect(tasks()?.[0]?.status).toBe("completed"));
  peer.send({
    method: "_subagent/update",
    params: {
      sessionId,
      taskId: "sub",
      toolCallId: "parent",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "child",
        title: "子任务",
      },
    },
  });
  await vi.waitFor(() =>
    expect(tasks()?.map((t) => t.status)).toEqual(["in_progress", "pending"]),
  );
  call("delete", "TaskDelete", { taskId: "1" }, { success: true });
  call(
    "delete2",
    "TaskUpdate",
    { taskId: "2", status: "deleted" },
    { success: true },
  );
  await vi.waitFor(() => expect(tasks()).toEqual([]));
});

it("暂停只由对应任务明确解除，重复更新不回退，执行计数和中断按轮次变化", () => {
  const { getState } = createSessionStore("turn");
  const { handleEvent, beginTurn, endTurn } = getState();
  const summary = () => nativeTaskSummary(getState().taskSnapshot!.tasks);
  beginTurn("开始");
  handleEvent(list);
  handleEvent(running);
  expect(summary()).toMatchObject({ title: "分析", counts: "0/2" });
  endTurn({ stopReason: "cancelled" });
  expect(summary()?.title).toBe("已暂停");
  beginTurn("无关消息");
  handleEvent(
    change("rename", { kind: "update", id: "1", fields: { subject: "研究" } }),
  );
  expect(summary()?.title).toBe("已暂停");
  handleEvent({ ...running, toolCallId: "resume" });
  handleEvent(
    change("start2", {
      kind: "update",
      id: "2",
      fields: { status: "in_progress" },
    }),
  );
  expect(summary()?.title).toBe("2 个任务进行中");
  handleEvent(
    change("done", {
      kind: "update",
      id: "1",
      fields: { status: "completed" },
    }),
  );
  handleEvent(running);
  endTurn({ stopReason: "end_turn" });
  expect(summary()).toMatchObject({ title: "等待继续", counts: "1/2" });
  beginTurn("继续");
  handleEvent(
    change("resume2", {
      kind: "update",
      id: "2",
      fields: { status: "in_progress" },
    }),
  );
  endTurn({ stopReason: null, errorMessage: "连接断开" });
  expect(summary()?.title).toBe("已中断");
  handleEvent(
    change("done2", {
      kind: "update",
      id: "2",
      fields: { status: "completed" },
    }),
  );
  expect(summary()).toMatchObject({ completed: true, counts: "2/2" });
  handleEvent(change("next", { kind: "create", task: { ...a, id: "3" } }));
  expect(summary()?.counts).toBe("2/3");
});

it("超出消息上限后仍可恢复暂停任务，部分回放不回退，越过已知调用后接受空表", async () => {
  const scope = "D:/test#" + sessionId;
  const original = createSessionStore("persist");
  const first = original.getState();
  await first.setSessionLogTarget(scope);
  first.beginTurn("开始");
  first.handleEvent(list);
  first.handleEvent(running);
  for (let i = 0; i < 210; i++)
    first.handleEvent({
      type: "tool_call",
      sessionId,
      toolCallId: String(i),
      title: "调用",
    });
  first.endTurn({ stopReason: "cancelled" });
  await first.flushSessionLog();
  const restored = createSessionStore("persist");
  const { getState } = restored;
  await getState().restoreSessionLog(scope);
  expect(getState().items).toHaveLength(200);
  const snapshot = getState().taskSnapshot;
  expect(snapshot?.tasks[0]?.rest).toBe("paused");
  const replay = () =>
    getState().restoreItems([], true, {
      sessionId,
      preview: { items: [], taskSnapshot: getState().taskSnapshot },
    });
  replay();
  getState().handleEvent(list);
  getState().setHistoryReplaySession(null);
  expect(getState().taskSnapshot).toEqual(snapshot);
  replay();
  getState().handleEvent(running);
  getState().handleEvent(change("empty", { kind: "list", tasks: [] }));
  getState().setHistoryReplaySession(null);
  expect(getState().taskSnapshot?.tasks).toEqual([]);
  replay();
  getState().handleEvent(list);
  getState().setHistoryReplaySession(null);
  expect(getState().taskSnapshot?.tasks).toEqual([]);
  getState().clear();
  expect(getState().taskSnapshot).toBeUndefined();
});

it("原连接重载和断线恢复只接收已知调用之后的同会话更新，标准计划优先", () => {
  const store = createSessionStore("recover");
  store.setState({ activeSessionId: sessionId });
  const { handleEvent, replayTasks } = store.getState();
  handleEvent(list);
  handleEvent(running);
  const other = { ...list, sessionId: "other" };
  replayTasks(sessionId, [other, list]);
  expect(store.getState().taskSnapshot?.tasks[0]?.status).toBe("in_progress");
  const done = change("done", {
    kind: "update",
    id: "1",
    fields: { status: "completed" },
  });
  replayTasks(sessionId, [list, running, done]);
  expect(store.getState().taskSnapshot?.tasks[0]?.status).toBe("completed");
  handleEvent({
    type: "plan",
    source: "todo",
    sessionId,
    entries: [{ content: "旧清单", priority: "high", status: "pending" }],
  });
  expect(store.getState().taskSnapshot?.tasks).toHaveLength(2);
  const entries = [
    {
      content: "标准计划",
      status: "pending" as const,
      priority: "medium" as const,
    },
  ];
  handleEvent({ type: "plan", source: "standard", sessionId, entries });
  handleEvent(change("delete", { kind: "list", tasks: [] }));
  expect(store.getState().taskSnapshot?.standard).toEqual(entries);
});

it("忽略未完成、损坏、失败、只读及非原生任务工具的输出", () => {
  const dialect = createCodeAgentDialect();
  const receive = (
    name: string,
    status: "completed" | "pending" | "failed",
    output: string,
    callId: string = name,
  ) => {
    const event = dialect.enhanceEvent!({
      type: "tool_call_update",
      sessionId,
      toolCallId: callId,
      status,
      title: "TaskList",
      _meta: { codeAgentCLI: { toolName: name } },
      rawInput: { taskId: "1" },
      content: [{ type: "content", content: { type: "text", text: output } }],
    });
    return dialect.deriveEvents!(event);
  };
  const valid = JSON.stringify({ tasks: [a, b] });
  expect(receive("TaskList", "pending", valid)).toEqual([]);
  expect(receive("TaskList", "failed", valid)).toEqual([]);
  expect(receive("TaskList", "completed", "{")).toEqual([]);
  expect(
    receive("TaskList", "completed", JSON.stringify({ tasks: [a, a] })),
  ).toEqual([]);
  expect(
    receive(
      "TaskList",
      "completed",
      JSON.stringify({ tasks: [], hasMore: true }),
    ),
  ).toEqual([]);
  expect(
    receive("TaskDelete", "completed", JSON.stringify({ success: false })),
  ).toEqual([]);
  expect(receive("TaskGet", "completed", valid)).toEqual([]);
  expect(receive("Read", "completed", valid)).toEqual([]);
});

it("ACP 会话的原生进度经前台投影进入状态卡，清空后不重新显示旧清单", async ({
  onTestFinished,
}) => {
  const workspace = createTestWorkspace();
  const path = "D:/tasks";
  workspace.setState({ activePath: path });
  const foreground = createProjectForeground();
  const workbench = createTestProjectWorkbench({
    projects: { workspace },
    conversation: { foreground: foreground.snapshot },
  });
  const peer = standardAcpPeer();
  const port = createOwnedSession(peer.client, {
    dialect: createCodeAgentDialect(),
  });
  await port.initialize();
  await port.newSession(path);
  const store = foreground.view.session;
  const detach = attachSession(port, store);
  store.setState({ activeSessionId: sessionId, isConnecting: false });
  const ui = render(
    <SessionStatusOverlay project={path} enabled>
      <span>正文</span>
    </SessionStatusOverlay>,
    { wrapper: workbench.Wrapper },
  );
  onTestFinished(async () => {
    ui.unmount();
    detach();
    workbench.dispose();
    foreground.dispose();
    await sessionConnection(port).kill();
  });
  async function send(toolCallId: string, tasks: unknown[]) {
    await act(async () => {
      peer.update({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "completed",
        rawInput: {},
        _meta: { codeAgentCLI: { toolName: "TaskList" } },
        content: [
          {
            type: "content",
            content: { type: "text", text: JSON.stringify({ tasks }) },
          },
        ],
      });
      await vi.waitFor(() =>
        expect(store.getState().taskSnapshot?.lastCallId).toBe(toolCallId),
      );
    });
  }
  await send("one", [{ ...a, status: "in_progress" }, b]);
  expect(screen.getByLabelText("展开会话状态：分析 · 0/2")).toBeInTheDocument();
  expect(screen.getByText("验证")).toBeInTheDocument();
  expect(store.getState().items.some((item) => item.kind === "plan")).toBe(
    false,
  );
  act(() =>
    store.getState().handleEvent({
      type: "plan",
      sessionId,
      source: "todo",
      entries: [{ content: "旧清单", priority: "low", status: "pending" }],
    }),
  );
  expect(screen.queryByText("旧清单")).toBeNull();
  await send("done", [{ ...a, status: "completed" }]);
  expect(screen.getByText("1/1")).toHaveClass("text-ok-ink");
  await send("empty", []);
  expect(screen.queryByText("任务进度")).toBeNull();
});
