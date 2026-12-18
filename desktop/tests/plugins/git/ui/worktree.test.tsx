import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { WorktreePicker } from "../../../../src/plugins/project/ui/WorktreePicker.tsx";
it("只在选择工作树后打开会话，路径可含空格", async () => {
  const open = vi.fn();
  const execute = vi.fn(() => Promise.resolve({
    text: "worktree D:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree D:/my tree\0HEAD abc\0branch refs/heads/topic\0\0",
    head: "",
    token: "",
    remoteOid: "",
  }));
  render(
    <WorktreePicker
      query={() => ({
        execute,
        isTrusted: () => true,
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
  const execute = vi.fn((a: { kind: string }) => Promise.resolve({
    text: a.kind === "worktreeAdd" ? "D:/trees/feature" : "",
    head: "",
    token: "",
    remoteOid: "",
  }));
  render(
    <WorktreePicker
      query={() => ({
        execute,
        isTrusted: () => true,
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
it("从新会话独立打开时可授权并读取分支", async () => {
  const { view } = createProjectGitQuery("D:/repo", {
    status: () => Promise.resolve({
      repoRoot: "D:/repo",
      branch: "main",
      watchPaths: [],
      changes: [],
    }),
    watch: vi.fn(),
    action: () => Promise.resolve({
      text: "worktree D:/repo\0branch refs/heads/main\0\0",
      head: "",
      token: "",
      remoteOid: "",
    }),
  });
  render(<WorktreePicker query={() => view} open={vi.fn()} />);
  fireEvent.click(screen.getAllByRole("button", { name: "工作树" }).at(-1)!);
  fireEvent.click(await screen.findByText("信任此项目并查看工作树"));
  expect(await screen.findByText(/main · D:/)).toBeVisible();
});
