import { expect, it, vi } from "vitest";
import { remoteReads } from "../../../src/plugins/remoteProject/git/remoteReads.ts";

it("SSH 分支只对已跟踪的当前分支统计本地领先与落后", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(
      "refs/heads/main\0*\0origin/main\0/repo\0\nrefs/heads/topic\0 \0origin/topic\0\0",
    )
    .mockResolvedValueOnce("2\t3\n");
  const rows = await remoteReads(read).branches!("repo");
  expect(rows[0]?.tracking).toEqual([2, 3]);
  expect(rows[1]?.tracking).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
});
it("SSH 未设置上游不额外查询，读取统计失败仍能使用分支列表", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce("refs/heads/main\0*\0\0/repo\0")
    .mockResolvedValueOnce("refs/heads/main\0*\0origin/main\0/repo\0")
    .mockRejectedValueOnce(new Error("gone"));
  const view = remoteReads(read);
  expect((await view.branches!("repo"))[0]?.tracking).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect((await view.branches!("repo"))[0]?.name).toBe("main");
  expect(read).toHaveBeenCalledTimes(3);
});
