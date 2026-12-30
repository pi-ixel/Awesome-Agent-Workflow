import { expect, it, vi } from "vitest";
import type { RuntimeSessionOptions } from "../../../src/plugins/agentRuntime/types.ts";
import { SdkSession } from "../../../src/plugins/codeagentSdk/sessions/session.ts";
import { mergedReply, sdkMessagePage } from "../../helpers/sdkMessagePage.ts";

const directory = "D:/example";
const root = { id: "parent", directory, workspaceID: "work" };
const fork = { ...root, id: "branch", parentID: root.id };
const child = { ...fork, id: "task", title: "相同标题" };
const first = mergedReply(root.id, "merged-first", "相同正文");
first.parts[1]!.messageID = "raw-text";
const answers = [
  first,
  mergedReply(root.id, "second", "相同正文"),
  mergedReply(root.id, "third", "相同正文"),
];
function setup(
  responses: Record<string, unknown> = {},
  options: RuntimeSessionOptions = {},
) {
  const results: Record<string, unknown> = {
    "session.list": [root],
    "session.get": root,
    "session.fork": fork,
    "session.messages": sdkMessagePage(answers),
    "session.status": {},
    ...responses,
  };
  const request = vi.fn((method: string, args: Record<string, unknown>) => {
    if (method === "session.messages") expect(args.sessionID).toBe(root.id);
    return Promise.resolve(results[method] ?? []);
  });
  const subscribe = vi.fn(() => Promise.resolve(() => {}));
  const session = new SdkSession({ request, subscribe }, options);
  const sent = (method: string) =>
    request.mock.calls
      .filter(([name]) => method === name)
      .map(([, args]) => args);
  return { session, sent, subscribe };
}

it("V18 以来源片段定位合并回复的稳定游标，相同正文的后续回复不改变位置", async () => {
  const { session, sent } = setup();
  await session.forkSession(root.id, directory, { cursorId: "raw-text" });
  expect(sent("session.fork")).toEqual([
    { directory, sessionID: root.id, messageID: "merged-first" },
  ]);
  await session.closeSession();
  const tail = setup();
  await tail.session.forkSession(root.id, directory);
  expect(tail.sent("session.fork")).toEqual([
    { directory, sessionID: root.id },
  ]);
  expect(tail.sent("session.messages")).toEqual([]);
  await tail.session.closeSession();
});

it.each(["missing", "", "raw-merged-first", "incomplete", "failed"])(
  "V18 游标 %s 不能定位已完成主回复，派发前停止",
  async (cursorId) => {
    const { session, sent } = setup({
      "session.messages": sdkMessagePage([
        ...answers,
        {
          info: { id: "incomplete", sessionID: root.id, role: "assistant" },
          parts: [],
        },
        { info: { ...first.info, id: "failed", error: {} }, parts: [] },
      ]),
    });
    const beforeDispatch = vi.fn();
    await expect(
      session.forkSession(root.id, directory, { cursorId, beforeDispatch }),
    ).rejects.toThrow("分支位置");
    expect(beforeDispatch).not.toHaveBeenCalled();
    expect(sent("session.fork")).toEqual([]);
    await session.closeSession();
  },
);

it.each([
  { parentID: undefined },
  { parentID: "other" },
  { directory: "D:/other" },
  { id: root.id },
])("V18 身份不匹配的分支回执不绑定也不登记 %j", async (patch) => {
  const { session, subscribe } = setup({
    "session.fork": { ...fork, ...patch },
  });
  const onForkCreated = vi.fn();
  await expect(
    session.forkSession(root.id, directory, { onForkCreated }),
  ).rejects.toThrow("不匹配");
  expect(onForkCreated).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
});

it("V19 同目录、工作区的子会话按父 ID 去重，同名不构成分支证据", async () => {
  const { session, sent } = setup({
    "session.list": [
      child,
      root,
      child,
      { ...fork, title: "相同标题" },
      { ...child, id: "external", directory: "D:/other" },
      { ...child, id: "other-work", workspaceID: "other" },
      { ...child, id: "missing-parent", parentID: "other" },
    ],
  });
  expect((await session.listSessions(directory)).sessions).toMatchObject([
    {
      sessionId: root.id,
      children: [{ sessionId: "task" }, { sessionId: "branch" }],
    },
  ]);
  expect(sent("session.list")).toMatchObject([{ roots: false }]);
  expect(sent("session.children")).toEqual([]);
});

it("V20 只为待核对父会话补读子项，根列表缺项不吞掉候选", async () => {
  const { session, sent } = setup(
    {
      "session.children": [
        fork,
        child,
        child,
        { ...fork, id: "wrong", parentID: "other" },
      ],
    },
    { reviewChildren: [root.id] },
  );
  expect((await session.listSessions(directory)).sessions).toMatchObject([
    {
      sessionId: root.id,
      children: [{ sessionId: "branch" }, { sessionId: "task" }],
    },
  ]);
  expect(sent("session.children")).toEqual([{ sessionID: root.id, directory }]);
  expect(sent("session.fork")).toEqual([]);
});

it("V20 身份核验成功后先保留新 ID，绑定失败不会丢失回执", async () => {
  const { session, subscribe, sent } = setup();
  const onForkCreated = vi.fn();
  subscribe.mockRejectedValueOnce(new Error("连接失败"));
  await expect(
    session.forkSession(root.id, directory, { onForkCreated }),
  ).rejects.toThrow();
  expect(onForkCreated).toHaveBeenCalledExactlyOnceWith(fork.id);
  expect(onForkCreated).toHaveBeenCalledBefore(subscribe);
  expect(sent("session.fork")).toHaveLength(1);
});

it("V19 两份列表的父 ID 冲突时不猜测归属，不从一侧覆盖另一侧", async () => {
  const sibling = { ...root, id: "other-parent" };
  const { session } = setup(
    {
      "session.list": [root, sibling, child],
      "session.children": [{ ...child, parentID: sibling.id }],
    },
    { reviewChildren: [sibling.id] },
  );
  const { sessions } = await session.listSessions(directory);
  expect(sessions.flatMap((entry) => entry.children ?? [])).toEqual([]);
  expect(session.historyIncomplete).toBe(true);
});

it("V19 按 ID 打开时重新核对父会话，拒绝归属已改变的候选", async () => {
  const { session, subscribe } = setup(
    { "session.get": { ...child, parentID: "other" } },
    { expectedParentId: root.id },
  );
  await expect(session.loadSession(child.id, directory)).rejects.toThrow(
    "父会话",
  );
  expect(subscribe).not.toHaveBeenCalled();
});
