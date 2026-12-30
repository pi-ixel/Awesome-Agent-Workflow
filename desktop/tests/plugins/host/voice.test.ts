import { afterEach, expect, it, vi } from "vitest";
import { createInvoke } from "../../../src/plugins/host/adapters/invoke.ts";
import { createVoiceHost } from "../../../src/plugins/host/adapters/voice.ts";
import { createLogEntry, Logger } from "../../../src/shared/logging/logger.ts";
import type { LogEntry } from "../../../src/shared/logging/types.ts";

const nativeInvoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: nativeInvoke,
  Channel: class {},
}));

afterEach(() => nativeInvoke.mockReset());

it("语音命令失败时把原始原因写入诊断日志", async () => {
  const entries: LogEntry[] = [];
  const logger = (channel: string) =>
    new Logger(
      {
        log(level, name, message, context) {
          const entry = createLogEntry(
            entries.length,
            level,
            name,
            message,
            context,
          );
          entries.push(entry);
          return entry;
        },
      },
      channel,
    );
  const reason = "current webview is not a WebviewWindow";
  nativeInvoke.mockRejectedValue(reason);
  const voice = createVoiceHost(createInvoke(logger("host")), logger("voice"));

  await expect(voice.devices()).rejects.toBe(reason);
  await expect(voice.control("restart", "")).rejects.toBe(reason);
  await expect(voice.start({}, () => {})).rejects.toBe(reason);

  expect(
    entries
      .filter(({ level }) => level === "error")
      .map(({ context }) => [context.command, context.error]),
  ).toEqual([
    ["voice_devices", reason],
    ["voice_control", reason],
    ["voice_start", reason],
  ]);
});
