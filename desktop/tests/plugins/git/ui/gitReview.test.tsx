import { fireEvent } from "@testing-library/react";
import { panelSession } from "../../../helpers/panelLocation.tsx";
import type {
  GitChange,
  GitDiff,
  GitReply,
  GitSnapshot,
} from "../../../../src/plugins/host/types.ts";
import { useRightPanelStore } from "../../../helpers/layout.ts";
import { createGitWorkbench } from "../../../helpers/gitWorkbench.tsx";
import { StrictMode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitReviewDiff } from "../../../../src/plugins/git/ui/GitReviewDiff.tsx";
import { reviewModel } from "../../../../src/plugins/git/review/review.ts";
import { GitDrawer } from "../../../../src/plugins/git/ui/GitDrawer.tsx";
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

it("文件栏在收起动画期间禁用交互，快速重新展开后保持可见", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    const drawer = (open: boolean) => (
      <GitDrawer open={open} overlay={false} width="300px" label="文件栏">
        文件
      </GitDrawer>
    );
    const view = render(drawer(true));
    const rail = screen.getByLabelText("文件栏");
    expect(rail).not.toHaveAttribute("data-edge-drawer-sliding");
    view.rerender(drawer(false));
    expect(rail).toHaveAttribute("inert");
    expect(rail).toHaveAttribute("data-edge-drawer-sliding", "true");
    view.rerender(drawer(true));
    act(() => { vi.advanceTimersByTime(250); });
    expect(rail).toBeVisible();
    expect(rail).not.toHaveAttribute("inert");
    view.rerender(drawer(false));
    act(() => { vi.advanceTimersByTime(250); });
    expect(rail).not.toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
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

describe("只读项目的 Git 审查", () => {
  beforeEach(() => {
    for (const project of ["D:/repo", "D:/repo-stats-failed"]) {
      Object.assign(fixture.git.query(project), { execute: undefined });
    }
  });
  it("统计失败仍显示文件列表和独立差异，不把未知统计显示成零", async () => {
    vi.mocked(panelService.gitStatus).mockResolvedValue({
      ...snapshot,
      changes: [{ ...a, added: 0, removed: 0, statsUnavailable: true }],
      statsWarning: "统计暂不可用：unstaged 读取失败",
    });
    render(<GitPanel git={fixture.git} project="D:/repo-stats-failed" />);
    await screen.findByText("统计暂不可用：unstaged 读取失败");
    const row = await screen.findByRole("button", { name: /展开 src\/a\.txt/ });
    expect(row).toHaveTextContent("统计暂不可用");
    expect(row).not.toHaveTextContent("+0");
    await userEvent.click(row);
    await screen.findAllByText(/target A/);
    expect(panelService.gitDiff).toHaveBeenCalled();
  });
  it("连续展示跟踪文件，未跟踪文件独立分组按需读取，不显示来源标签和查找输入", async () => {
    render(
      <StrictMode>
        <GitPanel git={fixture.git} project="D:/repo" />
      </StrictMode>,
    );
    // 模型 a：diff 默认收起——两行文件头在，差异体不挂载（展开才读差异）
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /展开 (src\/a\.txt|b\.txt)/ }),
      ).toHaveLength(2),
    );
    expect(panelService.gitDiff).toHaveBeenCalledTimes(0);
    expect(
      screen.queryByRole("option", { name: "上一轮" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("变更来源")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Unversioned Files" }),
    ).toHaveAttribute("aria-expanded", "false");

    // 点文件头展开：差异体挂载
    await userEvent.click(
      screen.getAllByRole("button", { name: "展开 src/a.txt" })[0]!,
    );
    expect(await screen.findByLabelText("Git 左右差异")).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Unversioned Files" }),
    );
    expect(panelService.gitDiff).toHaveBeenCalledTimes(1);
    const file = screen.getByRole("button", { name: "定位 b.txt" });
    expect(file).toHaveClass("text-danger-ink");
    expect(file).not.toHaveTextContent(/[+−]\d/);
    expect(
      screen.getByRole("button", { name: "Unversioned Files" }),
    ).not.toHaveTextContent(/[+−]\d/);
    await userEvent.click(file);
    expect(await screen.findByText("target B")).toBeInTheDocument();
    expect(file).toHaveAttribute("aria-current", "true");
    expect(
      screen.getByRole("button", { name: "收起 b.txt" }),
    ).toHaveTextContent("+1");
    expect(screen.queryByLabelText("筛选文件")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("查找变更内容")).not.toBeInTheDocument();
    expect(screen.queryByText(/未暂存|已暂存/)).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Unversioned Files" }),
    );
    expect(screen.getByText("target B")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "定位 b.txt" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Unversioned Files" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("committed.txt")).not.toBeInTheDocument();
  });
  it("悬浮入口反复请求均展开目标组，不批量读取未跟踪文件", async () => {
    const Panel = fixture.workbench
      .getSnapshot()
      .panels.find(({ id }) => id === "git")!.View;
    render(
      <Panel project="D:/repo" tab={undefined} visible openPath={vi.fn()} />,
    );
    await screen.findByRole("button", { name: "Unversioned Files" });
    await waitFor(() => expect(panelService.gitDiff).toHaveBeenCalledTimes(0));
    for (let i = 0; i < 2; i++) {
      act(() => fixture.review.navigation.open("D:/repo", "untracked"));
      expect(
        screen.getByRole("button", { name: "Unversioned Files" }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(
        screen.getByRole("button", { name: "定位 b.txt" }),
      ).toBeInTheDocument();
      expect(panelService.gitDiff).toHaveBeenCalledTimes(0);
      await userEvent.click(
        screen.getByRole("button", { name: "Unversioned Files" }),
      );
    }
  });
  it("自动刷新保留已显示差异，相同行数的内容更新仍重新读取，失败保留旧内容", async () => {
    const oneFile = { ...snapshot, changes: [staged] };
    vi.spyOn(panelService, "gitStatus").mockResolvedValue(oneFile);
    render(<GitPanel git={fixture.git} project="D:/repo" />);
    // 模型 a：diff 默认收起，数据到位后点文件头展开
    await userEvent.click(
      (await screen.findAllByRole("button", { name: "展开 src/a.txt" }))[0]!,
    );
    await screen.findAllByText("target A");
    let finish: ((value: GitDiff) => void) | undefined;
    vi.spyOn(panelService, "gitStatus").mockResolvedValue({ ...oneFile });
    vi.spyOn(panelService, "gitDiff").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(finish).toBeDefined());
    expect(screen.getByText("target A")).toBeInTheDocument();
    expect(screen.queryByText("正在读取差异…")).not.toBeInTheDocument();
    await act(async () => {
      finish?.(diff("updated"));
      await Promise.resolve();
    });
    expect(await screen.findByText("updated")).toBeInTheDocument();
    expect(screen.queryByText("target A")).not.toBeInTheDocument();
    vi.spyOn(panelService, "gitStatus").mockResolvedValue({ ...oneFile });
    vi.spyOn(panelService, "gitDiff").mockRejectedValue(new Error("读取失败"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "刷新" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("显示上次内容");
    expect(screen.getByText("updated")).toBeInTheDocument();
  });
  it("刷新后忽略旧缓存迟到结果", async () => {
    let finish: ((value: GitDiff) => void) | undefined;
    vi.spyOn(panelService, "gitDiff")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(diff("fresh"));
    const view = render(<GitPanel git={fixture.git} project="D:/repo" />);
    // 模型 a：diff 默认收起，数据到位后点文件头展开
    await userEvent.click(
      (await screen.findAllByRole("button", { name: "展开 src/a.txt" }))[0]!,
    );
    await screen.findAllByRole("button", { name: "收起 src/a.txt" });
    vi.spyOn(panelService, "gitStatus").mockResolvedValue({ ...snapshot });
    await userEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect((await screen.findAllByText("fresh")).length).toBeGreaterThan(0);
    await act(async () => {
      finish?.(diff("late"));
      await Promise.resolve();
    });
    expect(screen.queryByText("late")).not.toBeInTheDocument();
    view.unmount();
    render(<GitPanel git={fixture.git} project="D:/repo" />);
    expect(
      await screen.findByRole("button", { name: "Unversioned Files" }),
    ).toHaveAttribute("aria-expanded", "false");
  });
});

it("左右差异将不等长修改块配对留空，搜索只标记目标侧", () => {
  const model = reviewModel({
    patch: "@@ -1,2 +1 @@\n-old1\n-old2\n+new\n",
    beforeContent: "old1\nold2\n",
    afterContent: "new\n",
    notice: null,
  });
  render(
    <GitReviewDiff
      model={model}
      query="new"
      match={{ key: "x", row: 2, start: 0, length: 3, side: "next" }}
    />,
  );
  const before = screen.getByLabelText("修改前"),
    after = screen.getByLabelText("修改后");
  expect(within(before).getByText("old1")).toBeInTheDocument();
  expect(within(before).getByText("old2")).toBeInTheDocument();
  expect(within(after).getByText("new")).toHaveAttribute(
    "data-current-hit",
    "true",
  );
  expect(within(after).getByText("new")).toHaveClass(
    "bg-find-highlight-active",
  );
  expect(before.firstElementChild?.children).toHaveLength(2);
  expect(after.firstElementChild?.children).toHaveLength(2);
});

it("查找命中按 ZCode 原值 token 高亮：当前命中 active 档，其余命中普通档", () => {
  const model = reviewModel({
    patch: "@@ -1,2 +1 @@\n-old\n+new new\n",
    beforeContent: "old\n",
    afterContent: "new new\n",
    notice: null,
  });
  render(
    <GitReviewDiff
      model={model}
      query="new"
      match={{ key: "x", row: 1, start: 4, length: 3, side: "next" }}
    />,
  );
  const after = screen.getByLabelText("修改后");
  const hits = within(after).getAllByText("new");
  expect(hits).toHaveLength(2);
  expect(hits[0]).toHaveClass("bg-find-highlight");
  expect(hits[1]).toHaveClass("bg-find-highlight-active");
});

vi.mock(
  import("../../../../src/plugins/workbench/ui/bindings/layoutView.ts"),
  async (original) => {
    const { layoutViewFixture } = await import("../../../helpers/layout.ts");
    return { ...(await original()), ...layoutViewFixture() };
  },
);

it("恢复变更来源并重新核对文件差异，目标消失时允许重试", async () => {
  const status = vi.mocked(panelService.gitStatus);
  status.mockResolvedValue({ ...snapshot, changes: [staged] });
  const wrapper = panelSession();
  const open = () =>
    render(<GitPanel git={fixture.git} project="D:/repo" />, { wrapper });
  const view = open();
  await userEvent.click(
    await screen.findByRole("button", { name: "展开 src/a.txt" }),
  );
  await screen.findAllByText("target A");
  view.unmount();
  status.mockResolvedValue({ ...snapshot, changes: [a] });
  open();
  await screen.findByText(/原差异已不存在/);
  status.mockResolvedValue({ ...snapshot, changes: [staged] });
  vi.mocked(panelService.gitDiff).mockResolvedValue(diff("new content"));
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findAllByText("new content");
});

it("进入历史才读取提交，选中后展示提交详情和文件", async () => {
  const user = userEvent.setup();
  const hash = "a".repeat(40);
  const history = vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [
      {
        hash,
        parents: [],
        author: "Test",
        time: 1700000000,
        subject: "新增文档",
        refs: "HEAD -> main",
      },
    ],
    more: false,
  });
  const inspect = vi
    .spyOn(panelService, "gitInspect")
    .mockResolvedValue("新增文档\n\nREADME.md\n");
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  const wrapper = panelSession();
  const open = () =>
    render(<GitPanel project="D:/repo" git={fixture.git} />, { wrapper });
  const view = open();
  await screen.findByLabelText("变更与提交");
  expect(history).not.toHaveBeenCalled();
  await user.click(screen.getByText("提交历史"));
  const row = await screen.findByText("新增文档");
  expect(inspect).not.toHaveBeenCalled();
  await user.click(row);
  await screen.findByText(/README.md/);
  expect(inspect).toHaveBeenCalledWith("D:/repo", { kind: "detail", hash });
  view.unmount();
  open();
  await screen.findByText(/README.md/);
});

it("历史列头只在确认时查询，取消保留已应用的条件，清除时重置分页", async () => {
  const user = userEvent.setup();
  const history = vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [],
    more: false,
  });
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  await user.click(await screen.findByText("提交历史"));
  await waitFor(() => expect(history).toHaveBeenCalled());
  const count = history.mock.calls.length;
  await user.click(screen.getByLabelText("筛选提交"));
  await user.type(screen.getByLabelText("按提交筛选"), "修复");
  expect(history.mock.calls).toHaveLength(count);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(history).toHaveBeenLastCalledWith("D:/repo", { search: "修复", offset: 0 }));
  await user.click(screen.getByLabelText("筛选作者"));
  await user.type(screen.getByLabelText("按作者筛选"), "Alice{Escape}");
  expect(history.mock.calls).toHaveLength(count + 1);
  await user.click(screen.getByLabelText("筛选作者"));
  expect(screen.getByLabelText("按作者筛选")).toHaveValue("");
  await user.type(screen.getByLabelText("按作者筛选"), "Bob{Enter}");
  await waitFor(() => expect(history).toHaveBeenLastCalledWith("D:/repo", { search: "修复", author: "Bob", offset: 0 }));
  await user.click(screen.getByLabelText("清除所有筛选"));
  await waitFor(() => expect(history).toHaveBeenLastCalledWith("D:/repo", { offset: 0 }));
});

it("历史按文件过滤后能逐行追溯并比较两条提交", async () => {
  const user = userEvent.setup();
  const a = "a".repeat(40),
    b = "b".repeat(40);
  const history = vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [a, b].map((hash, i) => ({
      hash,
      parents: i ? [] : [b],
      author: "Test",
      time: 1700000000,
      subject: i ? "创建" : "修改文档",
      refs: "",
    })),
    more: false,
  });
  const inspect = vi
    .spyOn(panelService, "gitInspect")
    .mockImplementation((_, r) =>
      Promise.resolve(
        r.kind === "blame"
          ? b + " 1 1 1\nauthor Test\n\thello\n"
          : r.kind === "compare"
            ? "-old\n+new"
            : "提交说明\n\na.md",
      ),
    );
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  await user.click(await screen.findByText("提交历史"));
  await user.click(screen.getByLabelText("更多"));
  await user.click(await screen.findByText("筛选文件路径…"));
  await user.type(screen.getByLabelText("文件路径"), "a.md");
  await user.click(screen.getByText("应用"));
  await waitFor(() =>
    expect(history).toHaveBeenCalledWith(
      "D:/repo",
      expect.objectContaining({ path: "a.md" }),
    ),
  );
  await user.click(await screen.findByText("修改文档"));
  await user.click(screen.getByText("逐行追溯"));
  await user.click(await screen.findByText(/hello/));
  expect(inspect).toHaveBeenCalledWith("D:/repo", { kind: "detail", hash: b });
  await user.click(screen.getByRole("button", { name: "提交操作" }));
  await user.click(screen.getByText("设为比较起点"));
  await user.click(screen.getByText("修改文档"));
  await user.click(screen.getByText("比较到此提交"));
  await screen.findByText(/-old/);
  expect(inspect).toHaveBeenCalledWith("D:/repo", {
    kind: "compare",
    base: b,
    target: a,
    path: "a.md",
  });
});

it("子目录项目从编辑器按仓库相对路径追溯，跳转显示原提交", async () => {
  const hash = "b".repeat(40);
  const history = vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [
      {
        hash,
        parents: [],
        author: "Test",
        time: 1700000000,
        subject: "新增",
        refs: "",
      },
    ],
    more: false,
  });
  const inspect = vi
    .spyOn(panelService, "gitInspect")
    .mockResolvedValue(hash + " 1 1 1\nauthor Test\n\tline one");
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  render(
    <GitPanel
      project="D:/repo/src"
      git={fixture.git}
      revealRequest={{
        source: "history",
        revision: 1,
        file: "a.ts",
        blame: true,
      }}
    />,
  );
  await screen.findByText(/line one/);
  expect(history).toHaveBeenCalledWith(
    "D:/repo/src",
    expect.objectContaining({ path: "src/a.ts", branch: "HEAD" }),
  );
  expect(inspect).toHaveBeenCalledWith("D:/repo/src", {
    kind: "blame",
    path: "src/a.ts",
    hash,
  });
});

it("仓库刷新后从第一页重新加载历史，不混合两个版本的分页", async () => {
  const user = userEvent.setup();
  const row = {
    hash: "a".repeat(40),
    parents: [],
    author: "Test",
    time: 1700000000,
    subject: "第一页",
    refs: "",
  };
  const history = vi
    .spyOn(panelService, "gitHistory")
    .mockResolvedValueOnce({ rows: [row], more: true })
    .mockResolvedValueOnce({
      rows: [{ ...row, hash: "b".repeat(40), subject: "第二页" }],
      more: false,
    })
    .mockResolvedValue({ rows: [{ ...row, subject: "刷新后" }], more: false });
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  await user.click(await screen.findByText("提交历史"));
  await screen.findByText("第一页");
  const list = screen.getByLabelText("提交记录列表");
  list.dispatchEvent(new Event("scroll"));
  await screen.findByText("第二页");
  vi.mocked(panelService.gitStatus).mockResolvedValue({ ...snapshot });
  let finish!: () => void;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  history.mockImplementationOnce(async () => {
    await delayed;
    return { rows: [{ ...row, subject: "刷新后" }], more: false };
  });
  await act(() => fixture.git.query("D:/repo").refresh());
  expect(screen.getByText("第一页")).toBeVisible();
  expect(screen.getByText("第二页")).toBeVisible();
  await act(async () => {
    finish();
    await delayed;
  });
  await screen.findByText("刷新后");
  expect(history).toHaveBeenLastCalledWith(
    "D:/repo",
    expect.objectContaining({ offset: 0 }),
  );
  expect(screen.queryByText("第一页")).toBeNull();
});

it("点击行内归属后直接展示该提交详情", async () => {
  const hash = "c".repeat(40);
  vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [],
    more: false,
  });
  const inspect = vi
    .spyOn(panelService, "gitInspect")
    .mockResolvedValue("修复行归属\n\nsrc/a.ts");
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  render(
    <GitPanel
      project="D:/repo"
      git={fixture.git}
      revealRequest={{ source: "history", revision: 1, file: "src/a.ts", hash }}
    />,
  );
  await screen.findByText(/修复行归属/);
  expect(inspect).toHaveBeenCalledWith("D:/repo", { kind: "detail", hash });
});

it("从提交右键拣选需要确认目标，写入后可以查看操作日志", async () => {
  const user = userEvent.setup();
  const hash = "c".repeat(40);
  vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [
      {
        hash,
        parents: [],
        subject: "修复A",
        author: "Test",
        time: 1700000000,
        refs: "",
      },
    ],
    more: false,
  });
  vi.spyOn(panelService, "gitInspect").mockResolvedValue("修复A");
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  const execute = vi
    .spyOn(panelService, "gitAction")
    .mockResolvedValue({ text: "完成", token: "", remoteOid: "", head: "" });
  render(
    <GitPanel
      project="D:/repo"
      git={fixture.git}
      busy={() => false}
      revealRequest={{ source: "history", revision: 1 }}
    />,
  );
  await user.click(await screen.findByLabelText("更多提交操作"));
  await user.click(await screen.findByText("拣选到当前分支"));
  expect(execute).not.toHaveBeenCalled();
  await user.click(await screen.findByText("确认执行"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith("D:/repo", {
      kind: "integrate",
      mode: "cherry-pick",
      target: hash,
    }),
  );
  await user.click(await screen.findByText("操作日志"));
  await screen.findByText(/cherry-pick.*成功.*完成/);
});

it("临时保存从更多进入后按需读取临时保存记录", async () => {
  const user = userEvent.setup();
  vi.spyOn(panelService, "gitAction").mockResolvedValue({
    text: "d".repeat(40) + " note",
    token: "",
    head: "",
    remoteOid: "",
  });
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  const tabs = await screen.findByLabelText("Git 工作区");
  expect(within(tabs).getAllByRole("button")).toHaveLength(2);
  await user.click(await screen.findByRole("button",{name:"更多"}));
  await user.click(await screen.findByText("临时保存",{exact:true}));
  await screen.findByText("note");
  expect(screen.queryByLabelText("Git 文件导航")).toBeNull();
});

it("超两万行的差异只渲染可视窗口，查找直接定位末行", () => {
  const model = reviewModel({
    patch: "@@ -0,0 +1,20001 @@\n" + "+foo\n".repeat(20000) + "+last",
    notice: null,
    beforeContent: null,
    afterContent: null,
  });
  const view = render(<GitReviewDiff model={model} />);
  expect(screen.getAllByText("foo").length).toBeLessThan(150);
  view.rerender(
    <GitReviewDiff
      model={model}
      query="last"
      match={{
        key: "x",
        row: model.rows.length - 1,
        start: 0,
        length: 4,
        side: "next",
      }}
    />,
  );
  expect(screen.getByText("last")).toBeInTheDocument();
});

it("少行大文件按字节分段，搜索仍展示命中段", () => {
  const model = reviewModel({
    patch:
      "@@ -0,0 +1,3 @@\n+" +
      "a".repeat(1100000) +
      "\n+" +
      "b".repeat(1100000) +
      "\n+tail",
    beforeContent: null,
    afterContent: null,
    notice: null,
  });
  render(<GitReviewDiff model={model} />);
  expect(screen.queryByText("tail")).toBeNull();
  fireEvent.click(screen.getByText(/下一段/));
  expect(screen.getByText("tail")).toBeInTheDocument();
});

it("拓扑使用后端跨页轨道与不同颜色", async () => {
  const hash = "a".repeat(40);
  vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [
      {
        hash,
        parents: ["b".repeat(40), "c".repeat(40)],
        author: "Test",
        time: 1,
        subject: "合并",
        refs: "",
        graph: {
          col: 0,
          color: 0,
          width: 2,
          edges: [
            [0, 0, 0],
            [0, 1, 1],
          ],
        },
      },
    ],
    more: true,
    lanes: [
      ["b".repeat(40), 0],
      ["c".repeat(40), 1],
    ],
  });
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([]);
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  await userEvent.click(await screen.findByText("提交历史"));
  const edges = (await screen.findByLabelText("合并提交")).querySelectorAll(
    "path",
  );
  expect(edges.length).toBe(2);
  expect(edges[0]?.getAttribute("class")).not.toBe(
    edges[1]?.getAttribute("class"),
  );
});

it("图片对比显示两个版本", async () => {
  vi.spyOn(panelService, "gitStatus").mockResolvedValue({
    ...snapshot,
    changes: [staged],
  });
  vi.spyOn(panelService, "gitDiff").mockResolvedValue({
    patch: "",
    notice: null,
    beforeImage: "data:image/png;base64,AAAA",
    afterImage: "data:image/png;base64,BBBB",
  });
  render(<GitPanel git={fixture.git} project="D:/repo" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "展开 src/a.txt" }),
  );
  expect(await screen.findByAltText("修改前")).toHaveAttribute(
    "src",
    "data:image/png;base64,AAAA",
  );
  expect(screen.getByAltText("修改后")).toHaveAttribute(
    "src",
    "data:image/png;base64,BBBB",
  );
});

it("触屏分支页可直接打开分支操作", async () => {
  vi.spyOn(panelService, "gitBranches").mockResolvedValue([
    { name: "topic", current: false, remote: false, upstream: null },
  ]);
  render(
    <GitPanel
      project="D:/repo"
      git={fixture.git}
      busy={() => false}
      revealRequest={{ source: "branches", revision: 1 }}
    />,
  );
  await userEvent.click(await screen.findByLabelText("分支操作 topic"));
  await userEvent.click(screen.getByText("重命名"));
  expect(await screen.findByLabelText("新分支名称")).toBeVisible();
});

it("分块原始补丁按需读取并可返回上一块", async () => {
  vi.spyOn(panelService, "gitStatus").mockResolvedValue({
    ...snapshot,
    changes: [staged],
  });
  const read = vi
    .spyOn(panelService, "gitDiff")
    .mockImplementation((_, change) =>
      Promise.resolve(
        change.cursor?.[0]
          ? { patch: "+后半行", notice: "分块" }
          : { patch: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-前半行", notice: "分块", next: [9, "rev"] },
      ),
    );
  render(<GitPanel git={fixture.git} project="D:/repo" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "展开 src/a.txt" }),
  );
  await screen.findByText("前半行");
  expect(screen.queryByText(/diff --git|@@ -/)).toBeNull();
  expect(read).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByText("下一块"));
  await screen.findByText("后半行");
  await userEvent.click(screen.getByText("上一块"));
  await screen.findByText("前半行");
  expect(read).toHaveBeenCalledTimes(3);
});

it("跨块期间内容变化，提示旧块过期并从最新首块恢复", async () => {
  vi.spyOn(panelService, "gitStatus").mockResolvedValue({
    ...snapshot,
    changes: [staged],
  });
  vi.spyOn(panelService, "gitDiff")
    .mockResolvedValueOnce({ patch: "old", notice: "分块", next: [3, "rev"] })
    .mockRejectedValueOnce(new Error("差异已变化"))
    .mockResolvedValue(diff("最新内容"));
  render(<GitPanel git={fixture.git} project="D:/repo" />);
  await userEvent.click(
    await screen.findByRole("button", { name: "展开 src/a.txt" }),
  );
  await userEvent.click(await screen.findByText("下一块"));
  await userEvent.click(await screen.findByText("重新读取首块"));
  await screen.findAllByText("最新内容");
  expect(screen.queryByText("下一块")).toBeNull();
});

it("拉取仅在成功读取空列表后显示未配置，等待时不误报", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(panelService, "gitAction").mockImplementation(async () => {
    await pending;
    return { text: "", head: "", token: "", remoteOid: "" };
  });
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  await userEvent.click(await screen.findByRole("button", { name: "更多" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "拉取" }));
  expect(await screen.findByText("正在读取远程仓库…")).toBeVisible();
  expect(screen.queryByText("未配置远程仓库")).toBeNull();
  finish();
  expect(await screen.findByText("未配置远程仓库")).toBeVisible();
  expect(screen.getByRole("button", { name: "拉取更新" })).toBeDisabled();
});

it("首次打开拉取直接读取远程，读取失败可重试且不会误报空仓库", async () => {
  const user = userEvent.setup();
  const action = vi
    .spyOn(panelService, "gitAction")
    .mockRejectedValueOnce(new Error("读取配置出错"))
    .mockResolvedValue({
      text: "origin\n",
      head: "",
      token: "",
      remoteOid: "",
    });
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  await user.click(await screen.findByRole("button", { name: "更多" }));
  await user.click(await screen.findByRole("menuitem", { name: "拉取" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("读取配置出错");
  expect(screen.queryByText("未配置远程仓库")).toBeNull();
  expect(screen.getByRole("button", { name: "拉取更新" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "重试读取远程" }));
  await screen.findByText("origin");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText(/请先信任此项目/)).toBeNull();
  expect(screen.getByRole("button", { name: "拉取更新" })).toBeEnabled();
  expect(action.mock.calls.map(([, a]) => a.kind)).toEqual([
    "remotes",
    "remotes",
  ]);
});

it("刷新时保留原差异的行选择列和变更块，读取完成后恢复交互", async () => {
  const user = userEvent.setup();
  vi.mocked(panelService.gitStatus).mockImplementation(() =>
    Promise.resolve({ ...snapshot, changes: [a] }),
  );
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  await user.click(
    await screen.findByRole("button", { name: "展开 src/a.txt" }),
  );
  const line = await screen.findByRole("checkbox", { name: "选择新增行 1" });
  const block = screen.getByRole("checkbox", { name: "选择变更块 1" });
  let finish!: (value: GitDiff) => void;
  const refreshed = new Promise<GitDiff>((resolve) => {
    finish = resolve;
  });
  vi.mocked(panelService.gitDiff).mockReturnValueOnce(refreshed);
  await act(async () => {
    await fixture.git.query("D:/repo").refresh();
  });
  await waitFor(() => expect(panelService.gitDiff).toHaveBeenCalledTimes(2));
  expect(line).toBeInTheDocument();
  expect(block).toBeInTheDocument();
  expect(line).toBeDisabled();
  expect(block).toBeDisabled();
  await act(async () => {
    finish(diff("new version"));
    await refreshed;
  });
  await screen.findByText("new version");
  expect(line).toBeEnabled();
  expect(block).toBeEnabled();
  await user.click(await screen.findByRole("button",{name:/^选择分支 /}));
  await user.click(await screen.findByText("查看全部分支",{exact:true}));
  await user.click(screen.getByText("变更", { exact: true }));
  expect(screen.getByRole("button", { name: "展开 src/a.txt" })).toBeVisible();
  expect(panelService.gitDiff).toHaveBeenCalledTimes(2);
});

it("变更默认全部收起且不获取差异，选择文件独立于勾选，切换页签保留草稿", async () => {
  const user = userEvent.setup();
  const action = vi.spyOn(panelService, "gitAction").mockResolvedValue({
    text: "@@ -1 +1 @@\n-old\n+new",
    head: "main",
    token: "ticket",
    remoteOid: "",
  });
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  const rail = await screen.findByLabelText("变更与提交");
  expect(
    screen
      .getByLabelText("Git 变更文件列表")
      .querySelector('[aria-expanded="true"]'),
  ).toBeNull();
  expect(panelService.gitDiff).not.toHaveBeenCalled();
  await user.click(
    within(rail).getByRole("button", { name: "Unversioned Files" }),
  );
  await user.click(within(rail).getByRole("button", { name: "定位 b.txt" }));
  await screen.findByText("target B");
  expect(
    within(rail)
      .getAllByRole("checkbox")
      .every((el) => !(el as HTMLInputElement).checked),
  ).toBe(true);
  expect(action).not.toHaveBeenCalled();
  expect(screen.queryByText("信任此项目并继续")).toBeNull();
  await user.click(within(rail).getByRole("checkbox", { name: "选择 b.txt" }));
  await user.type(screen.getByLabelText("提交信息"), "保留草稿");
  expect(screen.queryByText("预览所选变更")).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "提交" })).toBeEnabled(),
  );
  expect(action).toHaveBeenCalledWith("D:/repo", {
    kind: "preview",
    files: [{ path: b.path, staged: false }],
  });
  await user.click(await screen.findByRole("button",{name:/^选择分支 /}));
  await user.click(await screen.findByText("查看全部分支",{exact:true}));
  await user.click(screen.getByText("变更", { exact: true }));
  expect(screen.getByLabelText("提交信息")).toHaveValue("保留草稿");
  expect(screen.getByRole("button", { name: "提交" })).toBeEnabled();
  expect(action).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("返回提交")).toBeNull();
  expect(await screen.findByLabelText("Git 文件导航")).toBeVisible();
});

it("同路径的两个版本独立，勾选行联动目录并按实际预览偏移提交", async () => {
  const user = userEvent.setup();
  const action = vi.spyOn(panelService, "gitAction").mockResolvedValue({
    text: "diff --git a/src/a.txt b/src/a.txt\n@@ -1 +1 @@\n-old\n+target A\n",
    paths: [a.path],
    token: "ready",
    head: "head",
    remoteOid: "",
  });
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  const tree = await screen.findByLabelText("变更与提交");
  await user.click(within(tree).getByLabelText("平铺文件"))
  expect(within(tree).getAllByText("src/a.txt")).toHaveLength(2)
  await user.click(within(tree).getByLabelText("按目录分组"))
  expect(within(tree).getAllByText("a.txt")).toHaveLength(2)
  const stagedRow = within(tree).getByRole("checkbox", {
    name: "选择已暂存 src/a.txt",
  });
  expect(
    within(tree).getByRole("checkbox", { name: "选择 src/a.txt" }),
  ).toBeDisabled();
  await user.click(
    within(tree).getAllByRole("button", { name: "定位 src/a.txt" })[0]!,
  );
  const line = await screen.findByRole("checkbox", { name: "选择新增行 1" });
  await user.click(line);
  expect(stagedRow).toBePartiallyChecked();
  const dir = within(tree).getByRole("checkbox", { name: "选择已暂存 src/" });
  expect(dir).toBePartiallyChecked();
  await user.click(dir);
  expect(stagedRow).toBeChecked();
  await user.click(dir);
  expect(stagedRow).not.toBeChecked();
  await user.click(line);
  await user.type(screen.getByLabelText("提交信息"), "only line");
  const commit = screen.getByRole("button", { name: "提交" });
  await waitFor(() => expect(commit).toBeEnabled());
  await user.click(commit);
  await waitFor(() =>
    expect(action).toHaveBeenCalledWith(
      "D:/repo",
      expect.objectContaining({
        kind: "commit",
        token: "ready",
        files: [{ path: a.path, staged: true, lines: [3] }],
      }),
    ),
  );
});

it("远程和临时保存先展示记录，编辑与创建表单按需展开，切换页签不带走危险确认", async () => {
  const user = userEvent.setup();
  vi.spyOn(panelService, "gitAction").mockImplementation((_project, action) =>
    Promise.resolve({
      partialRemotes:["ssh://git@example.org:443/demo.git"],
      text:
        action.kind === "remotes"
          ? "origin"
          : action.kind === "stashes"
            ? "a".repeat(40) + " 修复分支选择"
            : "git@example.org:team/repo.git",
      token: "",
      head: "",
      remoteOid: "",
    }),
  );
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  await user.click(await screen.findByRole("button",{name:"更多"}));
  await user.click(await screen.findByText("远程仓库",{exact:true}));
  await screen.findByText("git@example.org:team/repo.git");
  expect(screen.queryByLabelText("远程名称")).toBeNull();
  expect(screen.getByText("部分克隆配置")).toBeVisible();
  expect(screen.getAllByLabelText(/^编辑 origin$/)).toHaveLength(1);
  await user.click(screen.getByLabelText("编辑 origin"));
  expect(screen.getByLabelText("远程名称")).toHaveValue("origin");
  expect(screen.getByLabelText("仓库地址")).toHaveValue("git@example.org:team/repo.git");
  await user.click(screen.getByText("取消"));
  await user.click(screen.getByLabelText("origin 更多操作"));
  await user.click(await screen.findByText("移除远程"));
  expect(screen.getByText("移除远程仓库？")).toBeVisible();
  await user.click(await screen.findByRole("button",{name:"更多"}));
  await user.click(await screen.findByText("临时保存",{exact:true}));
  await screen.findByText("修复分支选择");
  expect(screen.queryByText("移除远程仓库？")).toBeNull();
  expect(screen.queryByLabelText("临时保存备注")).toBeNull();
  await user.click(screen.getByText("保存当前修改"));
  expect(screen.getByLabelText("临时保存备注")).toBeVisible();
});

it("自动刷新期间只允许一个在途提交预览，跳过被替代的预览并保留最新选择", async () => {
  const user = userEvent.setup();
  let finish!: (r: GitReply) => void;
  const slow = new Promise<GitReply>((resolve) => {
    finish = resolve;
  });
  const reply = {
    text: "@@ -1 +1 @@\n-old\n+new",
    head: "main",
    token: "new",
    remoteOid: "",
  };
  const action = vi
    .spyOn(panelService, "gitAction")
    .mockResolvedValue(reply)
    .mockReturnValueOnce(slow);
  vi.mocked(panelService.gitStatus).mockImplementation(asyncSnapshot);
  function asyncSnapshot() {
    return Promise.resolve({ ...snapshot, changes: [a] });
  }
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  const rail = await screen.findByLabelText("变更与提交");
  await user.click(
    within(rail).getByRole("checkbox", { name: "选择 src/a.txt" }),
  );
  await user.type(screen.getByLabelText("提交信息"), "test");
  await waitFor(() => expect(action).toHaveBeenCalledOnce());
  for (let i = 0; i < 2; i++) {
    await act(() => fixture.git.query("D:/repo").refresh());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 220)));
  }
  expect(action).toHaveBeenCalledOnce();
  await act(async () => {
    finish({ ...reply, token: "old" });
    await slow;
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "提交" })).toBeEnabled(),
  );
  expect(action).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("勾选文件、部分行及刷新时同步显示统计，后台预览未完成不能提交", async () => {
  const user = userEvent.setup();
  const file = { ...a, added: 12, removed: 28 };
  vi.mocked(panelService.gitStatus).mockImplementation(() =>
    Promise.resolve({ ...snapshot, changes: [{ ...file }] }),
  );
  const action = vi
    .spyOn(panelService, "gitAction")
    .mockImplementation(() => new Promise(() => {}));
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  const tree = await screen.findByLabelText("变更与提交");
  const summary = () => screen.getByText("已选 1 个文件").parentElement!;
  await user.click(
    within(tree).getByRole("checkbox", { name: "选择 src/a.txt" }),
  );
  expect(summary()).toHaveTextContent("+12−28");
  expect(action).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText("提交信息"), "test");
  await waitFor(() => expect(action).toHaveBeenCalledOnce());
  await act(() => fixture.git.query("D:/repo").refresh());
  expect(summary()).toHaveTextContent("+12−28");
  expect(screen.getByRole("button", { name: "提交" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "展开 src/a.txt" }));
  await user.click(
    await screen.findByRole("checkbox", { name: "选择删除行 1" }),
  );
  expect(summary()).toHaveTextContent("+1−0");
  await user.click(screen.getByRole("button", { name: "清空" }));
  expect(screen.getByText("已选 0 个文件").parentElement).not.toHaveTextContent(
    "−0",
  );
});

it("切换页签不会丢弃或重复执行同一选择的在途预览", async () => {
  const user = userEvent.setup();
  let finish!: (r: GitReply) => void;
  const slow = new Promise<GitReply>((resolve) => {
    finish = resolve;
  });
  vi.mocked(panelService.gitStatus).mockResolvedValue({
    ...snapshot,
    changes: [a],
  });
  const action = vi.spyOn(panelService, "gitAction").mockReturnValue(slow);
  render(<GitPanel project="D:/repo" git={fixture.git} />);
  const rail = await screen.findByLabelText("变更与提交");
  await user.click(
    within(rail).getByRole("checkbox", { name: "选择 src/a.txt" }),
  );
  await user.type(screen.getByLabelText("提交信息"), "test");
  await waitFor(() => expect(action).toHaveBeenCalledOnce());
  await user.click(await screen.findByRole("button",{name:/^选择分支 /}));
  await user.click(await screen.findByText("查看全部分支",{exact:true}));
  await act(async () => {
    finish({ text: "patch", head: "main", token: "verified", remoteOid: "" });
    await slow;
  });
  await user.click(screen.getByText("变更", { exact: true }));
  expect(screen.getByRole("button", { name: "提交" })).toBeEnabled();
  expect(action).toHaveBeenCalledOnce();
});

it("历史把分支和标签分开显示，按真实文件状态展示统计，详情支持切换与关闭", async () => {
  const hash = "a".repeat(40),
    parent = "b".repeat(40);
  const user = userEvent.setup();
  vi.spyOn(panelService, "gitHistory").mockResolvedValue({
    rows: [
      {
        hash,
        parents: [parent],
        author: "林晓",
        subject: "修复图形",
        time: 1700000000,
        refs: "HEAD -> main, origin/main, origin/HEAD, tag: v2",
      },
    ],
    more: false,
  });
  vi.spyOn(panelService, "gitInspect").mockResolvedValue(
    [
      hash,
      parent,
      "林晓",
      "1700000000",
      "修复图形",
      "保留说明\n\n第二段\n",
      "\n:100644 100644 111 222 M",
      "项目/a\tb.ts",
      ":000000 100644 000 123 A",
      "logo.png",
      "14\t6\t项目/a\tb.ts",
      "-\t-\tlogo.png",
      "",
    ].join("\0"),
  );
  render(
    <GitPanel
      project="D:/repo"
      git={fixture.git}
      revealRequest={{ source: "history", revision: 1 }}
    />,
  );
  const list = await screen.findByLabelText("提交记录列表");
  await user.click(await within(list).findByText("修复图形"));
  expect(within(list).getByText("main")).toBeVisible();
  expect(within(list).getByText("v2")).toBeVisible();
  expect(list).not.toHaveTextContent("HEAD ->");
  const panel = within(screen.getByLabelText("提交详情"));
  expect(await panel.findByText("变更文件")).toBeVisible();
  const item=panel.getByText("a b.ts");
  expect(item.closest("li")).toHaveTextContent("Ma b.ts+14−6");
  expect(item.closest("button")).toHaveAttribute("aria-label","项目/a\tb.ts");
  expect(panel.getByText("logo.png").closest("li")).toHaveTextContent(
    "Alogo.png图片",
  );
  expect(panel.getByText("bbbbbbb")).toBeVisible();
  expect(panel.getByText(/第二段/)).toBeVisible();
  await user.click(panel.getByLabelText("按目录分组"));
  await user.click(panel.getByText("项目"));
  expect(panel.queryByText("a b.ts")).toBeNull();
  await user.click(panel.getByLabelText("平铺文件"));
  await user.click(panel.getByText("a b.ts"));
  expect(panelService.gitInspect).toHaveBeenLastCalledWith("D:/repo",{kind:"filePatch",hash,path:"项目/a\tb.ts"});
  await user.click(screen.getByText("返回提交列表"));
  await user.click(screen.getByRole("button", { name: "关闭提交详情" }));
  expect(screen.queryByLabelText("提交详情")).toBeNull();
});

it("远程按名称和地址独立筛选，输入和清除都不重新读取 Git", async () => {
  const user = userEvent.setup();
  const action = vi
    .spyOn(panelService, "gitAction")
    .mockImplementation((_project, a) =>
      Promise.resolve({
        text:
          a.kind === "remotes"
            ? "origin\nfork"
            : a.kind === "remoteAddress"
              ? "https://example.org/" + (a.remote === "fork" ? "mine" : "team")
              : "",
        token: "",
        head: "",
        remoteOid: "",
      }),
    );
  render(<GitPanel project="D:/repo" git={fixture.git} busy={() => false} />);
  await user.click(await screen.findByRole("button",{name:"更多"}));
  await user.click(await screen.findByText("远程仓库",{exact:true}));
  await screen.findByText("https://example.org/mine");
  const count = action.mock.calls.length;
  await user.click(screen.getByLabelText("筛选名称"));
  await user.type(screen.getByLabelText("按名称筛选"), "ORI{Enter}");
  expect(screen.queryByLabelText("编辑 fork")).toBeNull();
  await user.click(screen.getByLabelText("筛选仓库地址"));
  await user.type(screen.getByLabelText("按仓库地址筛选"), "mine{Escape}");
  expect(screen.queryByLabelText("编辑 origin")).toBeNull();
  expect(screen.queryByLabelText("编辑 fork")).toBeNull();
  await user.click(screen.getByLabelText("清除名称筛选"));
  expect(screen.getByLabelText("编辑 fork")).toBeVisible();
  expect(screen.queryByLabelText("编辑 origin")).toBeNull();
  expect(action.mock.calls).toHaveLength(count);
  await user.click(screen.getByLabelText("刷新"));
  await waitFor(() =>
    expect(
      action.mock.calls.filter(([, a]) => a.kind === "remotes"),
    ).toHaveLength(2),
  );
  expect(screen.getByLabelText("清除仓库地址筛选")).toBeVisible();
  await user.click(screen.getByText("变更", { exact: true }));
  await user.click(await screen.findByRole("button",{name:"更多"}));
  await user.click(await screen.findByText("远程仓库",{exact:true}));
  expect(await screen.findByLabelText("编辑 fork")).toBeVisible();
  expect(screen.queryByLabelText("编辑 origin")).toBeNull();
  await user.click(screen.getByLabelText("清除仓库地址筛选"));
  expect(screen.getByLabelText("编辑 origin")).toBeVisible();
});
