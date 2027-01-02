import { waitFor } from "@testing-library/react";
import type {
  GitChange,
  GitDiff,
  GitSnapshot,
} from "../../../../src/plugins/host/types.ts";
import { useRightPanelStore } from "../../../helpers/layout.ts";
import { createGitWorkbench } from "../../../helpers/gitWorkbench.tsx";

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GitPanel } from "../../../../src/plugins/git/ui/GitPanel.tsx";
import { panelService } from "../../../../src/plugins/host/filesystem/panelService.ts";

const a: GitChange = {
  path: "src/a.txt",
  oldPath: null,
  source: "unstaged",
  status: "修改",
  added: 2,
  removed: 1,
};
const b: GitChange = { ...a, path: "b.txt", source: "untracked", removed: 0 };
const staged: GitChange = { ...a, source: "staged", added: 4 };
const branch: GitChange = { ...a, path: "committed.txt", source: "branch" };
const snapshot: GitSnapshot = {
  repoRoot: "D:/repo",
  branch: "main",
  changes: [a, b, staged],
  watchPaths: [],
  upstream: "origin/main",
  branchChanges: [branch],
};
const diff = (text: string): GitDiff => ({
  patch: `@@ -1 +1 @@\n-old\n+${text}\n`,
  notice: null,
  beforeContent: "old\n",
  afterContent: `${text}\n`,
});

let fixture: ReturnType<typeof createGitWorkbench>;

afterEach(() => fixture.dispose());
beforeEach(() => {
  fixture = createGitWorkbench();
  vi.restoreAllMocks();
  useRightPanelStore.setState({ projects: {} });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  vi.spyOn(panelService, "gitStatus").mockResolvedValue(snapshot);
  vi.spyOn(panelService, "gitDiff").mockImplementation((_project, change) =>
    Promise.resolve(
      change.source === "untracked"
        ? { ...diff("target B"), untrackedLines: 1 }
        : diff("target A"),
    ),
  );
});

import { PanelWorkspace } from "../../../../src/plugins/workbench/ui/right-panel/RightPanel.tsx";
for (const [source, mode] of [
  ["pull"],
  ["push"],
  ["branch", "create"],
  ["branch", "worktree"],
  ["branch", "discard"],
  ["branch", "head"],
  ["branch", "commit"],
  ["branch", "branch"],
] as const)
  it("切换页签不重放操作 " + source + " " + mode, async () => {
    const project = "D:/repo",
      calls = vi.fn((a: { kind: string }) =>
        Promise.resolve({
          text: a.kind === "remotes" ? "origin" : "",
          rows: [],
          remotes: [],
        }),
      );
    Object.assign(fixture.git.query(project), { execute: calls });
    const panels = fixture.workbench.panels.getState();
    act(() =>
      fixture.review.navigation.open(
        project,
        source,
        mode && mode !== "create" && mode !== "worktree"
          ? "src/a.txt"
          : undefined,
        false,
        undefined,
        mode === "create" || mode === "worktree"
          ? { mode, branch: "" }
          : undefined,
        mode === "create" || mode === "worktree" ? undefined : mode,
      ),
    );
    const view = render(
      <PanelWorkspace project={project} enabled>
        会话内容
      </PanelWorkspace>,
      { wrapper: fixture.Wrapper },
    );
    const count = () => screen.queryAllByRole("dialog").length;
    await userEvent.click(await screen.findByRole("button",{name:"关闭"}));
    const closed = count();
    for (let i = 0; i < 2; i++) {
      act(() => {
        panels.openNewTab(project);
      });
      act(() => {
        panels.activate(project, "git", () => true);
      });
      await act(() => Promise.resolve());
      expect(closed).toBe(0);
      expect(count()).toBe(0);
      expect(calls.mock.calls.map((x) => x[0].kind)).toEqual(
        ["pull", "push"].includes(source) ? ["remotes"] : [],
      );
    }
    view.unmount();
  });
it("从工作树查看变更仅切换 Git 目录，下一次普通导航回到原仓库",async()=>{
 const project="D:/repo";
 const tree="D:/trees/feature";
 fixture.workbench.navigation.getState().openView("project-overview",project);
 vi.mocked(panelService.gitStatus).mockImplementation(path=>Promise.resolve({...snapshot,repoRoot:path}));
 const view=render(<PanelWorkspace project={project} enabled>原会话</PanelWorkspace>,{wrapper:fixture.Wrapper});
 act(()=>fixture.review.navigation.open(project,"changes"));
 await screen.findByRole("button",{name:/^目录 /});
 act(()=>fixture.review.navigation.openWorktree?.(tree));
 await waitFor(()=>expect(vi.mocked(panelService.gitStatus).mock.calls.some(([path])=>path===tree)).toBe(true));
 await screen.findByLabelText("目录 feature");
 expect(fixture.workbench.navigation.getState().contextPath).toBe(project);
 act(()=>fixture.review.navigation.open(project,"changes"));
 await screen.findByLabelText("目录 repo");
 expect(screen.queryByLabelText("目录 feature")).toBeNull();
 view.unmount();
});
for (const fromPull of [false, true])
  it("分支页重复操作不丢失也不唤回旧拉取 " + fromPull, async () => {
    const project = "D:/repo";
    vi.spyOn(panelService, "gitBranches").mockResolvedValue([
      { name: "topic", current: false, remote: false, upstream: null },
    ]);
    Object.assign(fixture.git.query(project), {
      execute: vi.fn().mockResolvedValue({ text: "origin" }),
    });
    render(
      <GitPanel
        git={fixture.git}
        project={project}
        busy={() => false}
        revealRequest={fromPull ? { source: "pull", revision: 1 } : undefined}
      />,
    );
    if (fromPull) await userEvent.click(await screen.findByRole("button",{name:"关闭"}));
    for (let i = 0; i < 2; i++) {
      await userEvent.click(await screen.findByRole("button",{name:/^选择分支 /}));
  await userEvent.click(await screen.findByText("查看全部分支",{exact:true}));
      await userEvent.click(await screen.findByLabelText("分支操作 topic"));
      await userEvent.click(screen.getByText("重命名"));
      expect(screen.getByLabelText("新分支名称")).toBeVisible();
      if (screen.queryByRole("button",{name:"关闭"}))
        await userEvent.click(screen.getByRole("button",{name:"关闭"}));
      await userEvent.click(await screen.findByText("变更", { exact: true }));
      expect(screen.queryByText("拉取更新")).toBeNull();
      if (screen.queryByRole("button",{name:"关闭"}))
        await userEvent.click(screen.getByRole("button",{name:"关闭"}));
    }
  });
it("单远程确认后获取，切换页签和关闭重开不重放，新点击仍有效", async () => {
  const project = "D:/repo";
  const execute = vi.fn((a: { kind: string }) =>
    Promise.resolve({
      text: a.kind === "remotes" ? "origin" : "完成",
    }),
  );
  Object.assign(fixture.git.query(project), { execute });
  const panels = fixture.workbench.panels.getState();
  const fetch = () =>
    act(() => fixture.review.navigation.open(project, "fetch"));
  fetch();
  render(
    <PanelWorkspace project={project} enabled>
      会话内容
    </PanelWorkspace>,
    { wrapper: fixture.Wrapper },
  );
  const kinds = () => execute.mock.calls.map(([a]) => a.kind);
  await waitFor(()=>expect(kinds().at(-1)).toBe("remotes"));
  await userEvent.click(await screen.findByRole("button",{name:"获取远程更新"}));
  await waitFor(() => expect(kinds()).toEqual(["remotes", "fetch"]));
  expect(screen.queryByRole("button",{name:"关闭"})).toBeNull();
  act(() => {
    panels.openNewTab(project);
  });
  act(() => {
    panels.activate(project, "git", () => true);
  });
  act(() => {
    panels.closeTab(project, "git");
  });
  act(() => {
    panels.tool(project, "git");
  });
  expect(kinds()).toEqual(["remotes", "fetch"]);
  fetch();
  await waitFor(()=>expect(kinds().at(-1)).toBe("remotes"));
  await userEvent.click(await screen.findByRole("button",{name:"获取远程更新"}));
  await waitFor(() =>
    expect(kinds()).toEqual(["remotes", "fetch", "remotes", "fetch"]),
  );
});
