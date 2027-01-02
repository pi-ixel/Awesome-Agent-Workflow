import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const ui = (name: string) =>
  readFileSync("src/plugins/git/ui/" + name + ".tsx", "utf8");

it("提交历史通过共享工具栏和列头筛选，不恢复独立搜索行", () => {
  const history = ui("GitHistory");
  for (const component of [
    "GitListActions",
    "Column",
    "ContextMenu",
    "HistoryFiles",
    "HistoryPatch",
    "ColumnResizer",
    "NavigationRow",
  ])
    expect(history).toContain("<" + component);
  expect(history).not.toMatch(/高级筛选|<input\b|<button\b|createPortal\(/);
  expect(
    history.slice(0, history.indexOf("function CommitSummary")),
  ).not.toContain("<PageFilterSearch");
  expect(history).toMatch(/<Column\s+deferred/);
  expect(ui("GitToolbar")).toContain("<GitListSlot");
  expect(ui("GitList")).toContain("useAnchoredPopover");
  expect(history).toContain("continuation.current");
  expect(history).toContain("slice(first, first + count)");
});

it("历史文件只按需请求指定提交和路径，本地与 SSH 保持同一首父和禁用外部差异工具的语义", () => {
  const files = ui("HistoryFiles");
  expect(files).toContain("<GitFileStats");
  expect(files).toContain("<GitReviewDiff");
  expect(files).toContain("<GitImageDiff");
  expect(files).not.toMatch(/parsePatch\(|diffAppearance/);
  for(const kind of ["filePatch","fileImage"])expect(files).toContain('"'+kind+'"');
  expect(ui("GitPanel")).toContain("<GitImageDiff");
  expect(files).not.toMatch(/panelService|\.execute\(|\.diff\(|@tauri-apps/);
  const native = readFileSync("src-tauri/src/panel_git/history.rs", "utf8")
    .split("Inspect::FilePatch")[1]!
    .split("Inspect::Detail")[0]!;
  const remote = readFileSync(
    "src/plugins/remoteProject/git/remoteReads.ts",
    "utf8",
  )
    .split('q.kind === "filePatch"')[1]!
    .split("const cmd")[0]!;
  for (const host of [native, remote]) {
    for (const flag of [
      "--root",
      "--diff-merges=first-parent",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
    ])
      expect(host).toContain(flag);
  }
  expect(native).toContain("safe_relative(path)");
  expect(remote).toContain("file(q.path)");
});

it("历史分支范围只筛选提交，不再维护独立分支侧栏", () => {
  const history = ui("GitHistory");
  expect(history).not.toMatch(/BranchList|setBranches|git-history-branches|历史分支导航|展开分支导航|调整历史分支栏/);
  expect(history).toContain('label="历史分支筛选"');
  expect(history).toContain("choose(branchRef(row))");
  expect(history).toContain("search({ ...filters, branch })");
});
