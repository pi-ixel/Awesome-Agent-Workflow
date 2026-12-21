import { ToolCallCard } from "../../../../src/plugins/project/conversation/ui/ToolCallCard.tsx";
import { ThoughtBlock } from "../../../../src/plugins/project/conversation/ui/ThoughtBlock.tsx";
import { expect, it, vi } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { standardAcpPeer } from "../../../helpers/standardAcpPeer.ts";
import {
  createOwnedSession,
  sessionConnection,
} from "../../../helpers/ownedSession.ts";
import issue778 from "../../../fixtures/codeagent-acp-issue778.json";
import issue781 from "../../../fixtures/codeagent-acp-issue781-reconstructed.json";
import { createCodeAgentDialect } from "../../../../src/plugins/agents/enhancements/codeagent/dialect.ts";
import {
  attachSession,
  createSessionStore,
} from "../../../../src/plugins/project/conversation/sessionStore.ts";
import type {
  SessionItem,
  ToolCallItem,
} from "../../../../src/plugins/project/conversation/types.ts";
import {
  workSummary,
  toolStatistics,
} from "../../../../src/plugins/project/conversation/ui/workSummary.ts";
import { groupTurnWork } from "../../../../src/plugins/project/conversation/ui/turnGrouping.ts";
import { OrdinaryToolCallCard } from "../../../../src/plugins/project/conversation/ui/OrdinaryToolCallCard.tsx";
import { ConversationTurnView } from "../../../../src/plugins/project/conversation/ui/ConversationTurnView.tsx";
import { createConversationTurns } from "../../../../src/plugins/project/conversation/ui/conversationTurns.ts";

it("同名文件用最短父目录区分，多文件调用只列出首个和去重数量", () => {
  const store = createSessionStore();
  for (const path of ["src/a/index.ts", "src/b/index.ts"]) {
    store.getState().handleEvent({
      ...call(path),
      toolName: "Edit",
      kind: "edit",
      status: "completed",
      rawInput: { file_path: path },
      locations: [{ path }, { path: "src/c.ts" }],
    });
  }
  render(
    <ConversationTurnView
      turn={{ id: "paths", history: store.getState().items, running: false }}
      renderItem={(item) =>
        item.kind === "tool" ? <OrdinaryToolCallCard item={item} /> : null
      }
    />,
  );
  expect(screen.getByRole("button", { name: "b/index.ts" })).toBeVisible();
  expect(screen.getByText("等 2 个文件")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /编辑了/ }));
  expect(screen.getByRole("button", { name: "a/index.ts" })).toBeVisible();
});

it("标准差异明确新建、覆盖和取消时才使用对应动作，SDK MCP 使用内层名称", () => {
  const store = createSessionStore();
  const { beginTurn, handleEvent: send, endTurn } = store.getState();
  beginTurn("write");
  const write = {
    ...call("w"),
    kind: "edit" as const,
    toolName: "Write",
    rawInput: { filePath: "src/a.ts" },
    status: "completed" as const,
  };
  const latest = () => workTitle(store.getState().items);
  send({
    ...write,
    content: [{ type: "diff", path: "src/a.ts", oldText: null, newText: "a" }],
  });
  expect(latest()).toBe("创建了");
  send({
    ...write,
    toolCallId: "two",
    content: [{ type: "diff", path: "src/a.ts", oldText: "", newText: "a" }],
  });
  expect(latest()).toBe("重写了");
  send({
    ...write,
    toolCallId: "three",
    toolName: "mcp__plugin_aaw_session__call",
    kind: "other",
    rawInput: { server: "github", tool: "get_issue" },
  });
  expect(latest()).toBe("github · get_issue");
  send({
    ...write,
    toolCallId: "four",
    toolName: "Edit",
    status: "in_progress",
  });
  endTurn({ stopReason: "cancelled" });
  expect(latest()).toBe("已取消编辑");
});

const workTitle = (items: readonly SessionItem[]) => workSummary(items).title;
const groups = (items: readonly SessionItem[]) =>
  groupTurnWork(items).filter((unit) => unit.kind === "work");
const call = (toolCallId: string) => ({
  type: "tool_call" as const,
  sessionId: "s",
  toolCallId,
  title: toolCallId,
  toolName: "Bash",
  kind: "execute" as const,
  status: "pending" as const,
  rawInput: { description: toolCallId, command: "pwd" },
});

for (const [id, rows] of [
  ["778", issue778],
  ["781", issue781],
] as const) {
  it(
    "#" + id + " 通过 ACP 对端回放原通知顺序，验证各组标题、正文和进度",
    async ({ onTestFinished }) => {
      const sessionId = rows[0]!.message.params.sessionId;
      const peer = standardAcpPeer(),
        store = createSessionStore();
      peer.handlers.set("session/new", () => ({ sessionId }));
      const port = createOwnedSession(peer.client, {
        dialect: createCodeAgentDialect(),
      });
      const detach = attachSession(port, store);
      onTestFinished(async () => {
        detach();
        await sessionConnection(port).kill();
      });
      await port.initialize();
      await port.newSession("D:/work-summary");
      store.setState({ activeSessionId: sessionId });
      const { beginTurn, sealStreamingItems } = store.getState();
      beginTurn("查询天气");
      const state = store.getState;
      const latest = () => workTitle(groups(state().items).at(-1)!.items);
      for (const [index, { message }] of rows.entries()) {
        peer.send(message);
        const update = message.params.update;
        if ("toolCallId" in update && update.toolCallId) {
          const tool = () =>
            state().items.find(
              (i): i is ToolCallItem =>
                i.kind === "tool" && i.toolCallId === update.toolCallId,
            );
          await vi.waitFor(() => expect(tool()?.status).toBe(update.status), {
            interval: 5,
          });
          const view = render(
            <ConversationTurnView
              turn={{ id: "live", history: [tool()!], running: true }}
              renderItem={() => null}
            />,
          );
          expect(!!view.container.querySelector("[data-motion-icon]")).toBe(
            update.status === "pending",
          );
          view.unmount();
        }
        if (index === 21 || index === 22) {
          await vi.waitFor(() =>
            expect(latest()).toBe(
              index === 21
                ? "更新了任务「用 PowerShell 查询吉隆坡天气」"
                : "更新了任务「用 PowerShell 查询北京天气」",
            ),
          );
        }
        if (index === 23) {
          await vi.waitFor(() => expect(latest()).toBe("等待运行命令"));
          expect(toolStatistics(state().items)).toBe(
            "11 次工具调用 · 3 次失败",
          );
          expect(
            state().taskSnapshot?.tasks.filter((t) => t.status === "completed"),
          ).toHaveLength(1);
        }
      }
      await vi.waitFor(() =>
        expect(
          state().taskSnapshot?.tasks.filter((t) => t.status === "completed"),
        ).toHaveLength(3),
      );
      sealStreamingItems();
      const items = state().items,
        blocks = groups(items);
      const icons = items
        .filter((i) => i.kind === "tool")
        .map((i) => workSummary([i]).icon);
      expect(icons.filter((icon) => icon === "task")).toHaveLength(
        id === "778" ? 8 : 9,
      );
      expect(icons.filter((icon) => icon === "execute")).toHaveLength(
        id === "778" ? 0 : 6,
      );
      if (id === "778") {
        expect(toolStatistics(items)).toBe("8 次工具调用");
        expect(blocks).toHaveLength(1);
        expect(workTitle(blocks[0]!.items.slice(0, 4))).toBe(
          "更新了任务「确认 PowerShell 外网连通性」",
        );
        expect(blocks[0]!.items[3]).toMatchObject({
          taskSummary: { status: "in_progress" },
        });
        expect(latest()).toBe("更新了任务「查询北京天气」");
        // 用户重开本地记录后，对端可能再投递整批开始和结果通知。
        const snapshot = state().taskSnapshot;
        state().restoreItems(items, true, undefined, snapshot);
        for (const { message } of rows) peer.send(message);
        peer.send({
          ...rows[0]!.message,
          params: {
            sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "回放结束" },
            },
          },
        });
        await vi.waitFor(() =>
          expect(state().items.at(-1)).toMatchObject({ kind: "assistant" }),
        );
        sealStreamingItems();
        expect(state().taskSnapshot).toEqual(snapshot);
        expect(state().items.filter((i) => i.kind === "tool")).toEqual(
          items.filter((i) => i.kind === "tool"),
        );
      } else {
        expect(toolStatistics(items)).toBe("15 次工具调用 · 3 次失败");
        expect(blocks.map((g) => g.items.length)).toEqual([5, 1, 2, 3, 4]);
        expect(blocks.slice(0, 4).map((g) => workTitle(g.items))).toEqual([
          "运行命令失败",
          "运行命令失败",
          "运行了命令",
          "运行了命令",
        ]);
        expect(
          blocks[2]!.items.map((i) => i.kind === "tool" && i.status),
        ).toEqual(["failed", "completed"]);
        expect(
          items.flatMap((i) => (i.kind === "assistant" ? [i.text] : [])),
        ).toEqual(
          issue781.flatMap(
            ({
              message: {
                params: { update },
              },
            }) =>
              update.sessionUpdate === "agent_message_chunk" &&
              update.content &&
              !Array.isArray(update.content)
                ? [update.content.text]
                : [],
          ),
        );
      }
    },
  );
}

it("CodeAgent 的排队、孤立更新和历史 pending 不启用活动提示", () => {
  const enhance = createCodeAgentDialect().enhanceEvent!;
  const store = createSessionStore();
  const { handleEvent, setHistoryReplaySession } = store.getState();
  const start = (id: string) => ({
    ...call(id),
    title: "Bash",
    rawInput: {},
    _meta: { codeAgentCLI: { toolName: "Bash" } },
  });
  const active = () =>
    store
      .getState()
      .items.filter((i) => i.kind === "tool" && i.pendingActivity);
  handleEvent(
    enhance({
      ...start("queue"),
      _meta: { codeAgentCLI: { toolName: "Bash", queued: true } },
    }),
  );
  handleEvent(enhance({ ...start("orphan"), type: "tool_call_update" }));
  setHistoryReplaySession("s");
  handleEvent(enhance(start("history")));
  setHistoryReplaySession(null);
  expect(active()).toHaveLength(0);
  handleEvent(enhance(start("live")));
  handleEvent(
    enhance({
      type: "tool_call_update",
      sessionId: "s",
      toolCallId: "live",
      rawInput: { command: "pwd" },
    }),
  );
  expect(active()).toHaveLength(1);
  handleEvent(
    enhance({
      ...start("live"),
      type: "tool_call_update",
      _meta: { codeAgentCLI: { toolName: "Bash", queued: true } },
    }),
  );
  expect(active()).toHaveLength(0);
});

it("标题与左侧图标按同一条有效更新切换，思考结束后一起恢复", () => {
  const store = createSessionStore();
  const { handleEvent: send, sealStreamingItems } = store.getState();
  const summary = () => workSummary(store.getState().items);
  send(call("终端"));
  send({ ...call("任务"), kind: "other", toolName: "TaskCreate" });
  expect(summary()).toEqual({ title: "等待创建任务", icon: "task" });
  send({ ...call("终端"), status: "completed" });
  expect(summary()).toEqual({ title: "终端", icon: "execute" });
  send({ type: "agent_thought_chunk", sessionId: "s", text: "分析" });
  expect(summary()).toEqual({ title: "正在思考…", icon: "thought" });
  sealStreamingItems();
  expect(summary()).toEqual({ title: "终端", icon: "execute" });
});

it("同一毫秒的乱序结果、重复通知、迟到更新按组隔离，思考结束后恢复标题", () => {
  const store = createSessionStore(),
    { handleEvent: send, sealStreamingItems } = store.getState();
  const items = () => store.getState().items;
  const titles = () => groups(items()).map((g) => workTitle(g.items));
  const now = vi.spyOn(Date, "now").mockReturnValue(111);
  try {
    send(call("A"));
    send(call("B"));
    const result = {
      type: "tool_call_update" as const,
      sessionId: "s",
      toolCallId: "B",
      status: "completed" as const,
      content: [{ text: "结果" }],
    };
    send(result);
    send({ ...result, toolCallId: "A" });
    expect(titles()).toEqual(["A"]);
    const before = items();
    send(structuredClone(result));
    expect(items()).toBe(before);
    send({ type: "agent_thought_chunk", sessionId: "s", text: "隐藏的内容" });
    expect(titles()).toEqual(["正在思考…"]);
    send(structuredClone(result));
    expect(titles()).toEqual(["正在思考…"]);
    sealStreamingItems();
    expect(titles()).toEqual(["A"]);
    send({ type: "agent_message_chunk", sessionId: "s", text: "中间回复" });
    send(call("C"));
    send({ ...result, status: "failed" });
    expect(titles()).toEqual(["执行失败 · B", "C"]);
    expect(
      items().flatMap((t) => (t.kind === "tool" ? [t.toolCallId] : [])),
    ).toEqual(["A", "B", "C"]);
    expect(toolStatistics(items())).toBe("3 次工具调用 · 1 次失败");
    send({ type: "agent_message_chunk", sessionId: "s", text: "下一组" });
    send({ type: "agent_thought_chunk", sessionId: "s", text: "隐藏" });
    sealStreamingItems();
    expect(titles().at(-1)).toBe("已思考");
  } finally {
    now.mockRestore();
  }
});

it("旧组结果不会封口新组的思考、拆分正文或混入新一轮的工具计时", () => {
  const store = createSessionStore();
  const { beginTurn, handleEvent: send, sealStreamingItems } = store.getState();
  beginTurn("第一轮");
  send(call("A"));
  send({ type: "agent_message_chunk", sessionId: "s", text: "前半段" });
  send({ ...call("A"), status: "in_progress" });
  send({ type: "agent_message_chunk", sessionId: "s", text: "后半段" });
  sealStreamingItems();
  expect(store.getState().items.at(-1)).toMatchObject({ text: "前半段后半段" });
  beginTurn("第二轮");
  send(call("B"));
  send({ type: "agent_thought_chunk", sessionId: "s", text: "思考" });
  send({ ...call("A"), status: "completed" });
  const items = store.getState().items;
  expect(groups(items).map((g) => workTitle(g.items))).toEqual([
    "A",
    "正在思考…",
  ]);
  const user = items.filter((i) => i.kind === "user").at(-1);
  expect(Object.keys(user?.performance?.tools ?? {})).toEqual(["B"]);
  sealStreamingItems();
});

it("快照持久化更新顺序和原任务名，完整回放不借用最终快照，换会话不串号", async () => {
  const store = createSessionStore(),
    scope = "test-003-reload";
  const a = store.getState();
  await a.setSessionLogTarget(scope);
  a.beginTurn("测试");
  const create = {
    ...call("create"),
    toolName: "TaskCreate",
    status: "completed" as const,
    taskChange: {
      kind: "create" as const,
      task: { id: "1", subject: "原名", status: "pending" as const },
    },
  };
  const update = {
    ...call("update"),
    toolName: "TaskUpdate",
    status: "completed" as const,
    taskChange: {
      kind: "update" as const,
      id: "1",
      fields: { status: "in_progress" as const },
    },
  };
  const rename = {
    ...update,
    toolCallId: "rename",
    taskChange: { ...update.taskChange, fields: { subject: "新名" } },
  };
  const events = [
    create,
    update,
    rename,
    call("A"),
    call("B"),
    { ...call("A"), status: "failed" as const },
  ];
  events.forEach(a.handleEvent);
  a.endTurn({ stopReason: "end_turn" });
  await a.flushSessionLog();
  const restored = createSessionStore(),
    state = restored.getState;
  await state().restoreSessionLog(scope);
  const preview = { items: state().items, taskSnapshot: state().taskSnapshot };
  expect(preview.taskSnapshot?.tasks[0]?.subject).toBe("新名");
  const verify = () => {
    const tools = state().items.filter((t) => t.kind === "tool");
    expect(tools).toHaveLength(5);
    expect(workTitle(tools)).toBe("执行失败 · A");
    expect(tools[3]).toMatchObject({ status: "failed" });
    expect(workTitle(tools.slice(0, 2))).toBe("更新了任务「原名」");
    expect(tools[1]?.taskSummary?.status).toBe("in_progress");
    expect(workTitle(tools.slice(0, 3))).toBe("更新了任务「新名」");
    expect(tools[2]?.taskSummary?.status).toBeUndefined();
  };
  verify();
  state().handleEvent({ ...call("B"), status: "completed" });
  expect(workTitle(state().items)).toBe("B");
  state().restoreItems([], true, { sessionId: "s", preview });
  events.forEach(state().handleEvent);
  state().setHistoryReplaySession(null);
  verify();
  state().restoreItems([]);
  state().handleEvent({ ...update, sessionId: "other" });
  expect(workTitle(state().items)).toBe("更新了任务「#1」");
  expect(state().taskSnapshot).toBeUndefined();
});

it("旧快照按结束时间和原位置排序，长描述按纯文本展示，缺失描述保留命令与原始详情", () => {
  const store = createSessionStore();
  store.getState().handleEvent(call("cmd"));
  const item = store.getState().items[0] as ToolCallItem;
  const first = {
    ...item,
    updateOrder: undefined,
    endedAt: 200,
    rawInput: { description: " 多行\n<em>原样</em> ", command: "pwd" },
  };
  const next = { ...first, rawInput: { command: "pwd" }, endedAt: 100 };
  expect(workTitle([first, next])).toBe("多行 <em>原样</em>");
  expect(workTitle([first, { ...next, endedAt: 200 }])).toBe("等待运行命令");
  const row = (t: ToolCallItem) => <OrdinaryToolCallCard item={t} />;
  const view = render(row(first));
  expect(screen.getByText("多行 <em>原样</em>")).toBeVisible();
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByLabelText("工具输入")).toHaveTextContent("pwd");
  for (const description of [undefined, "   ", false, 12]) {
    const invalid = { ...next, rawInput: { description, command: "pwd" } };
    view.rerender(row(invalid));
    expect(screen.getByText("等待运行命令")).toBeVisible();
    expect(workTitle([invalid])).toBe("等待运行命令");
  }
});

it("仅结论保留运行、停止、断线、出错和无回答的过程，截断时只统计可见工具", () => {
  const store = createSessionStore();
  const { beginTurn, handleEvent: send, sealStreamingItems } = store.getState();
  beginTurn("提问");
  send({ ...call("A"), status: "failed" });
  send(call("B"));
  send({ type: "agent_message_chunk", sessionId: "s", text: "回复" });
  sealStreamingItems();
  const items = store.getState().items;
  const turns = createConversationTurns();
  for (const state of ["unknown", "cancelled", "failed"] as const)
    expect(
      turns(items, items.length, false, state, true)[0]?.canCollapseHistory,
    ).toBe(false);
  expect(
    turns(items, items.length, true, "running", true)[0]?.canCollapseHistory,
  ).toBe(false);
  expect(
    turns(items.slice(0, -1), items.length, false, "idle", true)[0]
      ?.canCollapseHistory,
  ).toBe(false);
  const partial = turns(items, 2, false, "idle", true)[0]!;
  expect(partial.canCollapseHistory).toBe(true);
  render(
    <ConversationTurnView
      turn={partial}
      collapseHistory
      renderItem={() => null}
    />,
  );
  expect(
    screen.getByRole("button", { name: /可见 1 次工具调用/ }),
  ).not.toHaveTextContent("失败");
});

it("两级摘要保留自然语言，工具状态只出现在原始详情", () => {
  const store = createSessionStore();
  const { handleEvent: send } = store.getState();
  for (const status of [
    "pending",
    "in_progress",
    "completed",
    "failed",
  ] as const)
    send({ ...call(status), status });
  const tools = store.getState().items;
  const view = (history: readonly SessionItem[]) => (
    <ConversationTurnView
      turn={{ id: "t", history, running: false }}
      renderItem={(item) =>
        item.kind === "tool" ? <OrdinaryToolCallCard item={item} /> : null
      }
    />
  );
  const { rerender } = render(view(tools));
  const header = screen.getByRole("button", { name: "执行失败 · failed" });
  expect(screen.queryByText("调用完成")).toBeNull();
  fireEvent.click(header);
  const completed = screen.getByRole("button", { name: "completed" });
  expect(screen.queryByText("调用完成")).toBeNull();
  fireEvent.click(completed);
  expect(screen.getByText("Bash · 调用完成")).toBeVisible();
  fireEvent.click(completed);
  send({
    ...call("task"),
    status: "completed",
    taskChange: { kind: "update", id: "2", fields: { status: "in_progress" } },
  });
  rerender(view(store.getState().items));
  expect(header).toHaveTextContent(/^更新了任务「#2」$/);
  expect(screen.queryByText("· 进行中")).toBeNull();
  expect(screen.queryByText("调用完成")).toBeNull();
  fireEvent.click(header);
  expect(screen.queryByText("调用完成")).toBeNull();
});

it("切换结论、搜索定位和新消息不丢失组内手动展开状态", () => {
  const store = createSessionStore(),
    state = store.getState;
  state().handleEvent(call("A"));
  const draw = (collapseHistory: boolean, revealHistory = false) => (
    <ConversationTurnView
      turn={{
        id: "turn",
        history: state().items,
        running: false,
        canCollapseHistory: true,
        answer: {
          kind: "assistant",
          text: "回答",
          id: "ans",
          createdAt: "",
          isStreaming: false,
        },
      }}
      collapseHistory={collapseHistory}
      revealHistory={revealHistory}
      renderItem={(item) => <span>{item.id}</span>}
    />
  );
  const view = render(draw(false));
  fireEvent.click(screen.getByRole("button", { name: "A" }));
  state().handleEvent(call("B"));
  view.rerender(draw(false));
  expect(screen.getByRole("button", { name: "B" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  view.rerender(draw(true));
  expect(screen.queryByText("B")).toBeNull();
  view.rerender(draw(true, true));
  expect(screen.getByText("B")).toBeVisible();
  expect(screen.getByRole("button", { name: /已处理/ })).toBeDisabled();
  view.rerender(draw(true));
  fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
  expect(screen.getByText("B")).toBeVisible();
});
it("显式类别与可信专用工具决定图标，忽略标题和第三方同名操作", () => {
  const store = createSessionStore();
  const icon = (
    name: string,
    kind: ToolCallItem["toolKind"],
    input: unknown = {},
  ) => {
    store.getState().handleEvent({
      ...call(name),
      kind: kind ?? undefined,
      toolName: name,
      title: "TaskCreate",
      rawInput: input,
    });
    return workSummary(store.getState().items).icon;
  };
  expect(icon("todowrite", "other")).toBe("task");
  expect(icon("Delete", "delete")).toBe("edit");
  expect(icon("Move", "move")).toBe("edit");
  expect(icon("Think", "think")).toBe("thought");
  expect(icon("WebSearch", "search")).toBe("fetch");
  expect(icon("Read", "execute")).toBe("execute");
  expect(icon("mcp__aaw-task-board__board_move_task", "other")).toBe("task");
  expect(
    icon("mcp__plugin_aaw_session__call", "other", {
      server: "aaw-task-board",
      tool: "session_find",
    }),
  ).toBe("search");
  expect(icon("session_read", "other")).toBe("read");
  expect(icon("read_workflow_knowledge", "other")).toBe("read");
  expect(icon("mcp__third__board_move_task", "other")).toBe("other");
  expect(icon("mcp__third__TaskCreate", "other")).toBe("other");
  expect(icon("mystery", null)).toBe("other");
});
it("九类动作在折叠与展开时一致，恢复历史、暂停和取消时不播放", () => {
  const store = createSessionStore();
  store.getState().handleEvent({ ...call("t"), status: "in_progress" });
  const source = store.getState().items[0] as ToolCallItem;
  const show = (item: SessionItem, running = true, paused = false) => (
    <ConversationTurnView
      turn={{ id: "turn", history: [item], running }}
      workGroupShimmerPaused={paused}
      renderItem={(i) =>
        i.kind === "tool" ? (
          <ToolCallCard item={i} />
        ) : i.kind === "thought" ? (
          <ThoughtBlock item={i} />
        ) : null
      }
    />
  );
  const { container, rerender } = render(show(source, false));
  const playing = () =>
    Array.from(container.querySelectorAll("[data-motion-icon]"), (el) =>
      el.getAttribute("data-motion-icon"),
    );
  expect(playing()).toEqual([]);
  for (const [name, toolKind, toolName] of [
    ["thought", "think", "Think"],
    ["execute", "execute", "Bash"],
    ["read", "read", "Read"],
    ["search", "search", "Grep"],
    ["fetch", "fetch", "WebFetch"],
    ["edit", "move", "Move"],
    ["task", "other", "TaskCreate"],
    ["other", null, "Task"],
    ["subagent", "other", "TaskCreate"],
  ] as const) {
    const item = {
      ...source,
      toolName,
      toolKind,
      subagent:
        name === "subagent"
          ? { name: "agent", task: "work", stats: null }
          : null,
    };
    rerender(show(item));
    expect(playing()).toEqual([name]);
    const row = container.querySelector("[data-work-group] button")!;
    fireEvent.click(row);
    expect(playing()).toEqual([name]);
    expect(
      container.querySelector(".turn-work-details [data-work-icon]"),
    ).toHaveAttribute("data-work-icon", name);
    fireEvent.click(row);
    rerender(show(item, true, true));
    expect(playing()).toEqual([]);
    store.getState().restoreItems([item]);
    rerender(show(store.getState().items[0]!, false));
    expect(playing()).toEqual([]);
    expect(container.querySelector("[data-work-icon]")).toHaveAttribute(
      "data-work-icon",
      name,
    );
  }
  for (const status of ["pending", null, "completed", "failed"] as const) {
    rerender(show({ ...source, status }));
    expect(playing()).toEqual([]);
  }
  rerender(show({ ...source, cancelled: true }));
  expect(playing()).toEqual([]);
  store.getState().handleEvent({
    type: "agent_thought_chunk",
    sessionId: "s",
    text: "正在分析",
  });
  const thought = store.getState().items.at(-1)!;
  rerender(show(thought));
  expect(playing()).toEqual(["thought"]);
  fireEvent.click(container.querySelector("[data-work-group] button")!);
  expect(playing()).toEqual(["thought"]);
});
