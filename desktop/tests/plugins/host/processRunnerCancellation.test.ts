import { expect, it } from "vitest";
import { createTauriProcessRunner } from "../../../src/plugins/host/process/processRunner.ts";
import type { NativeInvoke } from "../../../src/plugins/host/adapters/invoke.ts";
import type { CliRunResult } from "../../../src/plugins/host/types.ts";

it("已取消的命令不会提交给原生宿主", async () => {
  const controller = new AbortController();
  controller.abort();
  let count = 0;
  const invoke: NativeInvoke = () => {
    count++;
    return Promise.reject(new Error("不应调用"));
  };
  const result = await createTauriProcessRunner(invoke).run({
    command: ["node", "-e", ""],
    signal: controller.signal,
  });
  expect(result.failure).toBe("cancelled");
  expect(count).toBe(0);
});
it("执行中取消使用同一个操作标识，并等待原生确认结果", async () => {
  const controller = new AbortController();
  const calls: { command: string; id: unknown }[] = [];
  let finish: ((value: CliRunResult) => void) | undefined;
  const invoke: NativeInvoke = <T>(
    command: string,
    args?: Parameters<NativeInvoke>[1],
  ) => {
    calls.push({
      command,
      id: args && "operationId" in args ? args.operationId : undefined,
    });
    if (command === "cancel_command") {
      finish?.({
        ok: false,
        code: -1,
        stdout: "",
        stderr: "cancelled",
        failure: "cancelled",
        durationMs: 1,
      });
      return Promise.resolve(undefined as T);
    }
    return new Promise<T>((resolve) => {
      finish = (value) => resolve(value as T);
    });
  };
  const result = createTauriProcessRunner(invoke).run({
    command: ["node", "-e", "setTimeout(()=>{},30000)"],
    signal: controller.signal,
  });
  controller.abort();
  expect((await result).failure).toBe("cancelled");
  expect(calls.map((call) => call.command)).toEqual([
    "run_cancellable_command",
    "cancel_command",
  ]);
  expect(calls[0]?.id).toBe(calls[1]?.id);
});
