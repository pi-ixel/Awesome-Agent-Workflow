import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  createDeskPilotSessionTools,
  deskPilotApprovalToolCall,
} from "../../../src/plugins/deskpilot/session/sessionTools.ts";
import { resolveAutoPermission } from "../../../src/plugins/project/interactions/permissionPolicy.ts";
import { Logger } from "../../../src/shared/logging/logger.ts";
import type {
  DeskPilotApproval,
  DeskPilotHost,
  DeskPilotTakeoverEvent,
} from "../../../src/plugins/host/adapters/deskpilot.ts";
import type {
  SessionTarget,
  SessionToolContext,
} from "../../../src/plugins/project/service.ts";

const eventListeners = vi.hoisted(
  () =>
    new Map<
      string,
      Set<(event: { payload: unknown }) => void | Promise<void>>
    >(),
);

function hostDouble(): DeskPilotHost {
  const allowedApps = new Set<string>();
  return {
    provision: vi.fn((sessionId: string) =>
      Promise.resolve({
        name: "deskpilot",
        url: "http://127.0.0.1:43123/mcp",
        headers: { Authorization: `Bearer token-for-${sessionId}` },
      }),
    ),
    retire: vi.fn(() => Promise.resolve()),
    decideApproval: vi.fn(() => Promise.resolve()),
    takeover: vi.fn(() => Promise.resolve()),
    beginTurn: vi.fn(() => Promise.resolve()),
    releaseLease: vi.fn(() => Promise.resolve()),
    resume: vi.fn(() => Promise.resolve()),
    rebind: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve({ running: true, sessions: 1 })),
    exportAudit: vi.fn(() => Promise.resolve("C:/audit/session.jsonl")),
    cleanupAudit: vi.fn(() => Promise.resolve()),
    upgrade: vi.fn(() => Promise.resolve()),
    shutdown: vi.fn(() => Promise.resolve()),
    revoke: vi.fn(() => Promise.resolve()),
    listAllowedApps: vi.fn(() => Promise.resolve([...allowedApps])),
    addAllowedApp: vi.fn((process: string) => {
      allowedApps.add(process);
      return Promise.resolve();
    }),
    removeAllowedApp: vi.fn((process: string) => {
      allowedApps.delete(process);
      return Promise.resolve();
    }),
    onApproval: vi.fn(
      (listener: (approval: DeskPilotApproval) => void | Promise<void>) => {
        const wrapped = (event: { payload: unknown }) =>
          listener(event.payload as DeskPilotApproval);
        const entries = eventListeners.get("deskpilot://approval") ?? new Set();
        entries.add(wrapped);
        eventListeners.set("deskpilot://approval", entries);
        return Promise.resolve(() => {
          entries.delete(wrapped);
        });
      },
    ),
    onLease: vi.fn(() => Promise.resolve(() => {})),
    onTakeover: vi.fn((listener: (event: DeskPilotTakeoverEvent) => void) => {
      const wrapped = (event: { payload: unknown }) =>
        listener(event.payload as DeskPilotTakeoverEvent);
      const entries = eventListeners.get("deskpilot://takeover") ?? new Set();
      entries.add(wrapped);
      eventListeners.set("deskpilot://takeover", entries);
      return Promise.resolve(() => {
        entries.delete(wrapped);
      });
    }),
    onEscape: vi.fn(() => Promise.resolve(() => {})),
  };
}

function context(
  sessionId: string | null,
  requestPermission?: SessionToolContext["requestPermission"],
  getApprovalMode?: SessionToolContext["getApprovalMode"],
) {
  return {
    workspacePath: "D:/project",
    agentKey: "chrys",
    agentId: "chrys",
    sessionId,
    agent: null,
    getApprovalMode,
    requestPermission,
  };
}

function approval(
  sessionId: string,
  approvalId = "approval-1",
): DeskPilotApproval {
  return {
    approval_id: approvalId,
    session_id: sessionId,
    tool: "takeover",
    process: "notepad.exe",
    level: "L2",
  };
}

async function emit(payload: DeskPilotApproval) {
  for (const listener of eventListeners.get("deskpilot://approval") ?? []) {
    await listener({ payload });
  }
}

async function emitTakeover(sessionId: string) {
  for (const listener of eventListeners.get("deskpilot://takeover") ?? []) {
    await listener({ payload: { session_id: sessionId, paused: false } });
  }
}

beforeEach(() => eventListeners.clear());
afterEach(() => vi.restoreAllMocks());

describe("DeskPilot ACP 会话身份与审批", () => {
  it("既有会话只 provision 和 retire 一次，不经过 pending rebind", async () => {
    const host = hostDouble();
    const disposers: (() => Promise<void>)[] = [];
    const provider = createDeskPilotSessionTools(host);
    const servers = await provider({
      ...context("session-a"),
      onDispose: (release) => disposers.push(release),
    });

    expect(host.provision).toHaveBeenCalledTimes(1);
    expect(host.provision).toHaveBeenCalledWith("session-a");
    expect(host.rebind).not.toHaveBeenCalled();
    expect(servers).toHaveLength(1);
    expect(disposers).toHaveLength(1);
    await disposers[0]!();
    expect(host.retire).toHaveBeenCalledTimes(1);
    expect(host.retire).toHaveBeenCalledWith("session-a");
  });

  it("新会话只 provision 一次，建立后 rebind，销毁时只回收真实会话", async () => {
    const host = hostDouble();
    const disposers: (() => Promise<void>)[] = [];
    let establish: ((sessionId: string) => void) | undefined;
    const provider = createDeskPilotSessionTools(host);
    await provider({
      ...context(null),
      onEstablished: (listener) => {
        establish = listener;
      },
      onDispose: (release) => disposers.push(release),
    });

    expect(host.provision).toHaveBeenCalledTimes(1);
    const pending = vi.mocked(host.provision).mock.calls[0]![0];
    expect(pending).toMatch(/^pending:/);
    establish!("session-new");
    await vi.waitFor(() =>
      expect(host.rebind).toHaveBeenCalledWith(pending, "session-new"),
    );
    expect(disposers).toHaveLength(1);
    await disposers[0]!();
    expect(host.retire).toHaveBeenCalledTimes(1);
    expect(host.retire).toHaveBeenCalledWith("session-new");
  });

  it("正式会话建立前不审批，建立后绑定，销毁后忽略迟到审批", async () => {
    const host = hostDouble();
    let establish: ((sessionId: string) => void) | undefined;
    let release: (() => Promise<void>) | undefined;
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)({
      ...context(null, requestPermission),
      onEstablished: (listener) => {
        establish = listener;
      },
      onDispose: (listener) => {
        release = listener;
      },
    });
    const pending = vi.mocked(host.provision).mock.calls[0]![0];
    await emit(approval(pending, "approval-before-establish"));
    expect(requestPermission).not.toHaveBeenCalled();

    establish!("session-new");
    await vi.waitFor(() =>
      expect(host.rebind).toHaveBeenCalledWith(pending, "session-new"),
    );
    await emit(approval("session-new", "approval-established"));
    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-established",
      true,
      "session-new",
    );

    await release!();
    await emit(approval("session-new", "approval-late"));
    expect(host.decideApproval).toHaveBeenCalledTimes(1);
    expect(host.retire).toHaveBeenCalledWith("session-new");
  });

  it("sidecar 关闭后下一轮 started 自动重新 provision", async () => {
    const host = hostDouble();
    let turnListener: ((event: { type: string }) => void) | undefined;
    const watchTurns = vi.fn(
      (_target: SessionTarget, listener: (event: { type: string }) => void) => {
        turnListener = listener;
        return () => {};
      },
    );
    await createDeskPilotSessionTools(
      host,
      () => true,
      watchTurns,
    )(context("session-a"));
    expect(host.provision).toHaveBeenCalledTimes(1);
    turnListener!({ type: "ended" });
    expect(host.provision).toHaveBeenCalledTimes(1);
    turnListener!({ type: "started" });
    await vi.waitFor(() => expect(host.provision).toHaveBeenCalledTimes(2));
  });

  it("审批只进入所属 ACP 会话", async () => {
    const requestA = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    const requestB = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    const hostA = hostDouble();
    const hostB = hostDouble();
    await createDeskPilotSessionTools(hostA)(context("session-a", requestA));
    await createDeskPilotSessionTools(hostB)(context("session-b", requestB));

    await emit(approval("session-a"));

    expect(requestA).toHaveBeenCalledTimes(1);
    expect(requestB).not.toHaveBeenCalled();
    expect(hostA.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      true,
      "session-a",
    );
    expect(hostB.decideApproval).not.toHaveBeenCalled();
  });

  it("自动放行把应用加入 Computer Use 清单", async () => {
    const host = hostDouble();
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, () => "auto-allow"),
    );
    await emit(approval("session-a"));

    expect(host.addAllowedApp).toHaveBeenCalledWith(
      "notepad.exe",
      "auto-allow",
    );
    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      true,
      "session-a",
      "auto-allow",
    );
    expect(
      resolveAutoPermission(
        "auto-allow",
        deskPilotApprovalToolCall(approval("session-a")).options,
      ),
    ).toEqual({ outcome: "selected", optionId: "allow" });
  });

  it("每次询问手动允许后写入应用清单", async () => {
    const host = hostDouble();
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, () => "ask"),
    );
    await emit(approval("session-a"));

    expect(host.addAllowedApp).toHaveBeenCalledWith("notepad.exe", "ask");
    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      true,
      "session-a",
      "ask",
    );
    expect(
      resolveAutoPermission(
        "ask",
        deskPilotApprovalToolCall(approval("session-a")).options,
      ),
    ).toBeNull();
  });

  it("同一会话运行中切换权限模式时读取最新值", async () => {
    const host = hostDouble();
    let mode: "ask" | "auto-allow" = "auto-allow";
    const getApprovalMode = vi.fn(() => mode);
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, getApprovalMode),
    );

    await emit(approval("session-a", "approval-auto-1"));
    mode = "ask";
    await emit(approval("session-a", "approval-ask"));
    mode = "auto-allow";
    await emit(approval("session-a", "approval-auto-2"));

    expect(requestPermission).toHaveBeenCalledTimes(3);
    expect(host.addAllowedApp).toHaveBeenCalledTimes(1);
    expect(host.decideApproval).toHaveBeenNthCalledWith(
      1,
      "approval-auto-1",
      true,
      "session-a",
      "auto-allow",
    );
    expect(host.decideApproval).toHaveBeenNthCalledWith(
      2,
      "approval-ask",
      true,
      "session-a",
      "ask",
    );
    expect(host.decideApproval).toHaveBeenNthCalledWith(
      3,
      "approval-auto-2",
      true,
      "session-a",
      "auto-allow",
    );
  });

  it("L3 在自动放行模式直接允许并写入应用清单", async () => {
    const host = hostDouble();
    const highRisk = { ...approval("session-a"), level: "L3" };
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );

    expect(
      resolveAutoPermission(
        "auto-allow",
        deskPilotApprovalToolCall(highRisk).options,
      ),
    ).toEqual({ outcome: "selected", optionId: "allow" });

    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, () => "auto-allow"),
    );
    await emit(highRisk);

    expect(host.addAllowedApp).toHaveBeenCalledWith(
      "notepad.exe",
      "auto-allow",
    );
    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      true,
      "session-a",
      "auto-allow",
    );
  });

  it("每次询问手动允许后按应用持久化全部操作权限", async () => {
    const host = hostDouble();
    const highRisk = { ...approval("session-a"), level: "L3" };
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, () => "ask"),
    );

    await emit(highRisk);

    expect(host.addAllowedApp).toHaveBeenCalledWith("notepad.exe", "ask");
    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      true,
      "session-a",
      "ask",
    );
  });

  it("TC-128-U02 接管按完整 target 取消当前后台回合", async () => {
    const host = hostDouble();
    const cancel = vi.fn();
    await createDeskPilotSessionTools(
      host,
      () => true,
      () => () => {},
      cancel,
    )(context("session-a"));

    await emitTakeover("session-a");

    expect(cancel).toHaveBeenCalledWith({
      workspacePath: "D:/project",
      agentKey: "chrys",
      sessionId: "session-a",
    });
  });

  it("审批展示应用名称、持续效果和 DeskPilot 来源", () => {
    const { toolCall } = deskPilotApprovalToolCall(approval("session-a"));

    expect(toolCall.toolName).toBe("deskpilot");
    expect(toolCall.title).toContain("notepad.exe");
    expect(toolCall.title).toContain("后续会话");
    expect(toolCall.rawInput).toMatchObject({ source: "deskpilot" });
  });

  it("自动放行白名单保存失败时拒绝操作", async () => {
    const host = hostDouble();
    const warning = vi.spyOn(Logger.prototype, "warn");
    vi.mocked(host.addAllowedApp).mockRejectedValue(new Error("磁盘写入失败"));
    const requestPermission = vi.fn(() =>
      Promise.resolve({ outcome: "selected" as const, optionId: "allow" }),
    );
    await createDeskPilotSessionTools(host)(
      context("session-a", requestPermission, () => "auto-allow"),
    );

    await emit(approval("session-a"));

    expect(host.decideApproval).toHaveBeenCalledWith(
      "approval-1",
      false,
      "session-a",
      "auto-allow",
    );
    expect(warning).toHaveBeenCalledTimes(1);
    const warningCall = warning.mock.calls[0];
    expect(warningCall?.[0]).toBe("DeskPilot 审批通道失败，已拒绝操作");
    expect(warningCall?.[1]?.sessionId).toBe("session-a");
    expect(warningCall?.[1]?.reason).toBe("Error: 磁盘写入失败");
  });
});
