import { beforeEach, expect, it, vi } from "vitest";
import { invoke as nativeInvoke } from "@tauri-apps/api/core";
import {
  createInvoke,
  isQuietHostCommand,
} from "../../../src/plugins/host/adapters/invoke.ts";
import { LogSink } from "../../../src/plugins/diagnostics/capture/logSink.ts";
import type { ExitDiagnostics } from "../../../src/plugins/host/types.ts";
import { DesktopHost } from "../../../src/plugins/host/lifecycle/runtime.ts";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const logs = new LogSink();
const invoke = createInvoke(logs.createLogger("host"));
beforeEach(() => {
  vi.clearAllMocks();
  logs.setLevel("info");
  logs.clear();
});
it("原生调用保持参数和返回值，日志只包含定位元信息", async () => {
  const args = {
    path: "D:/project/file.md",
    content: "private file body",
    token: "private credential",
  };
  vi.mocked(nativeInvoke).mockResolvedValue({ content: "private response" });
  expect(await invoke("update_check", args)).toEqual({
    content: "private response",
  });
  expect(nativeInvoke).toHaveBeenCalledWith("update_check", args);
  // info 级别下生命周期命令仅记 1 条完成日志，不额外写操作开始。
  const entries = logs.snapshot();
  expect(entries).toHaveLength(1);
  expect(entries[0]?.context.path).toBe(args.path);
  expect(entries[0]?.context.stage).toBe("success");
  expect(JSON.stringify(entries)).not.toMatch(
    /private file body|private credential|private response/,
  );

  // debug 级别下记录开始与完成成对日志。
  logs.setLevel("debug");
  logs.clear();
  await invoke("update_check", args);
  const debugEntries = logs.snapshot();
  expect(debugEntries).toHaveLength(2);
  expect(debugEntries[0]?.context.operationId).toBe(
    debugEntries[1]?.context.operationId,
  );
});
it("高频命令快速成功不刷公共日志，慢调用与失败仍记录", async () => {
  logs.setLevel("debug");
  logs.clear();
  vi.mocked(nativeInvoke).mockResolvedValue({ ok: true });
  const quietSamples = [
    "supervisor_docs_list",
    "supervisor_ledger_append",
    "supervisor_home",
    "browser_set_bounds",
    "browser_set_occlusion",
    "pty_write",
    "acp_stdin_write",
    "session_record_read",
    "panel_git_status",
    "panel_preview",
    "turn_changes",
  ];
  for (const command of quietSamples) {
    expect(isQuietHostCommand(command)).toBe(true);
    await invoke(command, { path: "D:/project" });
  }
  expect(logs.snapshot()).toEqual([]);

  // 慢调用（>= 1000ms）必须记录 warn。
  const nowSpy = vi
    .spyOn(performance, "now")
    .mockReturnValueOnce(100)
    .mockReturnValueOnce(1350);
  try {
    await invoke("supervisor_docs_list", { query: {} });
  } finally {
    nowSpy.mockRestore();
  }
  expect(logs.snapshot()).toHaveLength(1);
  expect(logs.snapshot()[0]).toMatchObject({
    level: "warn",
    message: "操作耗时较长",
    context: { command: "supervisor_docs_list", stage: "slow" },
  });

  // 失败依然记录 error。
  vi.mocked(nativeInvoke).mockRejectedValueOnce(new Error("sqlite locked"));
  await expect(invoke("supervisor_ledger_append", { line: "x" })).rejects.toThrow(
    "sqlite locked",
  );
  expect(logs.snapshot().at(-1)).toMatchObject({
    level: "error",
    context: { command: "supervisor_ledger_append", error: "Error: sqlite locked" },
  });
});
it("非零退出码记录失败，异常继续传播", async () => {
  vi.mocked(nativeInvoke).mockResolvedValue({
    code: 1,
    stderr: "not recorded",
  });
  await invoke("run_command", { program: "tool", args: ["secret"] });
  expect(logs.snapshot().at(-1)?.level).toBe("warn");
  vi.mocked(nativeInvoke).mockRejectedValue(new Error("missing file"));
  await expect(invoke("panel_preview", { path: "missing" })).rejects.toThrow(
    "missing file",
  );
  expect(logs.snapshot().at(-1)?.context.error).toContain("missing file");
});

it.each(["force_close", "update_install"] as const)(
  "%s 等待诊断落盘后再执行原生命令",
  async (command) => {
    let complete!: () => void;
    const flush = vi.fn<ExitDiagnostics>().mockImplementation(() => new Promise<void>((resolve) => {
      complete = resolve;
    }));
    const sink = new LogSink(1, "info");
    const unsubscribe = sink.subscribeEntry(() => sink.clear());
    const host = new DesktopHost({ createLogger: sink.createLogger });
    host.registerExitDiagnostics(flush);
    vi.mocked(nativeInvoke).mockResolvedValueOnce(undefined);
    const call = command === "force_close" ? host.window.forceClose() : host.updates.install();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith(expect.objectContaining({
      channel: "host",
      context: expect.objectContaining({ command, stage: "start" }) as unknown,
    }));
    expect(sink.snapshot()).toEqual([]);
    expect(nativeInvoke).not.toHaveBeenCalled();
    complete();
    await call;
    expect(nativeInvoke).toHaveBeenCalledWith(command);
    unsubscribe();
    await host.dispose();
  },
);
