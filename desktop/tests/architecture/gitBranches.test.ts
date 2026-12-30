import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

const source = (file: string) =>
  readFileSync("src/plugins/git/ui/" + file + ".tsx", "utf8");
it("分支页复用 Git 工作区的筛选、列表和菜单，写操作统一经过分支意图", () => {
  const code = source("BranchPanel");
  for (const shared of [
    "GitListHeader",
    "GitListActions",
    "GitRowMenu",
    "NavigationRow",
    "ModalShell",
  ])
    expect(code).toContain("<" + shared);
  expect(code).toContain('useGitFilters("branches")');
  expect(code).not.toMatch(/<(button|select|dialog)\b|createPortal\(/);
  expect(code.match(/query\.execute\(\{\s*kind:\s*"[^"]+"/g)).toEqual([
    expect.stringContaining('"worktreeOpen"'),
  ]);
  expect(source("GitPanel")).toContain("<BranchPanel");
});
it("远程分支、关联分支、管理页和两个仓库菜单共用线框云图标", () => {
  for (const file of [
    "BranchPanel",
    "GitEntry",
    "GitToolbar",
    "GitHistory",
    "RemotePanel",
  ]) {
    expect(source(file), file).toContain("CloudIcon");
    expect(source(file), file).not.toContain("GlobeIcon");
  }
  expect(readFileSync("src/shared/ui/BranchSelect.tsx", "utf8")).toContain(
    "CloudIcon",
  );
});

it("手动获取统一经弹窗确认，远程操作共享表单、清理选项和折叠控件", () => {
  const actions = source("GitActions"),
    pull = source("PullForm"),
    batch = source("GitBatch");
  expect(actions).not.toMatch(/directFetch|onRemoteRead/);
  expect(source("GitToolbar")).not.toContain("获取并清理失效引用");
  for (const form of [actions, pull, batch])
    expect(form).toContain("<GitField");
  for (const form of [actions, batch]) expect(form).toContain("<PruneChoice");
  expect(pull).toContain("<Disclosure");
  expect(pull).not.toMatch(/<(select|summary)\b/);
  expect(batch).toContain("<SegmentedControl");
});

it("Git 表单和二次确认统一标题、关闭操作和安全确认组件", () => {
  const dialogs = source("GitDialog");
  expect(dialogs).toContain("<ConfirmationDialog");
  expect(dialogs).toContain("<GitDialogHeader");
  for (const file of [
    "GitActions",
    "GitBatch",
    "GitHistory",
    "RemotePanel",
    "WorktreeDialog",
    "BranchPanel",
  ]) {
    expect(source(file), file).toContain("<GitDialogHeader");
  }
  for (const file of [
    "GitActions",
    "WorktreePicker",
    "RemotePanel",
    "StashPanel",
  ]) {
    expect(source(file), file).toContain("<GitConfirmationDialog");
    expect(source(file), file).not.toMatch(
      /<ConfirmationDialog|window\.confirm\(/,
    );
  }
  for (const file of [
    "GitActions",
    "WorktreeDialog",
    "RemotePanel",
    "BranchStart",
    "PullForm",
  ])
    expect(source(file), file).toContain("<GitField");
});

it("新增 Git 弹窗不可绕开公共标题、二次确认和模态焦点管理", () => {
  for (const file of readdirSync("src/plugins/git/ui").filter(
    (f) => f.endsWith(".tsx") && f !== "GitDialog.tsx",
  )) {
    const code = source(file.slice(0, -4));
    expect(code, file).not.toMatch(
      /<ConfirmationDialog\b|<(?:dialog|summary)\b|window\.confirm\s*\(/,
    );
    const shells = code.match(/<ModalShell\b/g)?.length ?? 0;
    if (shells)
      expect(
        code.match(/<GitDialogHeader\b/g)?.length ?? 0,
        file,
      ).toBeGreaterThanOrEqual(shells);
  }
});

it("Git 预览统一走变更页的差异组件，禁止直接展示补丁和记录协议",()=>{
 for(const file of ["GitActions","GitHistory","StashPanel","GitBatch","RemoteFields"]){
  expect(source(file)).toContain("<GitOutput");
 }
 for(const file of ["GitOutput","GitActions","HistoryFiles"])expect(source(file)).toContain("<GitReviewDiff");
 for(const file of ["GitPanel","StashPanel"])expect(source(file)).toContain("<PatchBody");
 for(const file of readdirSync("src/plugins/git/ui").filter(f=>f.endsWith(".tsx"))){
  for(const [block] of source(file.slice(0,-4)).matchAll(/<pre\b[^>]*>[\s\S]*?<\/pre>/g))
   expect(block,file).not.toMatch(/preview|\.patch|detail|\.raw|\{info\}|results\[|files\.join/);
 }
});
