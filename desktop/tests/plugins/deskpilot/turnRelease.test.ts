import { describe, expect, it, vi } from "vitest";
import type { Context } from "cordis";
import { watchDeskPilotTurns } from "../../../src/plugins/deskpilot/index.ts";
import type { DeskPilotHost } from "../../../src/plugins/host/adapters/deskpilot.ts";

describe("DeskPilot 回合结束释放接管", () => {
  it("ended 只释放当前会话并返回原订阅取消函数", async () => {
    const listeners = new Map<string, (event: { type: string }) => void>();
    const releaseLease = vi.fn(() => Promise.resolve());
    const unsubscribe = vi.fn();
    const sessions = {
      watchTurns: vi.fn(
        (sessionId: string, listener: (event: { type: string }) => void) => {
          listeners.set(sessionId, listener);
          return unsubscribe;
        },
      ),
    };
    watchDeskPilotTurns(
      { releaseLease } as unknown as DeskPilotHost,
      sessions as unknown as Context["project"]["sessions"],
      "session-a",
      vi.fn(),
    );

    expect(sessions.watchTurns).toHaveBeenCalledWith(
      "session-a",
      expect.any(Function),
    );
    listeners.get("session-a")!({ type: "started" });
    expect(releaseLease).not.toHaveBeenCalled();
    listeners.get("session-a")!({ type: "ended" });
    await vi.waitFor(() =>
      expect(releaseLease).toHaveBeenCalledWith("session-a"),
    );
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});
