import "./workbenchOwner.ts";
import { createDesktopRuntime } from "../../src/bootstrap/bootstrap.ts";
import type { DesktopSessionOperations } from "../../src/bootstrap/bootstrap.ts";
import type { AcpProcessHost, HostRuntime } from "../../src/plugins/host/types.ts";

/** 实验性功能在测试里默认打开，测「默认关闭」的用例自己写入关闭。 */
const experimentsKey = "aaw-desktop/experiments.v1";

/** Unused test operations fail loudly; production always supplies the full host. */
export function createTestDesktopRuntime(
  host: Pick<DesktopSessionOperations, "attachPreloading" | "close"> &
    Partial<DesktopSessionOperations>,
  processHost?: AcpProcessHost,
  contribute?: Parameters<typeof createDesktopRuntime>[3],
  backend?: HostRuntime,
) {
  if (localStorage.getItem(experimentsKey) === null)
    localStorage.setItem(experimentsKey, JSON.stringify({ supervisor: true }));
  const unused = (): never => {
    throw new Error("Unexpected runtime host operation in this test");
  };
  return createDesktopRuntime(
    {
      registerProject: unused,
      preloadSessionList: unused,
      renameSession: unused,
      beginDraft: unused,
      focusSession: unused,
      recoverSession: unused,
      stopRecovery: unused,
      switchAgent: unused,
      openSession: unused,
      registerSessionTools: () => () => {},
      openPluginSession: unused,
      pluginSessionReady: () => Promise.resolve(),
      watchTurns: () => () => {},
      watchEvents: () => () => {},
      closeProject: unused,
      findSession: unused,
      hasRunningSessions: () => false,
      busySessionIds: () => new Set(),
      runtimeDebugSnapshot: () => [],
      ...host,
    },
    processHost,
    undefined,
    contribute,
    { createHostBackend: backend && (() => backend) },
  );
}
