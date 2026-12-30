import { expect, it } from "vitest";
import { parsePatch } from "../../../src/plugins/git/diff/patch.ts";
import {
  bindCommit,
  wholeOnly,
  commitBlock,
  type Picks,
} from "../../../src/plugins/git/review/commitSelection.ts";
import { changeKey } from "../../../src/plugins/git/review/review.ts";
import type { GitChange } from "../../../src/plugins/host/types.ts";

const file: GitChange = {
  path: "b.ts",
  source: "unstaged",
  status: "修改",
  oldPath: null,
  added: 1,
  removed: 1,
};
const other = { ...file, path: "a.ts" };
const patch = "diff --git a/b.ts b/b.ts\n@@ -1 +1 @@\n-private\n+approved\n";
const first = "diff --git a/a.ts b/a.ts\n@@ -4 +4 @@\n-a\n+b\n";
const picks: Picks = new Map([
  [
    changeKey(file),
    { rows: parsePatch(patch).slice(2, 4), included: new Set([1]) },
  ],
  [changeKey(other), null],
]);
const reply = {
  text: first + patch,
  paths: [other.path, file.path],
  head: "abc",
  token: "preview",
  remoteOid: "",
};

it("以主机预览顺序绑定行号，提交建议只读取勾选内容", () => {
  const { files, prompt } = bindCommit(reply, [file, other], picks);
  expect(files).toEqual([
    { path: file.path, staged: false, lines: [7] },
    { path: other.path, staged: false },
  ]);
  expect(prompt).toContain("+approved");
  expect(prompt).toContain(first);
  expect(prompt).not.toContain("-private");
});
it("预览中的内容、路径或行号已变化时拒绝部分提交", () => {
  for (const preview of [
    { ...reply, text: reply.text.replace("approved", "changed") },
    { ...reply, text: reply.text.replace("-1 +1", "-2 +2") },
    { ...reply, paths: ["c.ts", file.path] },
    { ...reply, text: first },
  ])
    expect(() => bindCommit(preview, [file, other], picks)).toThrow("重新勾选");
});
it("同路径已暂存版本优先，二进制、模式、文件增删和末尾无换行仅可整文件提交", () => {
  expect(commitBlock(file, new Set([file.path]))).toContain("已暂存");
  expect(commitBlock({ ...file, source: "staged" }, new Set([file.path]))).toBe(
    "",
  );
  for (const line of [
    "Binary files differ",
    "old mode 100644",
    "new file mode 100644",
    "deleted file mode 100644",
    "\\ No newline at end of file",
  ])
    expect(wholeOnly(patch + line)).toBe(true);
});
