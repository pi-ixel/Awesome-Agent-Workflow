import type { GitSnapshot } from "../../../src/plugins/host/types.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectGitQuery } from "../../../src/plugins/git/repository/projectQuery.ts";

const data: GitSnapshot = {
  repoRoot: "D:/repo",
  branch: "main",
  changes: [],
  watchPaths: ["D:/repo", "D:/repo/.git"],
};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe("项目 Git 共享查询", () => {
  it.each(["D:/repo", "//aaw-remote/server/repo"])(
    "%s 首次打开即可查询，默认自动获取，窗口隐藏时暂停，可手动关闭",
    async (project) => {
      vi.useFakeTimers();
      const visible = vi
        .spyOn(document, "hidden", "get")
        .mockReturnValue(false);
      const action = vi.fn().mockResolvedValue({ text: "ok" });
      const status = vi.fn().mockResolvedValue({
        ...data,
        repoRoot: project,
        watchPaths: [],
        upstream: "team/main",
      });
      const { view } = createProjectGitQuery(project, {
        status,
        watch: vi.fn(),
        action,
      });
      const release = view.subscribe(vi.fn());
      try {
        await flush();
        expect(view.autoFetch?.()).toBe(true);
        await expect(
          view.execute?.({ kind: "remotes" }),
        ).resolves.toMatchObject({
          text: "ok",
        });
        action.mockClear();
        visible.mockReturnValue(true);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(action).not.toHaveBeenCalled();
        visible.mockReturnValue(false);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(action).toHaveBeenCalledWith(project, {
          kind: "fetch",
          remote: "team",
          prune: false,
        });
        view.setAutoFetch?.(false);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(action).toHaveBeenCalledTimes(1);
      } finally {
        release();
        visible.mockRestore();
      }
    },
  );

  it("手动刷新 Promise 等待进行中的读取及排队的新一轮，不提前报告完成", async () => {
    const finishes: ((value: GitSnapshot) => void)[] = [];
    const status = vi.fn(
      () => new Promise<GitSnapshot>((resolve) => finishes.push(resolve)),
    );
    const { view: query } = createProjectGitQuery("D:/repo", {
      status,
      watch: vi.fn(),
    });
    const release = query.subscribe(vi.fn());
    await flush();
    let done = false;
    const manual = query.refresh().then(() => {
      done = true;
    });
    finishes[0]?.({ ...data, watchPaths: [] });
    await flush();
    expect(status).toHaveBeenCalledTimes(2);
    expect(done).toBe(false);
    finishes[1]?.({ ...data, branch: "fresh", watchPaths: [] });
    await manual;
    expect(query.getSnapshot().data?.branch).toBe("fresh");
    expect(done).toBe(true);
    release();
    await flush();
  });

  it("持续刷新不会延长已结束的写操作，排队的读取继续执行", async () => {
    const finishes: Array<(s: GitSnapshot) => void> = [];
    const status = vi.fn(
      () =>
        new Promise<GitSnapshot>((resolve) => {
          finishes.push(resolve);
        }),
    );
    const action = vi.fn().mockResolvedValue({ text: "ok" });
    const { view } = createProjectGitQuery("D:/repo", {
      status,
      watch: vi.fn(),
      action,
    });
    const release = view.subscribe(vi.fn());
    await flush();
    const fresh = { ...data, watchPaths: [] };
    finishes[0]!(fresh);
    await flush();
    let finished = false;
    const write = view.execute!({
      kind: "fetch",
      remote: "origin",
      prune: false,
    }).then(() => {
      finished = true;
    });
    await flush();
    const following = view.refresh();
    expect(finished).toBe(false);
    finishes[1]!(fresh);
    await flush();
    expect(finished).toBe(true);
    expect(status).toHaveBeenCalledTimes(3);
    finishes[2]!(fresh);
    await Promise.all([following, write]);
    release();
  });

  it("元数据监听降级不阻塞变更数据，注册成功后保留提示，刷新恢复后清除", async () => {
    const stop = vi.fn();
    const status = vi.fn().mockResolvedValue({
      ...data,
      watchWarning: "Git 公共目录监听受限",
    });
    const watch = vi.fn().mockResolvedValue(stop);
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const release = query.subscribe(vi.fn());
    await flush();
    expect(query.getSnapshot()).toMatchObject({
      data: { branch: "main" },
      loading: false,
      watchError: "Git 公共目录监听受限",
    });
    expect(query.getSnapshot().error).toBeUndefined();
    status.mockResolvedValue(data);
    void query.refresh();
    await flush();
    expect(query.getSnapshot().watchError).toBeUndefined();
    expect(watch).toHaveBeenCalledOnce();
    release();
    await flush();
  });

  it("原生降级和监听注册错误分别恢复，手动刷新始终可用", async () => {
    const status = vi.fn().mockResolvedValue({
      ...data,
      watchWarning: "元数据目录不可用",
    });
    const watch = vi
      .fn()
      .mockRejectedValueOnce(new Error("注册失败"))
      .mockResolvedValue(vi.fn());
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const release = query.subscribe(vi.fn());
    await flush();
    expect(query.getSnapshot().watchError).toContain("元数据目录不可用");
    expect(query.getSnapshot().watchError).toContain("注册失败");
    void query.refresh();
    await flush();
    expect(query.getSnapshot().watchError).toBe("元数据目录不可用");
    expect(query.getSnapshot().error).toBeUndefined();
    release();
    await flush();
  });

  it("两个消费者共享读取和监听，最后一位退出才释放，突发事件只刷新一次", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const stop = vi.fn();
    const status = vi.fn().mockResolvedValue(data);
    let changed: (() => void) | undefined;
    const watch = vi.fn((_paths, callback: () => void) => {
      changed = callback;
      return Promise.resolve(stop);
    });
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const first = query.subscribe(vi.fn()),
      second = query.subscribe(vi.fn());
    await flush();
    expect(status).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 30; i++) changed?.();
    await vi.advanceTimersByTimeAsync(299);
    expect(status).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(status).toHaveBeenCalledTimes(2);
    first();
    await flush();
    expect(stop).not.toHaveBeenCalled();
    second();
    await flush();
    expect(stop).toHaveBeenCalledOnce();
    changed?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(status).toHaveBeenCalledTimes(2);
  });
  it("卸载后的迟到注册被释放，旧查询不能覆盖重新进入的项目快照", async () => {
    const finishes: ((snapshot: GitSnapshot) => void)[] = [];
    const status = vi.fn(
      () => new Promise<GitSnapshot>((resolve) => finishes.push(resolve)),
    );
    let finishWatch: ((stop: () => void) => void) | undefined;
    const watch = vi.fn(
      () =>
        new Promise<() => void>((resolve) => {
          finishWatch = resolve;
        }),
    );
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const release = query.subscribe(vi.fn());
    await flush();
    release();
    await flush();
    const releaseAgain = query.subscribe(vi.fn());
    await flush();
    finishes[1]?.({ ...data, branch: "fresh" });
    await flush();
    finishes[0]?.({ ...data, branch: "old" });
    await flush();
    expect(query.getSnapshot().data?.branch).toBe("fresh");
    releaseAgain();
    await flush();
    const stop = vi.fn();
    finishWatch?.(stop);
    await flush();
    expect(stop).toHaveBeenCalledOnce();
  });
  it("刷新失败保留旧数据并标错；StrictMode重放不重复创建查询", async () => {
    const status = vi.fn().mockResolvedValue({ ...data, watchPaths: [] });
    const { view: query } = createProjectGitQuery("D:/repo", {
      status,
      watch: vi.fn(),
    });
    query.subscribe(vi.fn())();
    const release = query.subscribe(vi.fn());
    await flush();
    expect(status).toHaveBeenCalledTimes(1);
    status.mockRejectedValueOnce(new Error("Git unavailable"));
    void query.refresh();
    await flush();
    expect(query.getSnapshot()).toMatchObject({
      data: { branch: "main" },
      error: "Git unavailable",
      loading: false,
    });
    release();
    await flush();
  });
  it("监听注册失败后刷新会重试，即使监听路径没有变化", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const stop = vi.fn();
    const status = vi.fn().mockResolvedValue(data);
    const watch = vi
      .fn()
      .mockRejectedValueOnce(new Error("暂时不可用"))
      .mockResolvedValue(stop);
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const release = query.subscribe(vi.fn());
    await flush();
    expect(query.getSnapshot().watchError).toContain("暂时不可用");
    void query.refresh();
    await flush();
    expect(watch).toHaveBeenCalledTimes(2);
    expect(query.getSnapshot().watchError).toBeUndefined();
    release();
    await flush();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("注册前的错误使该代失效，迟到成功与旧错误不能破坏新监听", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const pending: {
      fail: (message: string) => void;
      finish: (stop: () => void) => void;
    }[] = [];
    const status = vi.fn().mockResolvedValue(data);
    const watch = vi.fn(
      (_paths, _changed, fail: (message: string) => void) =>
        new Promise<() => void>((finish) => pending.push({ fail, finish })),
    );
    const { view: query } = createProjectGitQuery("D:/repo", { status, watch });
    const release = query.subscribe(vi.fn());
    await flush();
    pending[0]?.fail("提前出错");
    expect(query.getSnapshot().watchError).toContain("提前出错");
    void query.refresh();
    await flush();
    expect(watch).toHaveBeenCalledTimes(2);
    const oldStop = vi.fn(),
      newStop = vi.fn();
    pending[1]?.finish(newStop);
    await flush();
    expect(query.getSnapshot().watchError).toBeUndefined();
    pending[0]?.finish(oldStop);
    await flush();
    pending[0]?.fail("迟到错误");
    expect(oldStop).toHaveBeenCalledOnce();
    expect(query.getSnapshot().watchError).toBeUndefined();
    expect(newStop).not.toHaveBeenCalled();
    pending[1]?.fail("运行时失败");
    expect(newStop).toHaveBeenCalledOnce();
    expect(query.getSnapshot().watchError).toContain("运行时失败");
    status.mockResolvedValueOnce({ ...data, watchPaths: [] });
    void query.refresh();
    await flush();
    expect(query.getSnapshot().watchError).toBeUndefined();
    release();
    await flush();
  });
});

it("历史仅按需加载，共享同页，刷新后拒绝旧页", async () => {
  const history = vi.fn().mockResolvedValue({ rows: [], more: false });
  const { view } = createProjectGitQuery("D:/repo", {
    history,
    status: vi.fn(),
    watch: vi.fn(),
  });
  expect(history).not.toHaveBeenCalled();
  const a = view.history!({});
  expect(view.history!({})).toBe(a);
  view.invalidate();
  await expect(a).rejects.toThrow("过期");
  await expect(view.history!({})).resolves.toEqual({ rows: [], more: false });
  expect(history).toHaveBeenCalledTimes(2);
});

it("行内追溯按仓库路径读取，未提交行没有提交链接", async () => {
  const hash = "a".repeat(40);
  const inspect = vi
    .fn()
    .mockResolvedValue(
      "0".repeat(40) +
        " 1 1 1\nauthor Not Committed Yet\n\tnew\n" +
        hash +
        " 1 2 1\nauthor Ming\n\told\n",
    );
  const { view } = createProjectGitQuery("D:/repo/src", {
    inspect,
    status: vi.fn().mockResolvedValue(data),
    watch: vi.fn(),
  });
  expect(inspect).not.toHaveBeenCalled();
  await expect(view.inlineBlame!("D:/repo/src/a.ts")).resolves.toEqual([
    { id: "", author: "未提交", text: "new" },
    { id: hash, author: "Ming", text: "old" },
  ]);
  expect(inspect).toHaveBeenCalledWith("D:/repo/src", {
    kind: "blame",
    hash: "",
    path: "src/a.ts",
  });
});

it("重新打开从实际状态恢复合并，中止后刷新并记录脱敏失败", async () => {
  const status = vi
    .fn()
    .mockResolvedValue({ ...data, operation: "merge", watchPaths: [] });
  const action = vi
    .fn()
    .mockRejectedValueOnce(
      new Error(
        "Authorization: Bearer secret123\nhttps://a:b@example.com/x?token=abc123",
      ),
    )
    .mockResolvedValue({ text: "aborted" });
  const { view } = createProjectGitQuery("D:/repo", {
    status,
    action,
    watch: vi.fn(),
  });
  const release = view.subscribe(vi.fn());
  await flush();
  expect(view.getSnapshot().data?.operation).toBe("merge");
  const abort = { kind: "resume", operation: "merge", step: "abort" } as const;
  await expect(view.execute!(abort)).rejects.toThrow(/已隐藏/);
  const log = view.getSnapshot().log!;
  expect(log[0]?.ok).toBe(false);
  expect(JSON.stringify(log)).not.toMatch(/secret123|a:b|abc123/);
  status.mockResolvedValue({ ...data, operation: null, watchPaths: [] });
  await view.execute!(abort);
  expect(view.getSnapshot().data?.operation).toBeNull();
  expect(view.getSnapshot().log?.[0]?.ok).toBe(true);
  release();
});

it("远程地址列表允许并发读取，不抢写锁或刷新仓库", async () => {
  const status = vi.fn().mockResolvedValue(data);
  const action = vi
    .fn()
    .mockResolvedValue({ text: "https://example.org/a.git" });
  const { view } = createProjectGitQuery("D:/repo", {
    status,
    watch: vi.fn(),
    action,
  });
  const release = view.subscribe(vi.fn());
  try {
    await flush();
    status.mockClear();
    await Promise.all(
      ["origin", "team"].map((remote) =>
        view.execute!({
          kind: "remoteAddress",
          remote,
          step: "list",
          push: false,
          url: "",
        }),
      ),
    );
    expect(action).toHaveBeenCalledTimes(2);
    expect(status).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("没有仓库的项目不会触发后台获取", async () => {
  vi.useFakeTimers();
  const visible = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const action = vi.fn();
  const { view } = createProjectGitQuery("D:/empty", {
    status: vi
      .fn()
      .mockResolvedValue({ ...data, repoRoot: null, watchPaths: [] }),
    watch: vi.fn(),
    action,
  });
  const release = view.subscribe(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(600_000);
    expect(action).not.toHaveBeenCalled();
  } finally {
    release();
    visible.mockRestore();
  }
});

it("正常监听的本地仓库短时回焦复用状态，文件事件、过期和监听失败仍核对", async () => {
  vi.useFakeTimers();
  let change!: () => void;
  let fail!: (error: string) => void;
  const status = vi.fn(() => Promise.resolve({ ...data }));
  const { view } = createProjectGitQuery("D:/repo", {
    status,
    watch: (_, notify, error) => {
      change = notify;
      fail = error;
      return Promise.resolve(() => {});
    },
  });
  const stop = view.subscribe(() => {});
  const focus = () => window.dispatchEvent(new Event("focus"));
  try {
    await flush();
    await vi.advanceTimersByTimeAsync(350);
    const current = view.getSnapshot().data;
    status.mockClear();
    focus();
    await vi.advanceTimersByTimeAsync(500);
    expect(status).not.toHaveBeenCalled();
    expect(view.getSnapshot().data).toBe(current);
    change();
    await vi.advanceTimersByTimeAsync(250);
    focus();
    await vi.advanceTimersByTimeAsync(55);
    expect(status).toHaveBeenCalledOnce();
    expect(view.getSnapshot().data).not.toBe(current);
    await vi.advanceTimersByTimeAsync(31000);
    focus();
    await vi.advanceTimersByTimeAsync(350);
    expect(status).toHaveBeenCalledTimes(2);
    fail("监听已停止");
    focus();
    await vi.advanceTimersByTimeAsync(350);
    expect(status).toHaveBeenCalledTimes(3);
  } finally {
    stop();
    await flush();
  }
});
