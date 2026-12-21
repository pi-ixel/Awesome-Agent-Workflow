import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { directorySearch } from "../../../src/plugins/documents/ui/file-tree/directorySearch.ts";
import { useFileSearch } from "../../../src/plugins/documents/ui/file-tree/useFileSearch.ts";
import type { DocumentsService } from "../../../src/plugins/documents/service.ts";

const readDirectory = vi.fn<DocumentsService["directory"]>();
const documents = { directory: readDirectory };
const entry = (path: string, directory = false) => ({
  path,
  name: path.split("/").pop()!,
  directory,
  symlink: false,
});
beforeEach(() => vi.resetAllMocks());

it("先发布根目录再读取同层目录，跳过依赖和链接，切词复用索引", async () => {
  readDirectory.mockImplementation((path) =>
    Promise.resolve({
      entries:
        path === "D:/p"
          ? [
              entry("D:/p/Root.ts"),
              entry("D:/p/node_modules", true),
              { ...entry("D:/p/link", true), symlink: true },
              ...Array.from({ length: 9 }, (_, i) => entry("D:/p/d" + i, true)),
            ]
          : [entry(path + "/green-new.ts")],
      truncated: false,
    }),
  );
  const search = directorySearch(documents, "D:/p");
  let page = await search.page(".ts", 0);
  expect(page.entries.map((e) => e.relativePath)).toEqual(["Root.ts"]);
  expect(readDirectory).toHaveBeenCalledTimes(1);
  let count = 1;
  while (!page.done) {
    page = await search.page(".ts", page.next);
    count += page.entries.length;
  }
  expect(count).toBe(10);
  expect(page.notice).toBeNull();
  expect((await search.page("d8/green", 0)).entries[0]?.relativePath).toBe(
    "d8/green-new.ts",
  );
  expect(readDirectory).toHaveBeenCalledTimes(10);
});

it("保留已读结果，提示单目录截断、读取失败和深度限制", async () => {
  readDirectory.mockImplementation((path) => {
    if (path.endsWith("bad")) throw new Error("denied");
    return Promise.resolve({
      entries:
        path === "D:/p"
          ? [
              entry("D:/p/ok.ts"),
              entry("D:/p/bad", true),
              entry("D:/p/a", true),
            ]
          : [entry(path + "/nested", true)],
      truncated: path === "D:/p",
    });
  });
  const search = directorySearch(documents, "D:/p");
  let page = await search.page("ok", 0);
  expect(page.entries[0]?.relativePath).toBe("ok.ts");
  while (!page.done) page = await search.page("ok", page.next);
  expect(page.notice).toContain("读取失败");
  expect(page.notice).toContain("10000");
  expect(page.notice).toContain("24");
});

it("宽泛查询按需取下一页，换词可以命中 20000 项之后的文件", async () => {
  readDirectory.mockResolvedValue({
    entries: Array.from({ length: 20001 }, (_, i) =>
      entry("D:/p/f" + i + ".ts"),
    ),
    truncated: false,
  });
  const open = vi.fn((root: string) =>
    Promise.resolve(directorySearch(documents, root)),
  );
  const { result, rerender } = renderHook(
    (query: string) =>
      useFileSearch({ open, root: "D:/p", query, refreshVersion: 0 }),
    { initialProps: ".ts" },
  );
  await waitFor(() => expect(result.current.loadMore).toBeDefined());
  expect(result.current.entries).toHaveLength(256);
  act(() => {
    result.current.loadMore?.();
    result.current.loadMore?.();
  });
  await waitFor(() => expect(result.current.entries).toHaveLength(512));
  expect(result.current.entries[256]?.relativePath).toBe("f256.ts");
  rerender("f20000.ts");
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.entries.map((e) => e.relativePath)).toEqual([
    "f20000.ts",
  ]);
  expect(result.current.notice).toBeNull();
  expect(open).toHaveBeenCalledTimes(1);
  expect(readDirectory).toHaveBeenCalledTimes(1);
});

it("并发换词共享在途目录，关闭后忽略晚到的目录", async () => {
  type Result = Awaited<ReturnType<DocumentsService["directory"]>>;
  let resolve!: (value: Result) => void;
  const promise = new Promise<Result>((done) => {
    resolve = done;
  });
  readDirectory.mockReturnValue(promise);
  const search = directorySearch(documents, "D:/p");
  const first = search.page("a", 0),
    second = search.page("b", 0);
  expect(readDirectory).toHaveBeenCalledTimes(1);
  await search.close();
  resolve({ entries: [entry("D:/p/ab")], truncated: false });
  for (const page of await Promise.all([first, second])) {
    expect(page.done).toBe(true);
    expect(page.entries).toEqual([]);
  }
});
