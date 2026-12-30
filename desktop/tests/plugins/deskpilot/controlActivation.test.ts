import { describe, expect, it, vi } from "vitest";
import type { Context } from "cordis";
import {
  apply,
  watchDeskPilotTurns,
} from "../../../src/plugins/deskpilot/index.ts";
import type { DeskPilotHost } from "../../../src/plugins/host/adapters/deskpilot.ts";

// 装配层：真实 watcher、host adapter 与插件生命周期；host/turn 均为测试替身，断层为真实桌面。

const target = (sessionId: string) => ({
  workspacePath: "workspace-a",
  agentKey: "agent-a",
  sessionId,
});

describe("ISS-0127 activation 前端生命周期", () => {
  it("TC-127-F01：两个会话的 ended 只释放各自 activation", async () => {
    const listeners = new Map<string, (event: { type: string }) => void>();
    const releaseControl = vi.fn(() => Promise.resolve(true));
    const releaseLease = vi.fn(() => Promise.resolve());
    const host = { releaseControl, releaseLease } as unknown as DeskPilotHost;
    const sessions = {
      watchTurns: vi.fn(
        (
          target: { sessionId: string | null },
          listener: (event: { type: string }) => void,
        ) => {
          if (target.sessionId) listeners.set(target.sessionId, listener);
          return () => {};
        },
      ),
    };
    watchDeskPilotTurns(
      host,
      sessions as unknown as Context["project"]["sessions"],
      target("A"),
      vi.fn(),
      "A1",
    );
    watchDeskPilotTurns(
      host,
      sessions as unknown as Context["project"]["sessions"],
      target("B"),
      vi.fn(),
      "B1",
    );

    listeners.get("A")!({ type: "ended" });
    listeners.get("B")!({ type: "ended" });

    await vi.waitFor(() => expect(releaseControl).toHaveBeenCalledTimes(2));
    expect(releaseControl).toHaveBeenNthCalledWith(1, "A", "A1");
    expect(releaseControl).toHaveBeenNthCalledWith(2, "B", "B1");
  });

  it("TC-127-F02：重复 active、旧 ended 和 dispose 互不误伤", async () => {
    const listeners = new Map<
      string,
      Array<(event: { type: string }) => void>
    >();
    const releaseControl = vi.fn(() => Promise.resolve(true));
    const releaseLease = vi.fn(() => Promise.resolve());
    const unsubscribe = vi.fn();
    const host = { releaseControl, releaseLease } as unknown as DeskPilotHost;
    const sessions = {
      watchTurns: vi.fn(
        (
          target: { sessionId: string | null },
          listener: (event: { type: string }) => void,
        ) => {
          if (!target.sessionId) return unsubscribe;
          const current = listeners.get(target.sessionId) ?? [];
          current.push(listener);
          listeners.set(target.sessionId, current);
          return unsubscribe;
        },
      ),
    };
    const typedSessions = sessions as unknown as Context["project"]["sessions"];
    watchDeskPilotTurns(host, typedSessions, target("A"), vi.fn(), "A1");
    watchDeskPilotTurns(host, typedSessions, target("A"), vi.fn(), "A1");
    watchDeskPilotTurns(host, typedSessions, target("A"), vi.fn(), "A2");

    expect(sessions.watchTurns).toHaveBeenCalledTimes(2);
    listeners.get("A")![0]!({ type: "ended" });
    await Promise.resolve();
    expect(releaseControl).not.toHaveBeenCalled();
  });

  it("TC-127-F03：Esc 使用 takeoverActive 且 dispose 释放监听", async () => {
    const takeoverActive = vi.fn(() => Promise.resolve());
    const takeover = vi.fn(() => Promise.resolve());
    const releaseEscape = vi.fn();
    let onEscape: ((sessionId: string) => void) | undefined;
    let onLease:
      | ((event: {
          session_id: string;
          active: boolean;
          paused: boolean;
        }) => void)
      | undefined;
    const native = {
      takeoverActive,
      takeover,
      onEscape: vi.fn((listener: (sessionId: string) => void) => {
        onEscape = listener;
        return Promise.resolve(releaseEscape);
      }),
      onLease: vi.fn(
        (
          listener: (event: {
            session_id: string;
            active: boolean;
            paused: boolean;
          }) => void,
        ) => {
          onLease = listener;
          return Promise.resolve(() => {});
        },
      ),
      onTakeover: vi.fn(() => Promise.resolve(() => {})),
      releaseLease: vi.fn(() => Promise.resolve()),
      shutdown: vi.fn(() => Promise.resolve()),
    } as unknown as DeskPilotHost;
    const disposers: Array<(() => void) | undefined> = [];
    const ctx = {
      provide: vi.fn(),
      inject: vi.fn(),
      effect: vi.fn((setup: () => (() => void) | undefined) => {
        disposers.push(setup());
      }),
      host: { deskpilot: native },
      project: {
        sessions: {
          registerSessionTools: vi.fn(() => () => {}),
          watchTurns: vi.fn(() => () => {}),
        },
        conversation: { cancel: vi.fn() },
      },
      workbench: { register: vi.fn() },
      diagnostics: { createLogger: vi.fn(() => ({ warn: vi.fn() })) },
      configuration: {
        register: vi.fn(() => ({
          read: vi.fn(() => ({ deskpilotEnabled: true })),
          update: vi.fn(),
          dispose: vi.fn(),
        })),
      },
    } as unknown as Context;

    apply(ctx);
    onLease!({ session_id: "session-a", active: true, paused: false });
    onEscape!("session-a");
    await Promise.resolve();

    expect(takeoverActive).toHaveBeenCalledTimes(1);
    expect(takeover).not.toHaveBeenCalled();
    for (const dispose of disposers) dispose?.();
    await vi.waitFor(() => expect(releaseEscape).toHaveBeenCalledTimes(1));
  });
});
