import { expect, it } from "vitest";
import {
  compactReviewFolder,
  revealReviewPath,
  reviewFileTree,
} from "../../../src/plugins/git/review/fileTree.ts";

const files = [
  "README.md",
  "src/a/index.ts",
  "src/b/index.ts",
  "src/main.ts",
  "docs/usage.md",
].map((filename) => ({ filename, additions: 1, deletions: 0 }));

it("目录层级和同名文件独立，按树顺序逐个切换文件", () => {
  const { root, ordered } = reviewFileTree(files, "");
  expect([...root.folders.keys()]).toEqual(["src", "docs"]);
  expect([...root.folders.get("src")!.folders.keys()]).toEqual(["a", "b"]);
  expect(root.folders.get("src")?.folders.get("b")?.files[0]?.filename).toBe(
    "src/b/index.ts",
  );
  expect(ordered.map((f) => f.filename)).toEqual([
    "src/a/index.ts",
    "src/b/index.ts",
    "src/main.ts",
    "docs/usage.md",
    "README.md",
  ]);
});
it("筛选只保留匹配路径及祖先，按旧名检索也定位到新文件", () => {
  const { root, ordered } = reviewFileTree(
    [
      ...files,
      {
        filename: "lib/tools/new.ts",
        previous_filename: "old/LEGACY.ts",
        additions: 0,
        deletions: 0,
      },
    ],
    "legacy",
  );
  expect([...root.folders.keys()]).toEqual(["lib"]);
  expect(ordered.map((f) => f.filename)).toEqual(["lib/tools/new.ts"]);
  expect(reviewFileTree(files, "missing").ordered).toEqual([]);
});

it("压缩单链目录，在分支和含直属文件的目录停止，定位只打开目标祖先", () => {
  const paths = [
    "app/src/main/a/b/a.ts",
    "app/src/main/a/b/lib/b.ts",
    "app/src/main/other/c.ts",
  ];
  const { root, folders, ordered } = reviewFileTree(
    paths.map((filename) => ({ filename, additions: 1, deletions: 0 })),
    "",
  );
  const { leaf, name } = compactReviewFolder(root, root.folders.get("app")!);
  expect(name).toBe("app/src/main");
  expect(compactReviewFolder(leaf, leaf.folders.get("a")!).name).toBe("a/b");
  expect(ordered.map((file) => file.filename)).toEqual([
    paths[1],
    paths[0],
    paths[2],
  ]);
  expect([...revealReviewPath(folders, paths[0]!)]).toEqual([
    "app/src/main/a/b/lib",
    "app/src/main/other",
  ]);
  expect(folders.size).toBe(4);
});
