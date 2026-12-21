import { expect, it, vi } from "vitest";
import { remoteReads } from "../../../src/plugins/remoteProject/git/remoteReads.ts";

it("SSH 单次查询当前和其他分支的跟踪数、工作树目录，跳过符号引用", async () => {
  const read = vi
    .fn()
    .mockResolvedValue(
      [
        "refs/heads/main\0*\0origin/main\0/repo\0\0ahead 2, behind 3",
        "refs/heads/topic\0 \0origin/topic\0/another path\0\0behind 1",
        "refs/remotes/origin/HEAD\0 \0\0\0refs/remotes/origin/main\0",
      ].join("\n"),
    );
  const rows = await remoteReads(read).branches!("repo");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    tracking: [2, 3],
    worktree: null,
    occupied: false,
  });
  expect(rows[1]).toMatchObject({
    tracking: [0, 1],
    worktree: "/another path",
    occupied: true,
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(
    "repo",
    expect.stringContaining("LC_ALL=C git for-each-ref"),
  );
});
it("SSH 区分同步、无上游和引用已失效，不逐条读取", async () => {
  const read = vi
    .fn()
    .mockResolvedValue(
      [
        "refs/heads/a\0 \0origin/a\0\0\0",
        "refs/heads/b\0 \0\0\0\0",
        "refs/heads/c\0 \0origin/c\0\0\0gone",
      ].join("\n"),
    );
  expect(
    (await remoteReads(read).branches!("repo")).map((b) => b.tracking),
  ).toEqual([[0, 0], null, null]);
  expect(read).toHaveBeenCalledTimes(1);
});
