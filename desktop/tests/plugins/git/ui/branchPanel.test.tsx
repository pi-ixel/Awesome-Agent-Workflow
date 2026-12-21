import { afterEach, expect, it, vi } from "vitest";
import {
  render,
  screen,
  waitFor,
  within,
  cleanup,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createGitWorkbench } from "../../../helpers/gitWorkbench.tsx";
import { panelService } from "../../../../src/plugins/host/filesystem/panelService.ts";
import { GitPanel } from "../../../../src/plugins/git/ui/GitPanel.tsx";
import { BranchPanel } from "../../../../src/plugins/git/ui/BranchPanel.tsx";
import type { GitBranch } from "../../../../src/plugins/host/types.ts";
const rows: GitBranch[] = [
  {
    name: "main",
    current: true,
    remote: false,
    upstream: "origin/main",
    tracking: [2, 0],
  },
  {
    name: "topic",
    current: false,
    remote: false,
    upstream: "origin/topic",
    occupied: true,
    worktree: "/trees/topic",
  },
  { name: "origin/topic", current: false, remote: true, upstream: null },
  { name: "origin/main", current: false, remote: true, upstream: null },
  { name: "origin/new", current: false, remote: true, upstream: null },
];
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function setup() {
  const fixture = createGitWorkbench();
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  vi.spyOn(panelService, "gitStatus").mockResolvedValue({
    repoRoot: "D:/repo",
    branch: "main",
    changes: [],
    watchPaths: [],
  });
  vi.spyOn(panelService, "gitBranches").mockResolvedValue(rows);
  const history = vi
    .spyOn(panelService, "gitHistory")
    .mockResolvedValue({ rows: [], more: false });
  const execute = vi
    .spyOn(panelService, "gitAction")
    .mockResolvedValue({ text: "", token: "", head: "", remoteOid: "" });
  const query = fixture.git.query("D:/repo");
  return { history, execute, query, fixture };
}
it("远程分支的历史按完整引用筛选，不触发切换", async () => {
  const { fixture, history, execute } = setup();
  try {
    render(
      <GitPanel
        project="D:/repo"
        git={fixture.git}
        busy={() => false}
        revealRequest={{ source: "branches", revision: 1 }}
      />,
    );
    const list = await screen.findByRole("region", { name: "分支列表" });
    const buttons = await within(list).findAllByRole("button", {
      name: "历史",
    });
    await userEvent.click(buttons[1]!);
    await waitFor(() =>
      expect(history).toHaveBeenCalledWith(
        "D:/repo",
        expect.objectContaining({ branch: "refs/remotes/origin/main" }),
      ),
    );
    expect(execute).not.toHaveBeenCalled();
  } finally {
    fixture.dispose();
  }
});
it.each([false, true])(
  "工作树和远程关联打开同一目录，其他远程分支只发出切换意图，SSH=%s",
  async (remote) => {
    const { fixture, query } = setup();
    const onBranch = vi.fn(),
      openTree = vi.fn();
    const execute = vi
      .fn()
      .mockResolvedValue({ text: "ssh://server/trees/topic" });
    try {
      render(
        <BranchPanel
          query={{ ...query, execute, branches: () => Promise.resolve(rows) }}
          remote={remote}
          revision={0}
          onBranch={onBranch}
          openTree={openTree}
        />,
      );
      const open = await screen.findAllByRole("button", { name: "打开" });
      expect(open).toHaveLength(2);
      for (const button of open) await userEvent.click(button);
      await waitFor(() => expect(openTree).toHaveBeenCalledTimes(2));
      expect(openTree).toHaveBeenCalledWith(
        remote ? "ssh://server/trees/topic" : "/trees/topic",
      );
      expect(execute).toHaveBeenCalledTimes(remote ? 2 : 0);
      if (remote)
        expect(execute).toHaveBeenCalledWith({
          kind: "worktreeOpen",
          path: "/trees/topic",
        });
      expect(onBranch).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "切换" }));
      expect(onBranch).toHaveBeenCalledWith({
        mode: "switch",
        source: "remote",
        branch: "origin/new",
      });
    } finally {
      fixture.dispose();
    }
  },
);
it("新建分支只使用在选择器中选中的完整远程引用", async () => {
  const { fixture, execute } = setup();
  try {
    render(
      <GitPanel
        project="D:/repo"
        git={fixture.git}
        busy={() => false}
        revealRequest={{ source: "branches", revision: 1 }}
      />,
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "新建分支" }),
    );
    await userEvent.click(await screen.findByLabelText("起始分支"));
    await userEvent.click(
      await screen.findByRole("option", { name: "origin/new" }),
    );
    await userEvent.type(screen.getByLabelText("新分支名称"), "topic/new");
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "新建分支",
      }),
    );
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "D:/repo",
        expect.objectContaining({
          kind: "create",
          start: "refs/remotes/origin/new",
          branch: "topic/new",
        }),
      ),
    );
  } finally {
    fixture.dispose();
  }
});

it("设置上游只列远程引用，提交完整引用避免同名歧义", async () => {
  const { fixture, execute } = setup();
  try {
    render(
      <GitPanel
        project="D:/repo"
        git={fixture.git}
        busy={() => false}
        revealRequest={{ source: "branches", revision: 1 }}
      />,
    );
    await userEvent.click(await screen.findByLabelText("分支操作 main"));
    await userEvent.click(screen.getByRole("menuitem", { name: "设置上游" }));
    await userEvent.click(await screen.findByLabelText("上游分支"));
    expect(screen.queryByRole("option", { name: "topic" })).toBeNull();
    await userEvent.click(
      await screen.findByRole("option", { name: "origin/new" }),
    );
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "设置上游",
      }),
    );
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "D:/repo",
        expect.objectContaining({
          kind: "upstream",
          branch: "main",
          upstream: "refs/remotes/origin/new",
        }),
      ),
    );
  } finally {
    fixture.dispose();
  }
});

it.each([
  ["topic", "refs/heads/topic", "", "两个分支没有文件差异"],
  [
    "origin/topic",
    "refs/remotes/origin/topic",
    ":000000 100644 0000000 1234567 A\0foo bar.png\0-\t-\tfoo bar.png\0",
    "二进制",
  ],
  [
    "origin/new",
    "refs/remotes/origin/new",
    "raw --stat",
    "比较结果不完整，请重新比较。",
  ],
])(
  "分支菜单比较 %s 仅执行一次，并展示解析结果",
  async (name, ref, text, expected) => {
    const { fixture, execute } = setup();
    execute.mockResolvedValue({ text, token: "", head: "", remoteOid: "" });
    try {
      render(
        <GitPanel
          project="D:/repo"
          git={fixture.git}
          busy={() => false}
          revealRequest={{ source: "branches", revision: 1 }}
        />,
      );
      await userEvent.click(
        await screen.findByRole("button", { name: "分支操作 " + name }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "比较" }),
      );
      expect(await screen.findByText(expected)).toBeVisible();
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith("D:/repo", {
        kind: "compare",
        branch: ref,
      });
      expect(screen.queryByText("raw --stat")).toBeNull();
    } finally {
      fixture.dispose();
    }
  },
);
