import * as tauri from "@tauri-apps/api/core";
import { createElement, StrictMode } from "react";
import { render } from "@testing-library/react";
import type { Context } from "cordis";
import { expect, it, vi } from "vitest";
import type {
  UpdateSnapshot,
  UpdatesHost,
} from "../../../src/plugins/host/types.ts";
import { createUpdates } from "../../../src/plugins/updates/updater/updates.ts";
import { updatesHost } from "../../../src/plugins/host/adapters/updates.ts";
import * as updatesPlugin from "../../../src/plugins/updates/index.ts";
import { installDesktopWorkbench } from "../../../src/bootstrap/installDesktopWorkbench.ts";
import { createTestDesktopRuntime } from "../../helpers/desktopRuntime.ts";

function updateHost() {
  return {
    isNative: () => true,
    listen: vi.fn<UpdatesHost["listen"]>(),
    status: vi.fn<UpdatesHost["status"]>(),
    check: vi.fn<UpdatesHost["check"]>(),
    pause: vi.fn<UpdatesHost["pause"]>(),
    download: vi.fn<UpdatesHost["download"]>(),
    preferences: vi.fn<UpdatesHost["preferences"]>(),
    prepare: vi.fn<UpdatesHost["prepare"]>(),
    cancel: vi.fn<UpdatesHost["cancel"]>(),
    install: vi.fn<UpdatesHost["install"]>(),
    openFolder: vi.fn<UpdatesHost["openFolder"]>(),
  };
}

it("registers the update settings and entry points through the main-window composition", async () => {
  const runtime = createTestDesktopRuntime(
    {
      attachPreloading: () => () => {},
      close: () => Promise.resolve(),
    },
    undefined,
    installDesktopWorkbench,
  );
  try {
    const { updates, workbench } = await runtime.ready;
    expect(updates.state.getState().snapshot).toBeNull();
    expect(
      workbench.getSnapshot().settings.find(({ id }) => id === "updates")
        ?.order,
    ).toBe(10);
    const contributions = workbench.getSnapshot();
    expect(
      contributions.overlays.find(({ id }) => id === "updates-dialog")?.scope,
    ).toBe("window");
    expect(contributions.headerIndicators.map(({ id }) => id)).toContain(
      "updates",
    );
  } finally {
    await runtime.shutdown();
  }
});

it("主窗首次挂载时处理已就绪的安装包，严格模式重复挂载只安装一次", async () => {
  vi.setSystemTime(new Date(2026, 11, 30, 2));
  const version = "99.0.0";
  const ready: UpdateSnapshot = {
    installed: true,
    currentVersion: "1.0.0",
    ready: { version, notes: "" },
    available: null,
    phase: "ready",
    progress: 100,
    error: null,
    uploadError: null,
    sourceMessages: [],
    preferences: {
      autoInstall: true,
      autoDownload: false,
      autoCheck: false,
      checkIntervalMinutes: 30,
      server: "",
      acceleration: false,
      contribute: false,
    },
  };
  const native = vi.spyOn(updatesHost, "isNative").mockReturnValue(true);
  const listen = vi.spyOn(updatesHost, "listen").mockResolvedValue(() => {});
  const status = vi.spyOn(updatesHost, "status").mockResolvedValue(ready);
  const prepare = vi.spyOn(updatesHost, "prepare").mockResolvedValue();
  const invoke = vi.mocked(tauri.invoke).mockResolvedValue(undefined);
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: () => Promise.resolve() },
    undefined,
    installDesktopWorkbench,
  );
  let unmount: (() => void) | undefined;
  try {
    const { workbench, updates } = await runtime.ready;
    const overlay = workbench
      .getSnapshot()
      .overlays.find(({ id }) => id === "updates-dialog")!;
    expect(prepare).not.toHaveBeenCalled();
    unmount = render(
      createElement(StrictMode, null, createElement(overlay.View)),
    ).unmount;
    await vi.waitFor(
      () =>
        expect({
          phase: updates.state.getState().snapshot?.phase,
          blockers: workbench.getExitWork("idle-update"),
          toasts: workbench.toasts.getState(),
          prepared: prepare.mock.calls.length,
          installed: invoke.mock.calls.filter(
            ([command]) => command === "update_install",
          ).length,
        }).toMatchObject({
          phase: "ready",
          blockers: [],
          toasts: { items: [] },
          prepared: 1,
          installed: 1,
        }),
      { timeout: 5000 },
    );
    expect(prepare).toHaveBeenCalledExactlyOnceWith(version);
  } finally {
    vi.useRealTimers();
    unmount?.();
    await runtime.shutdown();
    native.mockRestore();
    listen.mockRestore();
    status.mockRestore();
    prepare.mockRestore();
    invoke.mockReset();
    localStorage.removeItem("aaw-desktop/last-auto-install");
  }
});

it("starts updates before rendering, awaits a late listener on unload, and rebinds the UI on reinstall", async () => {
  const oldStop = vi.fn();
  const newStop = vi.fn();
  let finish!: (stop: () => void) => void;
  const pending = new Promise<() => void>((resolve) => {
    finish = resolve;
  });
  const native = vi.spyOn(updatesHost, "isNative").mockReturnValue(true);
  const listen = vi
    .spyOn(updatesHost, "listen")
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(newStop);
  const status = vi
    .spyOn(updatesHost, "status")
    .mockRejectedValue(new Error("offline"));
  let finishCheck!: () => void;
  const check = vi.spyOn(updatesHost, "check").mockReturnValue(
    new Promise((resolve) => {
      finishCheck = resolve;
    }),
  );
  let root: Context | undefined;
  const runtime = createTestDesktopRuntime(
    { attachPreloading: () => () => {}, close: () => Promise.resolve() },
    undefined,
    async (context) => {
      root = context;
      await installDesktopWorkbench(context);
    },
  );
  try {
    const { updates, workbench } = await runtime.ready;
    const [fiber] = root?.registry.get(updatesPlugin)?.fibers ?? [];
    if (!root || !fiber) throw new Error("Updates fiber is missing");
    expect(listen).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(updates.state.getState().initialization).toEqual({
        phase: "failed",
        error: "offline",
      }),
    );
    expect(status).toHaveBeenCalledOnce();
    const view = () =>
      workbench.getSnapshot().overlays.find(({ id }) => id === "updates-dialog")
        ?.View;
    const oldView = view();
    expect(oldView).toBeDefined();
    expect(updates.state).not.toHaveProperty("setState");
    expect(updates.state.getState()).not.toHaveProperty("setDialog");
    updates.setDialog(true);
    const checking = updates.check();
    expect(updates.state.getState()).toMatchObject({
      dialog: true,
      checking: true,
    });
    const oldListener = vi.fn();
    updates.state.subscribe(oldListener);
    const completed = vi.fn();
    const unloading = fiber.dispose().then(completed);
    await vi.waitFor(() =>
      expect(updates.state.getState()).toMatchObject({
        dialog: false,
        checking: false,
      }),
    );
    expect(completed).not.toHaveBeenCalled();
    finish(oldStop);
    await unloading;
    expect(oldStop).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledOnce();
    expect(view()).toBeUndefined();
    expect(workbench.getSnapshot().headerIndicators).toEqual([]);
    expect(
      workbench.getSnapshot().settings.some(({ id }) => id === "updates"),
    ).toBe(false);
    finishCheck();
    await checking;
    updates.setDialog(true);
    expect(updates.state.getState().dialog).toBe(false);
    expect(oldListener).not.toHaveBeenCalled();

    await root.plugin(updatesPlugin);
    await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(2));
    expect(view()).toBeDefined();
    expect(view()).not.toBe(oldView);
    expect(root.updates).not.toBe(updates);
  } finally {
    finish(oldStop);
    finishCheck();
    await runtime.shutdown();
    native.mockRestore();
    listen.mockRestore();
    status.mockRestore();
    check.mockRestore();
  }
  expect(newStop).toHaveBeenCalledOnce();
});

it("waits for a late preparation before cancelling its reservation on disposal", async () => {
  const host = updateHost();
  let finish!: () => void;
  host.prepare.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  host.cancel.mockResolvedValue();
  const exit = {
    registerExit: vi.fn(),
    getExitWork: () => [],
    hasExitWork: () => false,
    requestExit: vi.fn(),
  };
  const updates = createUpdates(host, () => Promise.resolve());
  const installing = updates.install("0.2.0", false, exit);
  await vi.waitFor(() =>
    expect(host.prepare).toHaveBeenCalledExactlyOnceWith("0.2.0"),
  );
  const disposal = updates.dispose();
  expect(host.cancel).not.toHaveBeenCalled();
  finish();
  await disposal;
  await expect(installing).resolves.toBe("cancelled");
  expect(host.cancel).toHaveBeenCalledOnce();
  expect(exit.requestExit).not.toHaveBeenCalled();
  expect(host.install).not.toHaveBeenCalled();
  expect(updates.state.getState().snapshot).toEqual(
    null as UpdateSnapshot | null,
  );
});

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

vi.mock(
  import("../../../src/plugins/host/adapters/updates.ts"),
  async (original) => {
    const host = await original();
    return { ...host, createUpdatesHost: () => host.updatesHost };
  },
);
