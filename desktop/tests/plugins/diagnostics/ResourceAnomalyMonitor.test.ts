import { describe, expect, it, vi } from "vitest";
import {
  createResourceAnomalyMonitor,
  presentAnomaly,
} from "../../../src/plugins/diagnostics/ui/ResourceAnomalyMonitor.tsx";
import type { ResourceAnomaly } from "../../../src/plugins/diagnostics/types.ts";

function makeAnomaly(
  overrides: Partial<ResourceAnomaly> = {},
): ResourceAnomaly {
  return {
    id: "handle_spike:1:200",
    kind: "handle_spike",
    handle: 1,
    rootPid: 100,
    primaryPid: 200,
    primaryBirth: "134409763226417369",
    primaryName: "find.exe",
    commandLine: 'find / -name "*.log" -type f',
    handleCount: 156_420,
    handleRatePerSec: 92_000,
    memoryBytes: 340 * 1024 * 1024,
    childCount: 1,
    hostMemoryTotalBytes: 16 * 1024 ** 3,
    hostMemoryAvailBytes: 8 * 1024 ** 3,
    hostHandleCount: 200_000,
    durationSecs: 18,
    idleSecs: null,
    killable: true,
    processes: [],
    ...overrides,
  };
}

describe("ResourceAnomalyMonitor", () => {
  it("automatically disables itself on non-native environments", async () => {
    const anomalies = vi.fn();
    const monitor = createResourceAnomalyMonitor(
      {
        isNative: () => false,
        anomalies,
      },
      vi.fn(),
    );
    const stop = monitor.start();
    await Promise.resolve();
    expect(anomalies).not.toHaveBeenCalled();
    expect(monitor.store.getState().supported).toBe(false);
    expect(monitor.store.getState().count).toBe(0);
    stop();
  });

  it("automatically disables itself on non-Windows platforms (supported=false)", async () => {
    const anomalies = vi.fn().mockResolvedValue({
      supported: false,
      anomalies: [],
      severity: null,
      host: { totalHandles: null, memoryTotalBytes: null, memoryAvailBytes: null },
      revision: 0,
    });
    const monitor = createResourceAnomalyMonitor(
      {
        isNative: () => true,
        anomalies,
      },
      vi.fn(),
    );
    const stop = monitor.start();
    await vi.waitFor(() => expect(anomalies).toHaveBeenCalledTimes(1));
    expect(monitor.store.getState().supported).toBe(false);
    expect(monitor.store.getState().open).toBe(false);
    stop();
  });

  it("stays persistent on Windows with overview metrics and severity dot without auto-opening", async () => {
    const anomalies = vi.fn().mockResolvedValue({
      supported: true,
      anomalies: [makeAnomaly()],
      severity: "danger",
      overview: {
        agentCount: 2,
        processCount: 5,
        totalHandles: 156_760,
        totalMemoryBytes: 512 * 1024 * 1024,
        desktopMemoryBytes: 240 * 1024 * 1024,
        desktopHandles: 1_200,
        host: { totalHandles: 200_000, memoryTotalBytes: 16 * 1024 ** 3, memoryAvailBytes: 8 * 1024 ** 3 },
      },
      host: { totalHandles: 200_000, memoryTotalBytes: 16 * 1024 ** 3, memoryAvailBytes: 8 * 1024 ** 3 },
      revision: 1,
    });
    const monitor = createResourceAnomalyMonitor(
      {
        isNative: () => true,
        anomalies,
      },
      vi.fn(),
    );
    const stop = monitor.start();
    await vi.waitFor(() => expect(monitor.store.getState().count).toBe(1));
    expect(monitor.store.getState().supported).toBe(true);
    expect(monitor.store.getState().severity).toBe("danger");
    expect(monitor.store.getState().overview?.agentCount).toBe(2);
    expect(monitor.store.getState().open).toBe(false);
    stop();
  });

  it("presents clear hierarchy copy for all 4 Phase 1 anomaly kinds", () => {
    expect(presentAnomaly(makeAnomaly({ kind: "handle_spike" })).title).toBe(
      "文件句柄异常偏高",
    );
    expect(presentAnomaly(makeAnomaly({ kind: "process_burst", childCount: 48 })).title).toBe(
      "子进程数量激增",
    );
    expect(
      presentAnomaly(
        makeAnomaly({ kind: "memory_pressure", memoryBytes: 5 * 1024 ** 3 }),
      ).title,
    ).toBe("内存占用过高");
    expect(
      presentAnomaly(
        makeAnomaly({ kind: "idle_orphan_process", idleSecs: 1440 }),
      ).title,
    ).toBe("后台子进程闲置未退出");
  });

  it("refreshes open modal on revision change and reconciles full snapshot on ignore/kill", async () => {
    const first = makeAnomaly({ id: "handle_spike:1:200", kind: "handle_spike" });
    const sibling = makeAnomaly({ id: "memory_pressure:1:200", kind: "memory_pressure" });
    const anomalies = vi
      .fn()
      .mockResolvedValueOnce({
        supported: true,
        anomalies: [first, sibling],
        severity: "danger",
        host: { totalHandles: 200_000, memoryTotalBytes: null, memoryAvailBytes: null },
        revision: 1,
      })
      .mockResolvedValueOnce({
        supported: true,
        anomalies: [],
        severity: null,
        host: { totalHandles: 40_000, memoryTotalBytes: null, memoryAvailBytes: null },
        revision: 2,
      })
      .mockResolvedValueOnce({
        supported: true,
        anomalies: [first],
        severity: "danger",
        host: { totalHandles: 200_000, memoryTotalBytes: null, memoryAvailBytes: null },
        revision: 3,
      })
      .mockResolvedValueOnce({
        supported: true,
        anomalies: [],
        severity: null,
        host: { totalHandles: 40_000, memoryTotalBytes: null, memoryAvailBytes: null },
        revision: 4,
      });
    const ignoreAnomaly = vi.fn().mockResolvedValue({
      supported: true,
      count: 0,
      severity: null,
      revision: 2,
    });
    const killDescendant = vi.fn().mockResolvedValue(undefined);

    const monitor = createResourceAnomalyMonitor(
      {
        isNative: () => true,
        anomalies,
        ignoreAnomaly,
        killDescendant,
      },
      vi.fn(),
    );

    // Open modal with 2 anomalies belonging to the same (pid, birth).
    await monitor.loadSnapshot(true);
    expect(monitor.store.getState().open).toBe(true);
    expect(monitor.store.getState().anomalies).toHaveLength(2);

    // Ignoring passes the exact 64-bit decimal string and reconciles to empty snapshot.
    await monitor.ignoreCurrent();
    expect(ignoreAnomaly).toHaveBeenCalledWith(200, "134409763226417369");
    expect(monitor.store.getState().anomalies).toHaveLength(0);
    expect(monitor.store.getState().open).toBe(false);

    // Re-open with a new anomaly, then simulate background recovery event while open.
    await monitor.loadSnapshot(true);
    expect(monitor.store.getState().anomalies).toHaveLength(1);
    monitor.handleSummaryEvent({
      supported: true,
      count: 0,
      severity: null,
      revision: 4,
    });
    await vi.waitFor(() => expect(monitor.store.getState().anomalies).toHaveLength(0));
    expect(monitor.store.getState().revision).toBe(4);
  });
});
