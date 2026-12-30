import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
const read = (path: string) => readFileSync(path, "utf8");
const panel = read("src/plugins/git/ui/StashPanel.tsx");

it("Git 临时保存与工作树、远程仓库共用工具栏、筛选和行级菜单", () => {
  for (const component of [
    "GitListActions",
    "GitListHeader",
    "GitRowMenu",
    "GitConfirmationDialog",
    "NavigationRow",
  ])
    expect(panel).toContain("<" + component);
  expect(panel).toMatch(/useGitFilters\("stash",/);
  expect(panel).not.toMatch(/<(?:button|select|dialog)\b|createPortal\(/);
  const tabs = read("src/plugins/git/ui/GitPanel.tsx");
  const toolbar = read("src/plugins/git/ui/GitToolbar.tsx");
  expect(tabs).not.toMatch(/value:\s*"(remote|stash|trees)"/);
  expect(tabs).toContain('appearance="sliding-underline"');
  for (const label of [
    "查看全部分支",
    "查看全部工作树",
    "临时保存",
    "远程仓库",
  ])
    expect(toolbar).toContain(label);
  expect(tabs).toMatch(/tab\(main\)/);
  expect(
    tabs + panel + read("src/plugins/git/ui/GitActions.tsx"),
  ).not.toContain("搁置");
});

it("临时保存只直接查询清单和单条差异，写入经过 GitActions 的会话与写锁保护", () => {
  expect(panel).not.toMatch(
    /(?:panelService|invoke\(|\.gitAction\(|plugins\/host\/adapters)/,
  );
  expect(panel.match(/\bexecute\(/g)).toHaveLength(2);
  expect(panel).toMatch(/execute\(\{\s*kind:\s*"stashes"/);
  expect(panel).toMatch(/execute\(\{\s*kind:\s*"stash",\s*step:\s*"preview"/);
  expect(panel).toMatch(/run\(\{\s*kind:\s*"stashSave"/);
  expect(panel).toMatch(/run\(\{\s*kind:\s*"stash",/);
  expect(read("src/plugins/git/diff/stash.ts")).toContain('from "./patch.ts"');
  expect(panel).toContain("shared/ui/diffStyles.ts");
});
