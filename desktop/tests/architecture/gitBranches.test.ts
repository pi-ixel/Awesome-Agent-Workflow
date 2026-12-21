import { readFileSync } from "node:fs";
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
