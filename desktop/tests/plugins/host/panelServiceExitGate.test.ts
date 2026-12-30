/**
 * Host 退出闸测试：确认关闭置位后，面板
 * RPC 以取消结束，原生端不会启动新的 Git 进程。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Context } from "cordis";
import * as hostPlugin from "../../../src/plugins/host/index.ts";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

let root: Context;
beforeEach(() => {
  root = new Context();
});
afterEach(async () => {
  await root.fiber.dispose();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("退出收口闸", () => {
  it("置位后面板 RPC 以取消结束并跳过 invoke", async () => {
    await root.plugin(hostPlugin);
    expect(root.host.exitGate.isExiting()).toBe(false);
    root.host.exitGate.begin();
    expect(root.host.exitGate.isExiting()).toBe(true);
    await expect(root.host.git.status("D:/demo")).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("blocks new watches during shutdown but unregisters an existing native watch", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    await root.plugin(hostPlugin);
    const unlisten = vi.fn();
    vi.mocked(listen).mockResolvedValue(unlisten);
    vi.mocked(invoke).mockResolvedValue(17);
    const paths = [{ path: "D:/demo", recursive: false }];
    const release = await root.host.files.watch(paths, vi.fn(), vi.fn());
    root.host.exitGate.begin();
    release();
    release();
    await root.host.files.watch(paths, vi.fn(), vi.fn());
    expect(unlisten).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenNthCalledWith(1, "panel_watch", { paths });
    expect(invoke).toHaveBeenNthCalledWith(2, "panel_unwatch", { id: 17 });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(listen).toHaveBeenCalledOnce();
  });

  it("keeps exit ownership local to one Host instance across roots and reinstall", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const otherRoot = new Context();
    try {
      const fiber = await root.plugin(hostPlugin);
      await otherRoot.plugin(hostPlugin);
      const previous = root.host.exitGate;
      const releasePrevious = previous.begin();
      expect(releasePrevious).toBeTypeOf("function");
      expect(previous.begin()).toBeUndefined();
      expect(otherRoot.host.exitGate.isExiting()).toBe(false);
      await otherRoot.host.git.status("D:/other-root");

      await fiber.dispose();
      await root.plugin(hostPlugin);
      const current = root.host.exitGate;
      expect(current.isExiting()).toBe(false);
      await root.host.git.status("D:/reinstalled");
      const releaseCurrent = current.begin();
      releasePrevious?.();
      expect(current.isExiting()).toBe(true);
      releaseCurrent?.();
      expect(current.isExiting()).toBe(false);
      expect(vi.mocked(invoke).mock.calls).toEqual([
        ["panel_git_status", { project: "D:/other-root" }],
        ["panel_git_status", { project: "D:/reinstalled" }],
      ]);
    } finally {
      await otherRoot.fiber.dispose();
    }
  });
});

it("本地目录跨一万条后仍可取到尾项，换代则关闭游标且不读取下一页", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  await root.plugin(hostPlugin);
  const entry = (name: string) => ({ name, directory: false, symlink: false, path: "D:/demo/" + name });
  const first = {
    entries: Array.from({ length: 10000 }, (_, n) => entry("A" + n)),
    truncated: false,
    cursor: 27,
  };
  vi.mocked(invoke)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ entries: [entry("Z-tail.java"), { ...entry("Z-folder"), directory: true }], truncated: false });
  const result = await root.host.files.directory("D:/demo");
  expect(result.entries).toHaveLength(10002);
  expect(result.entries[0]?.name).toBe("Z-folder");
  expect(result.entries.at(-1)?.path).toBe("D:/demo/Z-tail.java");
  expect(result.truncated).toBe(false);
  expect(invoke).toHaveBeenLastCalledWith("panel_directory", expect.objectContaining({ cursor: 27 }));
  vi.mocked(invoke).mockClear().mockResolvedValueOnce(first);
  // 目录结果在退出之后才送达。
  const pending = root.host.files.directory("D:/demo");
  root.host.exitGate.begin();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("panel_directory", expect.objectContaining({ cursor: 27, close: true }));
});

it("最后一页到达后排序前仍可取消，不发布过期目录", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  await root.plugin(hostPlugin);
  const entry = { path: "D:/demo/b", name: "b", directory: false, symlink: false };
  vi.mocked(invoke)
    .mockResolvedValueOnce({ entries: Array.from({ length: 1024 }, () => entry), cursor: 13 })
    .mockResolvedValueOnce({ entries: [entry] });
  let current = true;
  const pending = root.host.files.directory("D:/demo", () => current);
  // 本次任务中两次 IPC 均立即返回，下一次任务取消尚未发布的排序结果。
  setTimeout(() => { current = false; }, 0);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).toHaveBeenCalledTimes(2);
});
