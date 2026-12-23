import { beforeEach, expect, it, vi } from "vitest";
import {
  browser,
  projectIndexes,
  projectFactory,
  bindRuntimeServices,
  deleteArchivedSession,
  openRealWorkspace,
} from "../../../helpers/projectCoordinatorFixture.ts";
import type { AgentsService } from "../../../../src/plugins/agents/service.ts";
import type { AcpProtocolResources } from "../../../../src/plugins/acpRuntime/types.ts";
import type { SessionRuntime } from "../../../../src/plugins/project/conversation/SessionRuntime.ts";
import { createSessionStore } from "../../../../src/plugins/project/conversation/sessionStore.ts";
import { createApprovalStore } from "../../../../src/plugins/project/interactions/approvalStore.ts";
import {
  createSessionDeletions,
  deletionKey,
} from "../../../../src/plugins/project/sessions/sessionDeletion.ts";
import { webviewStorage } from "../../../../src/plugins/host/storage/storage.ts";

const agentKey = JSON.stringify([
  "codeagent",
  { command: ["fake-codeagent", "acp"], cwd: null, extraEnv: {} },
]);
let sequence = 0;
let target: { workspacePath: string; sessionId: string; agentKey: string };
const nativeDelete = vi.fn<NonNullable<AgentsService["deleteSession"]>>();
beforeEach(() => {
  localStorage.clear();
  nativeDelete.mockReset().mockResolvedValue(undefined);
  target = {
    workspacePath: "D:/Repo",
    sessionId: `test-${++sequence}`,
    agentKey,
  };
  projectIndexes.deletions.store.setState({ entries: {}, batch: undefined });
  projectIndexes.archive.setState({
    archivedSessions: new Set(),
    metadata: {},
    notice: null,
  });
  projectIndexes.catalog.store.setState({
    agentKey,
    sessionsByPath: {},
    statusByPath: {},
  });
  for (const runtime of projectFactory.sessions())
    projectFactory.removeSession(runtime);
  bindRuntimeServices(
    {} as AcpProtocolResources,
    {
      canDeleteSession: () => true,
      deleteSession: nativeDelete,
      selectionKey: () => agentKey,
    } as unknown as AgentsService,
  );
  void projectIndexes.archive
    .getState()
    .archiveSession(target.workspacePath, target.sessionId, agentKey);
});

it("processes a fixed batch sequentially, retaining precheck failures for retry", async () => {
  const owned = { ...target, sessionId: "owned" };
  const last = { ...target, workspacePath: "D:/Other", sessionId: "last" };
  const late = { ...target, sessionId: "late" };
  const archive = projectIndexes.archive.getState().archiveSession;
  for (const item of [owned, last])
    void archive(item.workspacePath, item.sessionId, agentKey);
  const groups = projectIndexes.groups.register();
  groups.publish(owned.workspacePath, [
    {
      id: "owner",
      title: "定时任务",
      status: "idle",
      members: [{ sessionId: owned.sessionId, title: "会话" }],
    },
  ]);
  let finish!: () => void;
  nativeDelete.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const queue = [target, owned, last];
  const cleanup = vi.fn(async () => {});
  const deleting = projectIndexes.deletions.runBatch(
    agentKey,
    queue,
    (item) => deleteArchivedSession(item, cleanup),
    () => true,
  );
  await vi.waitFor(() => expect(nativeDelete).toHaveBeenCalledOnce());
  expect(projectIndexes.deletions.store.getState().batch?.isRunning).toBe(true);
  void archive(late.workspacePath, late.sessionId, agentKey);
  queue.push(late);
  finish();
  await deleting;
  const status = projectIndexes.deletions.store.getState().batch;
  expect(status).toMatchObject({ isRunning: false, succeeded: 2 });
  expect(status?.failed[deletionKey(owned)]).toContain("自动任务或工作流拥有");
  expect(nativeDelete.mock.calls.map((call) => call[2])).toEqual([
    target.sessionId,
    last.sessionId,
  ]);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(projectIndexes.archive.getState().archivedSessions.size).toBe(2);
  groups.dispose();
  await deleteArchivedSession(owned, cleanup);
  expect(nativeDelete).toHaveBeenLastCalledWith(
    agentKey,
    owned.workspacePath,
    owned.sessionId,
  );
});

it("leaves untouched batch entries out of the persisted recovery log", async () => {
  const later = { ...target, sessionId: "later" };
  void projectIndexes.archive
    .getState()
    .archiveSession(later.workspacePath, later.sessionId, agentKey);
  let isOpen = true;
  const task = projectIndexes.deletions.runBatch(
    agentKey,
    [target, later],
    async (item) => {
      await projectIndexes.deletions.save({ ...item, phase: "source" });
      isOpen = false;
    },
    () => isOpen,
  );
  await task;
  const restored = createSessionDeletions(webviewStorage).store.getState();
  expect(restored.entries[deletionKey(target)]?.phase).toBe("source");
  expect(restored.entries[deletionKey(later)]).toBeUndefined();
  expect(restored.batch).toBeUndefined();
  expect(projectIndexes.archive.getState().archivedSessions.size).toBe(2);
});

it("coalesces deletion and persists a tombstone that rejects reopening and late catalog fills", async () => {
  let finish!: () => void;
  nativeDelete.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  const cleanup = vi.fn(async () => {});
  const task = deleteArchivedSession(target, cleanup);
  expect(deleteArchivedSession(target, cleanup)).toBe(task);
  await vi.waitFor(() => expect(nativeDelete).toHaveBeenCalledOnce());
  await expect(
    openRealWorkspace(target.workspacePath, { sessionId: target.sessionId }),
  ).rejects.toThrow("删除");
  finish();
  await task;
  expect(cleanup).toHaveBeenCalledOnce();
  expect(projectIndexes.archive.getState().archivedSessions.size).toBe(0);
  const restored = createSessionDeletions(webviewStorage);
  expect(restored.blocked(target)).toBe(true);
  expect(restored.store.getState().entries[deletionKey(target)]?.phase).toBe(
    "done",
  );
  projectIndexes.catalog.updateCatalog(agentKey, target, [
    { id: target.sessionId, title: "stale", updatedAt: null },
  ]);
  expect(
    projectIndexes.catalog.store.getState().sessionsByPath[
      target.workspacePath
    ],
  ).toEqual([]);
});

it("retries local cleanup without repeating an already completed source deletion", async () => {
  const cleanup = vi
    .fn()
    .mockRejectedValueOnce(new Error("disk unavailable"))
    .mockResolvedValue(undefined);
  await expect(deleteArchivedSession(target, cleanup)).rejects.toThrow(
    "disk unavailable",
  );
  expect(
    projectIndexes.deletions.store.getState().entries[deletionKey(target)]
      ?.phase,
  ).toBe("local");
  expect(projectIndexes.archive.getState().archivedSessions.size).toBe(1);
  await deleteArchivedSession(target, cleanup);
  expect(nativeDelete).toHaveBeenCalledOnce();
  expect(cleanup).toHaveBeenCalledTimes(2);
});

it("retries only local cleanup when deleting the target browser snapshot fails", async () => {
  const forgot = vi
    .spyOn(browser, "forgetRestore")
    .mockRejectedValueOnce(new Error("浏览器恢复存储不可用"))
    .mockResolvedValue(undefined);
  const other = { ...target, workspacePath: "D:/Other" };
  const clean = () => Promise.resolve();
  void projectIndexes.archive
    .getState()
    .archiveSession(other.workspacePath, other.sessionId, other.agentKey);
  try {
    await expect(deleteArchivedSession(target, clean)).rejects.toThrow(
      "浏览器恢复存储不可用",
    );
    expect(
      projectIndexes.deletions.store.getState().entries[deletionKey(target)]
        ?.phase,
    ).toBe("local");
    await deleteArchivedSession(target, clean);
    expect(nativeDelete).toHaveBeenCalledOnce();
    const scope = {
      workspaceId: target.workspacePath,
      sessionId: target.sessionId,
    };
    expect(forgot.mock.calls).toEqual([[scope], [scope]]);
    expect(projectIndexes.archive.getState().archivedSessions.size).toBe(1);
    expect(
      projectIndexes.deletions.store.getState().entries[deletionKey(other)],
    ).toBeUndefined();
  } finally {
    forgot.mockRestore();
  }
});

it.each([true, false])(
  "删除会话只清理对应项目的浏览器授权（同一项目 %s）",
  async (owned) => {
    const catalog = vi.spyOn(browser, "dataCatalog").mockResolvedValue([
      {
        workspaceId: owned ? target.workspacePath : "D:/Other",
        sessionId: target.sessionId,
        partitionId: "fixture",
        directory: "",
        lifecycle: "active",
        activeTabCount: 0,
        occupancy: { bytes: null, status: "unknown", reason: null },
      },
    ]);
    const clear = vi
      .spyOn(browser, "clearSessionData")
      .mockResolvedValue("completed");
    try {
      await deleteArchivedSession(target, () => Promise.resolve());
      expect(clear.mock.calls).toEqual(owned ? [[target.sessionId]] : []);
    } finally {
      clear.mockRestore();
      catalog.mockRestore();
    }
  },
);

it("refuses sessions owned by another executor", async () => {
  projectIndexes.catalog.excludeSessions([target]);
  await expect(deleteArchivedSession(target, async () => {})).rejects.toThrow(
    "拥有",
  );
  expect(nativeDelete).not.toHaveBeenCalled();
});

it("refuses a running archived runtime and closes an idle one before touching history", async () => {
  const store = createSessionStore(agentKey);
  store.setState({ activeSessionId: target.sessionId, isAgentRunning: true });
  const close = vi.fn((options: { onClosing?: () => void }) => {
    options.onClosing?.();
    return Promise.resolve();
  });
  const runtime = {
    workspacePath: target.workspacePath,
    agentKey,
    session: { sessionId: target.sessionId },
    adapter: { id: "codeagent" },
    store,
    approval: createApprovalStore(),
    close,
  } as unknown as SessionRuntime;
  projectFactory.addSession(runtime);
  await expect(deleteArchivedSession(target, async () => {})).rejects.toThrow(
    "运行任务",
  );
  expect(close).not.toHaveBeenCalled();
  store.setState({ isAgentRunning: false });
  nativeDelete.mockImplementation(() => {
    expect(close).toHaveBeenCalledOnce();
    return Promise.resolve();
  });
  await deleteArchivedSession(target, async () => {});
});

it("keeps aliases of the same CodeAgent data blocked while preserving other agents", async () => {
  await deleteArchivedSession(target, async () => {});
  const alias = JSON.stringify([
    "codeagent",
    { command: ["other-codeagent", "acp"], cwd: null, extraEnv: {} },
  ]);
  expect(projectIndexes.deletions.blocked({ ...target, agentKey: alias })).toBe(
    true,
  );
  expect(
    projectIndexes.deletions.blocked({ ...target, agentKey: "other-agent" }),
  ).toBe(false);
});

it("retains archive and error status after source deletion fails", async () => {
  nativeDelete.mockRejectedValueOnce(new Error("source is locked"));
  const cleanup = vi.fn(async () => {});
  await expect(deleteArchivedSession(target, cleanup)).rejects.toThrow(
    "source is locked",
  );
  expect(cleanup).not.toHaveBeenCalled();
  expect(
    projectIndexes.deletions.store.getState().entries[deletionKey(target)]
      ?.error,
  ).toBe("source is locked");
  void projectIndexes.archive
    .getState()
    .unarchiveSession(target.workspacePath, target.sessionId, agentKey);
  expect(projectIndexes.archive.getState().archivedSessions.size).toBe(1);
});
it("does not invoke the native deletion when its journal cannot be saved", async () => {
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("storage unavailable");
    });
  try {
    await expect(
      deleteArchivedSession(target, () => Promise.resolve()),
    ).rejects.toThrow("storage unavailable");
    expect(nativeDelete).not.toHaveBeenCalled();
    expect(projectIndexes.archive.getState().archivedSessions.size).toBe(1);
  } finally {
    write.mockRestore();
  }
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
it("归档再删除会话后保留关联工作树和用户草稿", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aaw-session-tree-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
      });
    git("init", "-b", "main");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.org",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    const workspacePath = join(dir, "linked");
    git("worktree", "add", "-b", "topic", workspacePath);
    const file = join(workspacePath, "draft.txt");
    writeFileSync(file, "keep");
    const item = { ...target, workspacePath, sessionId: "linked-session" };
    await projectIndexes.archive
      .getState()
      .archiveSession(workspacePath, item.sessionId, agentKey);
    expect(readFileSync(file, "utf8")).toBe("keep");
    await deleteArchivedSession(item, () => Promise.resolve());
    expect(git("worktree", "list", "--porcelain")).toContain(
      "branch refs/heads/topic",
    );
    expect(readFileSync(file, "utf8")).toBe("keep");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
