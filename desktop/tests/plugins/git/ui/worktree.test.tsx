import { StrictMode } from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { WorktreePicker } from "../../../../src/plugins/project/ui/WorktreePicker.tsx";
it("远端工作树使用注册后的项目打开，不传本地绝对路径", async () => {
  const open = vi.fn();
  const execute = vi
    .fn()
    .mockResolvedValueOnce({
      treeProjects: { "/repo/topic": "//aaw-remote/linked/repo/topic" },
      text: "worktree /repo/topic\0branch refs/heads/topic\0\0",
    })
    .mockResolvedValueOnce({ text: "//aaw-remote/linked/repo/topic" });
  const ui = render(
    <WorktreePicker
      remote
      sessions={{
        "//aaw-remote/linked/repo/topic": [
          { id: "1", title: "当前主机", updatedAt: null },
        ],
        "//aaw-remote/other/repo/topic": [
          { id: "2", title: "其他主机", updatedAt: null },
        ],
      }}
      open={open}
      query={() => ({
        execute,
        refresh: () => Promise.resolve(),
        getSnapshot: () => ({ loading: false }),
        subscribe: () => () => {},
        invalidate: () => {},
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button",{name:"工作树"}));
  const topic = await screen.findByText("topic · /repo/topic");
  expect(screen.getByLabelText(/初始化脚本/)).toBeTruthy();
  expect(screen.getByText(/当前主机/)).toBeTruthy();
  expect(screen.queryByText(/其他主机/)).toBeNull();
  fireEvent.click(topic);
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("//aaw-remote/linked/repo/topic"),
  );
  ui.unmount();
});
it("只在选择工作树后打开会话，路径可含空格", async () => {
  const open = vi.fn();
  const execute = vi.fn(() =>
    Promise.resolve({
      text: "worktree D:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree D:/my tree\0HEAD abc\0branch refs/heads/topic\0\0",
      head: "",
      token: "",
      remoteOid: "",
    }),
  );
  render(
    <WorktreePicker
      query={() => ({
        execute,
        refresh: async () => {},
        getSnapshot: () => ({ loading: false }),
        subscribe: () => () => {},
        invalidate: () => {},
      })}
      open={open}
    />,
  );
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "工作树" }));
  const row = await screen.findByText(/topic · D:/);
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(row);
  expect(open).toHaveBeenCalledWith("D:/my tree");
});

it("新建独立工作树后进入新目录，未授权时不执行初始化脚本", async () => {
  const open = vi.fn();
  const execute = vi.fn((a: { kind: string }) =>
    Promise.resolve({
      text: a.kind === "worktreeAdd" ? "D:/trees/feature" : "",
      head: "",
      token: "",
      remoteOid: "",
    }),
  );
  render(
    <WorktreePicker
      query={() => ({
        execute,
        refresh: async () => {},
        getSnapshot: () => ({ loading: false }),
        subscribe: () => () => {},
        invalidate: () => {},
      })}
      open={open}
    />,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "工作树" }).at(-1)!);
  fireEvent.change(await screen.findByLabelText("新分支"), {
    target: { value: "feature" },
  });
  fireEvent.click(screen.getByText("创建并打开"));
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith("D:/trees/feature"));
  expect(execute.mock.calls.map(([a]) => a.kind)).toEqual([
    "worktrees",
    "worktreeAdd",
  ]);
});
import { createProjectGitQuery } from "../../../../src/plugins/git/repository/projectQuery.ts";
it("从新会话直接打开工作树并读取分支", async () => {
  const { view } = createProjectGitQuery("D:/repo", {
    status: () =>
      Promise.resolve({
        repoRoot: "D:/repo",
        branch: "main",
        watchPaths: [],
        changes: [],
      }),
    watch: vi.fn(),
    action: () =>
      Promise.resolve({
        text: "worktree D:/repo\0branch refs/heads/main\0\0",
        head: "",
        token: "",
        remoteOid: "",
      }),
  });
  render(<WorktreePicker query={() => view} open={vi.fn()} />);
  fireEvent.click(screen.getAllByRole("button", { name: "工作树" }).at(-1)!);
  expect(screen.queryByText("信任此项目并查看工作树")).toBeNull();
  expect(await screen.findByText(/main · D:/)).toBeVisible();
});
it("管理关联会话并按需统计大小，确认时复查活动", async () => {
  let busy = false;
  const execute = vi.fn((a: { kind: string; size?: boolean }) =>
    Promise.resolve({
      text:
        a.kind === "worktrees"
          ? "worktree D:/main\0branch refs/heads/main\0\0worktree D:/topic\0branch refs/heads/topic\0\0"
          : a.size
            ? "工作区干净 · 21 B"
            : "工作区干净",
      head: "",
      remoteOid: "",
      token: "",
    }),
  );
  const query = () => ({
    execute,
    refresh: () => Promise.resolve(),
    getSnapshot: () => ({ loading: false }),
    subscribe: () => () => {},
    invalidate: () => {},
  });
  render(
    <WorktreePicker
      query={query}
      open={vi.fn()}
      busy={() => busy}
      sessions={{
        "D:/topic": [{ id: "1", title: "编译任务", updatedAt: "2026-01-01" }],
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button",{name:"工作树"}));
  await screen.findByText(/编译任务/);
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getAllByText("统计大小")[1]!);
  await screen.findByText(/21 B/);
  fireEvent.click(screen.getByText("移除工作树"));
  busy = true;
  fireEvent.click(screen.getByText("确认移除"));
  await screen.findByText(/运行中/);
  expect(execute.mock.calls.some(([a]) => a.kind === "worktreeRemove")).toBe(
    false,
  );
});
import { createGitService } from "../../../../src/plugins/git/repository/git.ts";
it("按项目记住工作树根目录和脚本路径，不存授权", () => {
  const values = new Map<string, string>();
  const create = () =>
    createGitService(
      { status: vi.fn(), diff: vi.fn(), watch: vi.fn() },
      {
        getItem: (k) => values.get(k) ?? null,
        setItem: (k, v) => {
          values.set(k, v);
        },
      },
    );
  const a = create();
  a.query("D:/a").saveTreeSettings!({ root: "D:/trees", script: "setup.sh" });
  a.dispose();
  const b = create();
  expect(b.query("D:/a").treeSettings?.()).toEqual({
    root: "D:/trees",
    script: "setup.sh",
  });
  expect(b.query("D:/b").treeSettings?.()).toEqual({ root: "", script: "" });
  b.dispose();
});
it("创建工作树后展示脚本内容，必须本次授权才能执行并打开", async () => {
  const open = vi.fn();
  const execute = vi.fn((a: { kind: string; token?: string }) =>
    Promise.resolve({
      text:
        a.kind === "worktreeAdd"
          ? "D:/topic"
          : a.kind === "worktreeSetup"
            ? "npm ci"
            : "",
      token: "approved",
      head: "",
      remoteOid: "",
    }),
  );
  const query = () => ({
    execute,
    treeSettings: () => ({ root: "D:/trees", script: "setup.sh" }),
    refresh: () => Promise.resolve(),
    getSnapshot: () => ({ loading: false }),
    subscribe: () => () => {},
    invalidate: () => {},
  });
  render(<WorktreePicker query={query} open={open} />);
  fireEvent.click(screen.getByRole("button",{name:"工作树"}));
  fireEvent.change(await screen.findByLabelText("新分支"), {
    target: { value: "topic" },
  });
  fireEvent.click(screen.getByText("创建并打开"));
  await screen.findByText("npm ci");
  expect(open).not.toHaveBeenCalled();
  expect(execute.mock.calls.at(-1)?.[0].token).toBe("");
  fireEvent.click(screen.getByText("授权执行一次"));
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith("D:/topic"));
  expect(execute.mock.calls.at(-1)?.[0].token).toBe("approved");
});

it("开发模式嵌入工作树只发起一次读取，刷新后允许再次读取", async () => {
  const execute = vi.fn()
    .mockResolvedValueOnce({ text: "worktree D:/repo\0branch refs/heads/main\0\0" })
    .mockResolvedValueOnce({ text: "worktree D:/topic\0branch refs/heads/topic\0\0" });
  const view = {
    execute,
    refresh: async () => {},
    getSnapshot: () => ({ loading: false }),
    subscribe: () => () => {},
    invalidate: () => {},
  };
  render(
    <StrictMode>
      <WorktreePicker embedded query={() => view} open={vi.fn()} />
    </StrictMode>,
  );
  await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  await screen.findByText("D:/repo");
  fireEvent.click(screen.getByRole("button", { name: "刷新" }));
  await screen.findByText("D:/topic");
  expect(execute).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});
