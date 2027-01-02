import "../../helpers/workbenchOwner.ts";
import { afterEach, expect, it, vi } from "vitest";
import { mutableProjectForeground } from "../../helpers/foreground.ts";
import { startSdkRuntime } from "../../helpers/sdkRuntime.ts";
import { sdkMessagePage, mergedReply } from "../../helpers/sdkMessagePage.ts";
import {
  draftScopeKey,
  readDraft,
  writeDraft,
} from "../../../src/plugins/project/composer/draftStore.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const directory = "D:/sdk-forks";
const root = { directory, id: "parent", title: "原聊天" };
const branch = {
  directory,
  parentID: root.id,
  id: "branch",
  title: "相同标题",
};
const task = { ...branch, id: "task" };

async function start(
  mode:
    "normal" | "unknown" | "failedLoad" | "restart" | "discover" | "rejected",
) {
  const { runtime, request } = startSdkRuntime("sdk");
  const original = request.getMockImplementation()!;
  const children = [branch, task];
  const history = new Map([[root.id, 3]]);
  const hasReview = mode === "restart" || mode === "discover";
  request.mockImplementation((method, params) => {
    const sessionID = String(params.sessionID);
    if (method === "session.list")
      return Promise.resolve(
        mode === "discover" ? [root, ...children] : [root],
      );
    if (method === "session.children")
      return Promise.resolve(hasReview ? children : []);
    if (method === "session.fork") {
      if (mode === "rejected") throw new Error("SDK_REJECTED 请求被拒绝");
      if (mode === "unknown") throw new Error("SDK_UNKNOWN 回执丢失");
      const { messageID } = params;
      const id = messageID ? "first" : branch.id;
      history.set(id, messageID === "answer-1" ? 1 : 3);
      return Promise.resolve({ ...branch, id });
    }
    if (method === "session.get")
      return Promise.resolve(
        sessionID === root.id ? root : { ...branch, id: sessionID },
      );
    if (method === "session.messages") {
      if (mode === "failedLoad" && sessionID === branch.id)
        return Promise.reject(new Error("读取失败"));
      const rounds = Array.from(
        { length: history.get(sessionID) ?? 1 },
        (_, n) => {
          const answer = mergedReply(
            sessionID,
            "answer-" + (n + 1),
            "答复" + (n + 1),
          );
          answer.parts[1]!.messageID = "raw-text-" + n;
          return [
            {
              info: { id: "user-" + n, sessionID, role: "user" },
              parts: [{ id: "u-" + n, type: "text", text: "问题" }],
            },
            answer,
          ];
        },
      );
      return Promise.resolve(sdkMessagePage(rounds.flat()));
    }
    return original(method, params);
  });
  const { project } = await runtime.ready;
  const { sessions } = project;
  project.projects.registerProject(directory);
  await sessions.preloadSessionList(directory, true);
  const target = {
    agentKey: sessions.catalog.getState().agentKey!,
    sessionId: root.id,
    workspacePath: directory,
  };
  const entries = () =>
    Object.values(sessions.catalog.getState().sessionsByPath).flat();
  const parent = () => entries().find((entry) => entry.id === root.id)!;
  const state = () => mutableProjectForeground(project).session.getState();
  const answers = () =>
    state().items.filter((item) => item.kind === "assistant");
  const sent = (method: string) =>
    request.mock.calls
      .filter(([name]) => name === method)
      .map(([, params]) => params);
  const fork = (replyId?: string) =>
    sessions.forkSession!(target, root.title, replyId);
  return {
    sessions,
    target,
    entries,
    parent,
    state,
    answers,
    sent,
    fork,
    close: () => runtime.shutdown(),
  };
}

it("V18 首条合并回复和末尾各创建一个独立会话，保留来源与草稿", async () => {
  const f = await start("normal");
  try {
    await f.sessions.openSession(directory, { sessionId: root.id });
    const draft = draftScopeKey(directory, root.id, f.target.agentKey);
    writeDraft(draft, "未发送内容");
    expect(f.answers()).toHaveLength(3);
    await expect(f.fork("missing")).rejects.toThrow("分支位置");
    await f.fork(f.answers()[0]!.id);
    expect(f.state().activeSessionId).toBe("first");
    expect(f.answers().map((a) => a.text)).toEqual(["答复1"]);
    expect(f.state().sendPrompt("从第一条继续")).toBe(true);
    await vi.waitFor(() =>
      expect(f.sent("session.promptAsync")).toHaveLength(1),
    );
    await f.fork();
    expect(f.state().activeSessionId).toBe(branch.id);
    expect(f.answers()).toHaveLength(3);
    expect(f.state().sendPrompt("从末尾继续")).toBe(true);
    await vi.waitFor(() =>
      expect(f.sent("session.promptAsync")).toHaveLength(2),
    );
    expect(f.sent("session.promptAsync").map((item) => item.sessionID)).toEqual(
      ["first", branch.id],
    );
    expect(f.sent("session.fork").map((item) => item.messageID)).toEqual([
      "answer-1",
      undefined,
    ]);
    await f.sessions.openSessionFromEntry(directory, root.id);
    expect(f.state().activeSessionId).toBe(root.id);
    expect(f.answers()).toHaveLength(3);
    expect(readDraft(draft)).toBe("未发送内容");
  } finally {
    await f.close();
  }
  const restarted = await start("normal");
  try {
    expect(restarted.entries().map(({ id }) => id)).toEqual(
      expect.arrayContaining([root.id, "first", branch.id]),
    );
  } finally {
    await restarted.close();
  }
});

it("V19 空索引发现子会话，打开核对后仅将用户确认的分支提升为独立入口", async () => {
  const f = await start("discover");
  try {
    expect(f.entries().map(({ id }) => id)).toEqual([root.id]);
    expect(f.parent().children?.map(({ id }) => id)).toEqual([
      branch.id,
      task.id,
    ]);
    await f.sessions.openSessionFromEntry(directory, branch.id);
    expect(f.state().activeSessionId).toBe(branch.id);
    expect(f.entries().map(({ id }) => id)).toEqual([root.id]);
    await f.sessions.reviewFork!(f.target, branch.id);
    expect(
      f
        .entries()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([branch.id, root.id]);
    expect(f.parent().children?.map(({ id }) => id)).toEqual([task.id]);
  } finally {
    await f.close();
  }
});

it("V18 新 ID 若命中已发现但未打开的子会话，不能覆盖标题或自动提升为分支", async () => {
  const f = await start("discover");
  try {
    await expect(f.fork()).rejects.toThrow("分支结果未知");
    expect(f.sent("session.get")).toHaveLength(0);
    expect(f.entries().map(({ id }) => id)).toEqual([root.id]);
    expect(f.parent().pendingFork).toEqual({});
  } finally {
    await f.close();
  }
});

it("V20 明确拒绝释放待核对记录，再次手动创建仍可派发", async () => {
  const f = await start("rejected");
  try {
    await expect(f.fork()).rejects.toThrow("请求被拒绝");
    expect(f.parent().pendingFork).toBeUndefined();
    await expect(f.fork()).rejects.toThrow("请求被拒绝");
    expect(f.sent("session.fork")).toHaveLength(2);
  } finally {
    await f.close();
  }
});

it.each(["unknown", "failedLoad"] as const)(
  "V20 %s 在重启后仍保留核对入口，不再创建",
  async (mode) => {
    const f = await start(mode);
    try {
      await expect(f.fork()).rejects.toThrow(
        mode === "unknown" ? "分支结果未知" : "分支已创建",
      );
      expect(f.sent("session.fork")).toHaveLength(1);
    } finally {
      await f.close();
    }
    const next = await start("restart");
    try {
      await expect(next.fork()).rejects.toThrow(
        mode === "unknown" ? "分支结果未知" : "分支已创建",
      );
      if (mode === "unknown") {
        expect(next.parent().children?.map(({ id }) => id)).toEqual([
          branch.id,
          task.id,
        ]);
        expect(next.parent().pendingFork).toEqual({});
        await next.sessions.openSessionFromEntry(directory, task.id);
        expect(next.parent().pendingFork).toEqual({});
        expect(next.entries().map(({ id }) => id)).toEqual([root.id]);
      } else {
        expect(next.parent().pendingFork).toEqual({ sessionId: branch.id });
      }
      await next.sessions.openSessionFromEntry(directory, branch.id);
      expect(next.state().activeSessionId).toBe(branch.id);
      if (mode === "unknown")
        await next.sessions.reviewFork!(next.target, branch.id);
      expect(next.parent().pendingFork).toBeUndefined();
      expect(next.sent("session.fork")).toHaveLength(0);
      expect(next.sent("session.create")).toHaveLength(0);
    } finally {
      await next.close();
    }
  },
);
