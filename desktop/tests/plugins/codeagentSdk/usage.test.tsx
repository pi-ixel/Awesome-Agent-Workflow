import { TurnUsageBadge } from "../../../src/plugins/project/conversation/ui/TurnUsageBadge.tsx";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";
import {
  readHistory,
  SessionMessages,
} from "../../../src/plugins/codeagentSdk/sessions/sessionMessages.ts";
import { measureReply } from "../../../src/plugins/codeagentSdk/sessions/usageScope.ts";
import { restoreStoppedTurns } from "../../../src/plugins/project/conversation/SessionFactory.ts";
import { backfillMessageUsage } from "../../../src/plugins/project/conversation/messageUsage.ts";
import { retryUsage } from "../../../src/plugins/project/usage/service.ts";
import { createSessionStore } from "../../../src/plugins/project/conversation/sessionStore.ts";
import { attachSessionViews } from "../../../src/plugins/project/conversation/projection.ts";
import { createRuntimeStatusStore } from "../../../src/plugins/project/conversation/runtimeStatusStore.ts";
import { createApprovalStore } from "../../../src/plugins/project/interactions/approvalStore.ts";
import { ConversationTurnView } from "../../../src/plugins/project/conversation/ui/ConversationTurnView.tsx";
import { createConversationTurns } from "../../../src/plugins/project/conversation/ui/conversationTurns.ts";
import { bindProjectStorage } from "../../../src/plugins/project/lifecycle/persistence.ts";
import type { HostManagedStorage } from "../../../src/plugins/host/types.ts";
import { sdkMessagePage } from "../../helpers/sdkMessagePage.ts";
import sample from "../../fixtures/codeagent-1.2616.01.json";

type Data = Record<string, unknown>;

afterEach(() => {
  cleanup();
  bindProjectStorage(localStorage);
});

async function fixture(
  onHistory?: (parentID: string, listener: (event: Data) => void) => Data,
) {
  let receive!: (event: Data) => void;
  const sent: string[] = [];
  const records: Data[] = [];
  const snapshots = new Map<string, unknown>();
  bindProjectStorage({
    getItem: (key) => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value),
    managed: {
      available: () => true,
      request: (method: string, args: Data) => {
        if (method === "usage_record") records.push(args.turn as Data);
        const key = JSON.stringify([args.kind, args.scope]);
        if (method === "session_data_write") snapshots.set(key, args.value);
        if (method === "session_data_read")
          return Promise.resolve(snapshots.get(key) ?? null);
        return Promise.resolve();
      },
    } as unknown as HostManagedStorage,
  });
  const sdk = new SdkSession({
    subscribe(_directory, listener) {
      receive = listener;
      return Promise.resolve(() => {});
    },
    request(method, params) {
      if (method === "session.promptAsync") sent.push(String(params.messageID));
      if (method === "session.create" || method === "session.get")
        return Promise.resolve({ id: "s", directory: "/p" });
      if (method === "session.status")
        return Promise.resolve({ s: { type: "idle" } });
      if (method === "session.messages")
        return Promise.resolve(
          onHistory?.(sent.at(-1)!, receive) ?? sdkMessagePage(),
        );
      if (method === "session.abort") return Promise.resolve(true);
      return Promise.resolve([]);
    },
  });
  await sdk.initialize();
  await sdk.newSession("/p");
  const store = createSessionStore();
  const status = createRuntimeStatusStore();
  const scope = {
    agent: "codeagent",
    agentKey: "k",
    accounting: "turn-delta" as const,
    workspace: "/p",
    sessionId: () => sdk.sessionId,
  };
  const detach = attachSessionViews(
    sdk,
    store,
    createApprovalStore(),
    status,
    undefined,
    undefined,
    undefined,
    "prompt-total",
    undefined,
    undefined,
    scope,
  );
  const emit = (type: string, props: Data) =>
    receive({ type, properties: { sessionID: "s", ...props } });
  const start = () => {
    expect(store.getState().sendPrompt("问题")).toBe(true);
    const parentID = sent.at(-1);
    expect(parentID).toBeTruthy();
    emit("session.status", { status: { type: "busy" } });
    return parentID!;
  };
  const finish = async () => {
    emit("session.status", { status: { type: "idle" } });
    await vi.waitFor(
      () => expect(store.getState().isAgentRunning).toBe(false),
      { interval: 1 },
    );
  };
  const turns = () =>
    createConversationTurns()(
      store.getState().items,
      100,
      false,
      "completed",
      true,
      true,
    );
  return {
    store,
    status,
    emit,
    start,
    finish,
    turns,
    records,
    scope,
    sdk,
    close: async () => {
      detach();
      store.getState().clear();
      await sdk.closeSession();
    },
  };
}

it.each([0, undefined])(
  "V06 · 1.2616.01 消息分项保留缓存写入 %s，完整分项计入整轮，缺项不冒充零值",
  async (cachedWrite) => {
    const f = await fixture();
    try {
      const parentID = f.start();
      const tokens: Data = { ...sample.tokens };
      if (cachedWrite === undefined) delete tokens.cache_creation_input_tokens;
      f.emit("message.updated", {
        info: {
          sessionID: "s",
          id: "a",
          role: "assistant",
          parentID,
          providerID: "other",
          modelID: "m",
          finish: "stop",
          tokens,
        },
      });
      f.emit("message.part.updated", {
        part: { messageID: "a", id: "text", type: "text", text: "回答" },
      });
      await f.finish();
      render(
        <ConversationTurnView
          turn={f.turns()[0]!}
          renderItem={(item) => <span>{item.id}</span>}
        />,
      );
      fireEvent.focus(screen.getByRole("button", { name: /用量/ }));
      const card = screen.getByRole("tooltip");
      const complete = cachedWrite !== undefined;
      const before = card.textContent;
      expect(card).toHaveTextContent(
        complete ? "本轮用量119,111 tok" : "本轮用量待核实",
      );
      expect(card).toHaveTextContent(
        complete ? "缓存命中率26.2%" : "缓存命中率待核实",
      );
      fireEvent.click(screen.getByRole("button", { name: /用量/ }));
      expect(card.textContent).toBe(before);
      expect(card).not.toHaveTextContent("other/m");
      expect(card).toHaveTextContent("输入87,815 tok");
      expect(card).toHaveTextContent("输出64 tok");
      expect(card).toHaveTextContent("缓存读取31,232 tok");
      expect(card).toHaveTextContent(
        cachedWrite === undefined ? "缓存写入待核实" : "缓存写入0 tok",
      );
      expect(f.status.getState().usage?.totalSessionTokens ?? null).toBe(
        complete ? 119111 : null,
      );
      expect(f.records).toMatchObject([
        {
          turn: "message:" + parentID,
          total: complete ? 119111 : null,
          input: complete ? 87815 : null,
          output: complete ? 64 : null,
          cumulativeTotal: null,
        },
      ]);
    } finally {
      await f.close();
    }
  },
);

it("V08 · 断线回读期间的分项只补到已确认的同会话原始消息，缺失字段保留", async () => {
  let reads = 0;
  const f = await fixture((parentID, listener) => {
    const info = {
      id: "a",
      role: "assistant",
      sessionID: "s",
      parentID,
      finish: "stop",
    };
    if (reads++ === 0) {
      for (const update of [
        { ...info, tokens: sample.tokens },
        { ...info, sessionID: "other", tokens: { output_tokens: 99 } },
        { ...info, id: "orphan", tokens: sample.tokens },
      ])
        listener({
          type: "message.updated",
          properties: { sessionID: "s", info: update },
        });
    }
    return sdkMessagePage([
      {
        info: { ...info, tokens: { input_tokens: 90000 } },
        parts: [{ id: "t", type: "text", text: "恢复" }],
      },
    ]);
  });
  try {
    f.start();
    f.emit("transport.disconnected", {});
    await f.sdk.recover();
    await f.finish();
    expect(reads).toBe(2);
    expect(f.turns()[0]?.user?.messageUsage).toEqual([
      {
        scope: "message",
        messageId: "a",
        inputTokens: 90000,
        totalTokens: 121296,
        outputTokens: 64,
        cachedReadTokens: 31232,
        cachedWriteTokens: 0,
      },
    ]);
    expect(f.records).toMatchObject([{ total: 121296, cumulativeTotal: null }]);
  } finally {
    await f.close();
  }
});

it("V09 · 历史分项乱序到达时批量合并，切换目标后不带入旧缓存", () => {
  const store = createSessionStore();
  const state = store.getState();
  state.setHistoryReplaySession("before");
  const sample = {
    type: "message_usage" as const,
    sessionId: "before",
    userMessageId: "u",
    usage: { scope: "message" as const, messageId: "a", inputTokens: 123 },
  };
  state.handleEvent(sample);
  state.setHistoryReplaySession("s");
  const seen = vi.fn();
  const stop = store.subscribe(seen);
  for (let i = 0; i < 1000; i++)
    state.handleEvent({
      ...sample,
      sessionId: "s",
      usage: { scope: "message", messageId: "a", outputTokens: 0 },
    });
  expect(seen).not.toHaveBeenCalled();
  state.handleEvent({
    type: "user_message_chunk",
    sessionId: "s",
    messageId: "u",
    text: "问题",
  });
  state.sealStreamingItems();
  expect(store.getState().items[0]).toMatchObject({
    messageId: "u",
    messageUsage: [{ scope: "message", messageId: "a", outputTokens: 0 }],
  });
  const user = store.getState().items[0];
  expect(
    user?.kind === "user" && user.messageUsage?.[0]?.inputTokens,
  ).toBeUndefined();
  stop();
  state.setHistoryReplaySession(null);
  state.clear();
});

it("V07 · 计量范围已核实的内部对照，独立调用去重，累计快照只在同会话同范围且基线可信时求差", () => {
  const earlier = {
    scope: "message" as const,
    messageId: "one",
    inputTokens: 100,
    outputTokens: 10,
    cachedReadTokens: 40,
    cachedWriteTokens: 0,
    totalTokens: 110,
  };
  const last = {
    scope: "message" as const,
    messageId: "two",
    inputTokens: 200,
    outputTokens: 30,
    cachedReadTokens: 70,
    totalTokens: 230,
  };
  const step = { ...earlier, scope: "step" as const, stepId: "finish" };
  expect(
    measureReply("s", last, {
      kind: "independent",
      preceding: [earlier, step, earlier, last],
    }),
  ).toEqual({
    scope: "turn",
    messageId: "two",
    inputTokens: 300,
    outputTokens: 40,
    cachedReadTokens: 110,
    totalTokens: 340,
  });
  expect(
    measureReply("s", last, { kind: "independent", preceding: [step] }),
  ).toMatchObject({ scope: "message" });
  const baseline = { sessionId: "s", counter: "range", usage: earlier };
  const cumulative = {
    kind: "cumulative" as const,
    counter: "range",
    baseline,
  };
  expect(measureReply("s", last, cumulative)).toEqual({
    scope: "turn",
    messageId: "two",
    inputTokens: 100,
    outputTokens: 20,
    cachedReadTokens: 30,
    totalTokens: 120,
  });
  for (const result of [
    measureReply("s", last, { ...cumulative, baseline: undefined }),
    measureReply("other", last, cumulative),
    measureReply("s", last, { ...cumulative, counter: "compressed" }),
    measureReply("s", { ...last, inputTokens: 1 }, cumulative),
  ])
    expect(result.scope).toBe("session");
  expect(measureReply("s", last)).not.toHaveProperty("totalTokens");
});

it.each([
  ["独立", [8000, 20, 30, 50]],
  ["累计", [8000, 8020, 8050, 8100]],
] as const)(
  "V07 · %s计量对照，优先使用显式的单次总量，不根据趋势猜测累计或重复加缓存",
  async (_, inputs) => {
    const f = await fixture();
    try {
      for (const [turn, indexes] of [[0], [1], [2, 3]].entries()) {
        const parentID = f.start();
        for (const i of indexes) {
          const id = "a" + i;
          const tokens = {
            input: inputs[i],
            output: 4,
            cache: { read: 10, write: 0 },
            total: inputs[i]! + 4,
          };
          const info = {
            sessionID: "s",
            id,
            parentID,
            role: "assistant",
            modelID: "bare",
            finish: i === 2 ? "tool-calls" : "stop",
            tokens,
          };
          f.emit("message.updated", { info });
          f.emit("message.updated", { info });
          if (i === 2) {
            f.emit("message.part.updated", {
              part: {
                type: "tool",
                id: "tool",
                messageID: id,
                callID: "read",
                state: { status: "completed" },
              },
            });
          }
        }
        await f.finish();
        const user = f.turns()[turn]?.user;
        expect(user?.turnUsage).toBeUndefined();
        expect(user?.messageUsage).toEqual(
          indexes.map((i) => ({
            messageId: "a" + i,
            scope: "message",
            modelId: "bare",
            inputTokens: inputs[i],
            totalTokens: inputs[i]! + 4,
            outputTokens: 4,
            cachedReadTokens: 10,
            cachedWriteTokens: 0,
          })),
        );
      }
      expect(f.records).toHaveLength(3);
      expect(f.records.map((row) => row.total)).toEqual([
        inputs[0] + 4,
        inputs[1] + 4,
        inputs[2] + inputs[3] + 8,
      ]);
      expect(
        f.records.every(
          (row) => row.cumulativeTotal === null && row.model === null,
        ),
      ).toBe(true);
      expect(f.status.getState().usage?.totalSessionTokens).toBe(
        inputs.reduce((sum, value) => sum + value + 4, 0),
      );
    } finally {
      await f.close();
    }
  },
);

it("V07 · 内部已核验整轮的对照不根据缓存反推，且不沿用上一轮基线", async () => {
  const f = await fixture();
  try {
    for (const total of [500, 30]) {
      const parentID = f.start();
      const usage = measureReply(
        "s",
        {
          scope: "message",
          messageId: "a" + total,
          modelId: "vendor/m",
          totalTokens: total,
          inputTokens: 10,
          outputTokens: 2,
        },
        { kind: "turn" },
      );
      f.store.getState().handleEvent({
        type: "message_usage",
        sessionId: "s",
        userMessageId: parentID,
        usage,
      });
      f.store.getState().handleEvent({
        type: "message_usage",
        sessionId: "s",
        userMessageId: parentID,
        usage,
      });
      await f.finish();
    }
    expect(f.records).toMatchObject(
      [500, 30].map((total) => ({
        total,
        model: "vendor/m",
        cumulativeTotal: null,
      })),
    );
    render(
      <ConversationTurnView
        turn={f.turns()[1]!}
        renderItem={(item) => <span>{item.id}</span>}
      />,
    );
    fireEvent.focus(screen.getByRole("button", { name: "用量 30 tok" }));
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("本轮用量30 tok");
    expect(card).toHaveTextContent("缓存读取待核实");
    expect(card).not.toHaveTextContent("%");
  } finally {
    await f.close();
  }
});

it.each(["停止", "失败", "压缩"] as const)(
  "V08 · 步骤、消息乱序重叠后%s，保留可核实的各项",
  async (outcome) => {
    const f = await fixture();
    try {
      const parentID = f.start();
      const info = { role: "assistant", id: "a", parentID, sessionID: "s" };
      const step = {
        type: "step-finish",
        id: "step",
        messageID: "a",
        tokens: { input_tokens: 17, output_tokens: 1 },
      };
      f.emit("message.part.updated", { part: step });
      f.emit("message.updated", { info });
      f.emit("message.part.updated", { part: step });
      expect(f.turns()[0]?.user?.messageUsage).toMatchObject([
        { scope: "step", inputTokens: 17 },
      ]);
      f.emit("message.updated", {
        info: {
          ...info,
          finish: "tool-calls",
          tokens: { input_tokens: 18, output_tokens: 2 },
        },
      });
      f.emit("message.updated", {
        info: {
          ...info,
          tokens: { input_tokens: 0, cache_read_input_tokens: 0 },
        },
      });
      f.emit("message.part.updated", { part: step });
      f.emit("message.updated", {
        info: {
          ...info,
          id: "b",
          tokens: {
            input_tokens: -1,
            output_tokens: 8,
            cache_creation_input_tokens: 1.5,
          },
        },
      });
      f.emit("message.updated", {
        info: { ...info, id: "child", subagent: true, tokens: sample.tokens },
      });
      f.emit("message.updated", {
        info: {
          ...info,
          id: "elsewhere",
          sessionID: "other",
          tokens: sample.tokens,
        },
      });
      if (outcome === "停止") f.sdk.cancel();
      if (outcome === "失败")
        f.emit("session.error", {
          error: { name: "APIError", message: "测试" },
        });
      if (outcome === "压缩") f.emit("session.compacted", {});
      await f.finish();
      const turn = f.turns()[0]!;
      expect(turn.user?.messageUsage).toEqual([
        {
          scope: "message",
          messageId: "a",
          inputTokens: 18,
          outputTokens: 2,
          cachedReadTokens: 0,
        },
        { scope: "message", messageId: "b", outputTokens: 8 },
      ]);
      expect(f.records).toMatchObject([{ total: null, cumulativeTotal: null }]);
      render(
        <ConversationTurnView
          turn={turn}
          renderItem={(item) => <span>{item.id}</span>}
        />,
      );
      const button = screen.getByRole("button", { name: /用量/ });
      fireEvent.focus(button);
      expect(screen.getByRole("tooltip")).toHaveTextContent("本轮用量待核实");
      fireEvent.click(button);
      expect(screen.getByRole("tooltip")).toHaveTextContent("输出8 tok");
      fireEvent.click(button);
      expect(screen.getByRole("tooltip")).toHaveTextContent("输入18 tok");
    } finally {
      await f.close();
    }
  },
);

it("V09 · 分页重叠、合并消息和双向切换只按 ID 补缺项，旧 ACP 累计与相同正文的不同消息分离", async () => {
  const f = await fixture();
  const key = "sdk-usage-fixture";
  try {
    const user = (id: string) => ({
      info: { id, sessionID: "s", role: "user", time: { created: 100 } },
      parts: [{ type: "text", id: "p" + id, text: "重复" }],
    });
    const assistant = (parentID: string, id: string, tokens: Data) => ({
      info: {
        id,
        parentID,
        sessionID: "s",
        role: "assistant",
        time: { completed: 200 },
        finish: "stop",
        tokens,
      },
      parts: [
        {
          type: "text",
          id: "text" + id,
          messageID: "raw" + id,
          sessionID: "s",
          text: "相同答复",
        },
      ],
    });
    const first = assistant("u1", "a1", { ...sample.tokens });
    const pages = [
      sdkMessagePage(
        [
          assistant("u1", "a1", { input_tokens: 87815 }),
          user("u2"),
          assistant("u2", "a2", { total: 27, input: 24, output: 3 }),
          user("u3"),
          assistant("u3", "a3", { input_tokens: 313 }),
        ],
        "a1",
      ),
      sdkMessagePage([user("u1"), first], null, "a1"),
    ];
    const { entries } = await readHistory(
      {
        request: () => Promise.resolve(pages.shift()),
        subscribe: () => Promise.reject(new Error("不订阅")),
      },
      "/p",
      "s",
      () => true,
    );
    expect(entries).toHaveLength(6);
    const replay = createSessionStore();
    await replay.getState().setSessionLogTarget(key);
    replay.getState().setHistoryReplaySession("s");
    const projection = new SessionMessages("s", replay.getState().handleEvent);
    projection.history(entries, "replay");
    projection.history(entries, "replay");
    // 整轮计量用内部对照输入，不能据此认定 1.2616.01 自带相同的范围信息。
    replay.getState().handleEvent({
      type: "message_usage",
      sessionId: "s",
      userMessageId: "u2",
      usage: measureReply(
        "s",
        {
          scope: "message",
          messageId: "rawa2",
          startedAt: 100,
          endedAt: 200,
          totalTokens: 27,
          inputTokens: 24,
          outputTokens: 3,
        },
        { kind: "turn" },
      ),
    });
    replay.getState().setHistoryReplaySession(null);
    const users = replay
      .getState()
      .items.filter((item) => item.kind === "user");
    const old = {
      ...users[0]!,
      turnUsage: {
        basis: "prompt-total" as const,
        startsAtZero: true as const,
        inputTokens: 12,
        outputTokens: 1,
        totalTokens: 13,
      },
      messageUsage: [
        { scope: "message" as const, messageId: "rawa1", inputTokens: 80000 },
      ],
    };
    const restored = restoreStoppedTurns(users, [old]);
    expect(restored).toMatchObject([
      {
        messageId: "u1",
        turnUsage: old.turnUsage,
        messageUsage: [
          {
            messageId: "rawa1",
            inputTokens: 80000,
            outputTokens: 64,
            cachedWriteTokens: 0,
          },
        ],
      },
      {
        messageId: "u2",
        messageUsage: [{ messageId: "rawa2", scope: "turn", totalTokens: 27 }],
      },
      {
        messageId: "u3",
        messageUsage: [{ messageId: "rawa3", inputTokens: 313 }],
      },
    ]);
    expect(restored[2]).not.toHaveProperty("turnUsage");
    backfillMessageUsage(f.scope, restored, [old]);
    await retryUsage();
    expect(f.records).toMatchObject([
      {
        turn: "message:u2",
        total: 27,
        cumulativeTotal: null,
        startedAt: 100,
        endedAt: 200,
      },
    ]);
    replay.setState({ items: restored });
    await replay.getState().flushSessionLog();
    const restarted = createSessionStore();
    await restarted.getState().setSessionLogTarget(key);
    await restarted.getState().restoreSessionLog(key);
    const cached = restarted
      .getState()
      .items.filter((item) => item.kind === "user");
    expect(cached).toHaveLength(3);
    const acp = users
      .slice()
      .reverse()
      .map((item) => ({ ...item, messageUsage: undefined }));
    const returned = restoreStoppedTurns(acp, cached);
    expect(returned).toEqual(restored.slice().reverse());
    const withoutUserId = restoreStoppedTurns(
      [
        { kind: "user", id: "u", text: "重复", createdAt: "" },
        {
          kind: "assistant",
          id: "a",
          messageId: "rawa2",
          text: "相同答复",
          isStreaming: false,
          createdAt: "",
        },
      ],
      cached,
    );
    expect(withoutUserId[0]).toMatchObject({
      messageId: "u2",
      messageUsage: [{ totalTokens: 27 }],
    });
    const different = restoreStoppedTurns(
      [{ ...users[1]!, messageId: "other", messageUsage: undefined }],
      [cached[1]!],
    );
    expect(different[0]).not.toMatchObject({
      messageUsage: cached[1]?.messageUsage,
    });
    backfillMessageUsage(f.scope, returned, cached);
    await retryUsage();
    expect(f.records).toHaveLength(1);
    await replay.getState().setSessionLogTarget(null);
    replay.getState().clear();
    restarted.getState().clear();
  } finally {
    await f.close();
  }
});

it("#747 七条不完整记录能逐条查看，真实零值保留，整轮与命中率不补算", () => {
  const samples = Array.from({ length: 7 }, (_, i) => ({
    scope: "message" as const,
    messageId: "id" + i,
    inputTokens: i,
    modelId: "openai/GLM-5.3-CodeAgent",
  }));
  render(<TurnUsageBadge usage={{ samples }} />);
  const button = screen.getByRole("button");
  fireEvent.mouseEnter(button);
  expect(screen.getByText(/已收到 7 条用量记录/)).toBeInTheDocument();
  expect(button).toHaveTextContent("用量 待核实");
  const before = screen.getByRole("tooltip").textContent;
  fireEvent.click(button);
  expect(screen.getByText("GLM-5.3-CodeAgent")).toBeInTheDocument();
  expect(screen.queryByText("openai/GLM-5.3-CodeAgent")).toBeNull();
  expect(screen.getByRole("tooltip")).toHaveTextContent("缓存命中率待核实");
  expect(screen.getByRole("tooltip").textContent).toBe(before);
  for (let i = 6; i >= 0; i--)
    expect(screen.getByRole("tooltip")).toHaveTextContent("输入" + i + " tok");
  expect(button).not.toHaveTextContent("21 tok");
});

it("有整轮记录时优先按本轮总量计算，点击不改变分母", () => {
  render(
    <TurnUsageBadge
      usage={{
        samples: [
          {
            scope: "turn",
            messageId: "turn",
            totalTokens: 27,
            inputTokens: 24,
            outputTokens: 3,
            cachedReadTokens: 6,
          },
          { scope: "message", messageId: "a", inputTokens: 14 },
        ],
      }}
    />,
  );
  const button = screen.getByRole("button", { name: "用量 27 tok" });
  fireEvent.focus(button);
  const card = screen.getByRole("tooltip");
  expect(card).toHaveTextContent("本轮用量27 tok");
  expect(card).toHaveTextContent("缓存命中率22.2%");
  expect(card).toHaveTextContent("输入24 tok");
  fireEvent.click(button);
  expect(card).not.toHaveTextContent("输入14 tok");
  expect(card).toHaveTextContent("本轮用量27 tok");
});

it("#748 · 真实四分项去重汇成每轮及会话，悬停和点击的总量与命中率相同", async () => {
  const f = await fixture();
  try {
    const tokens = {
      input_tokens: 195,
      output_tokens: 9,
      cache_read_input_tokens: 17792,
      cache_creation_input_tokens: 0,
    };
    for (const count of [1, 2]) {
      const parentID = f.start();
      for (let i = 0; i < count; i++) {
        const info = {
          id: parentID + i,
          sessionID: "s",
          role: "assistant",
          parentID,
          finish: i === count - 1 ? "end_turn" : "tool-calls",
          tokens,
        };
        f.emit("message.updated", { info });
        f.emit("message.updated", { info });
      }
      await f.finish();
    }
    expect(f.records.map((row) => row.total)).toEqual([17996, 35992]);
    expect(f.status.getState().usage).toMatchObject({
      totalSessionTokens: 53988,
      totalSessionCacheHitTokens: 53376,
      totalSessionInputTokens: 585,
      totalSessionOutputTokens: 27,
    });
    render(
      <ConversationTurnView
        turn={f.turns()[1]!}
        renderItem={(item) => <span>{item.id}</span>}
      />,
    );
    const badge = screen.getByRole("button", { name: /用量/ });
    fireEvent.mouseEnter(badge);
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("本轮用量35,992 tok");
    expect(card).toHaveTextContent("缓存命中率98.9%");
    const before = card.textContent;
    fireEvent.click(badge);
    expect(card.textContent).toBe(before);
  } finally {
    await f.close();
  }
});
