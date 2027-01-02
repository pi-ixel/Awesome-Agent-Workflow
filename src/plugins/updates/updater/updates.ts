import { createStore } from "zustand";
import type { UpdateExit, UpdateInstallResult, UpdateState } from "../types.ts";
import type { UpdatesService } from "../service.ts";
import type {
  HostStorage,
  UpdateSnapshot,
  UpdatesHost,
} from "../../host/types.ts";
import { createLogger } from "../../../shared/logging/logger.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { withDeadline } from "../../../shared/asyncDeadline.ts";

export function inAutoInstallWindow(now = new Date()): boolean {
  return now.getHours() * 60 + now.getMinutes() < 9 * 60 + 30;
}

// 按本地整分钟重新判断，避免白天频繁轮询或跨时区后沿用旧边界。
export function untilNextMinute(now = new Date()): number {
  return 60000 - now.getSeconds() * 1000 - now.getMilliseconds();
}

export function createUpdates(
  host: UpdatesHost,
  openExternal: UpdatesService["openExternal"],
  logger = createLogger("desktop-update"),
  storage: Pick<HostStorage, "getItem" | "setItem"> = localStorage,
) {
  let disposed = false;
  let preferencesQueue = Promise.resolve();
  let pendingInstallPreferences = 0;
  let subscription: Promise<() => void> | undefined;
  let disposal: Promise<void> | undefined;
  let snapshotRevision = 0;
  let statusRequest = 0;
  let installTask: Promise<UpdateInstallResult> | undefined;
  let cancelInstall: (() => Promise<void>) | undefined;

  const publish = (snapshot: UpdateSnapshot) => {
    if (disposed) return;
    snapshotRevision++;
    state.setState({ snapshot, initialization: { phase: "ready" } });
  };
  async function reloadStatus(): Promise<void> {
    if (disposed || !host.isNative()) return;
    const request = ++statusRequest;
    const revision = snapshotRevision;
    const current = () =>
      !disposed && request === statusRequest && revision === snapshotRevision;
    if (!state.getState().snapshot)
      state.setState({ initialization: { phase: "loading" } });
    try {
      const snapshot = await withDeadline(
        host.status(),
        5_000,
        "读取更新状态超时",
      );
      if (current()) publish(snapshot);
    } catch (error) {
      if (!current()) return;
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn("读取更新状态失败", { reason });
      if (!state.getState().snapshot)
        state.setState({ initialization: { phase: "failed", error: reason } });
    }
  }
  const runCheck = async (run: () => Promise<void>) => {
    if (disposed || !host.isNative() || state.getState().checking) return;
    state.setState({ checking: true });
    try {
      await run();
      if (!disposed) publish(await host.status());
    } finally {
      if (!disposed) state.setState({ checking: false });
    }
  };
  const state = createStore<UpdateState>(() => ({
    snapshot: null,
    initialization: { phase: host.isNative() ? "loading" : "unsupported" },
    dialog: false,
    checking: false,
  }));
  const view = createSnapshotView(state, (snapshot) => snapshot);

  function start(): void {
    if (disposed || subscription || !host.isNative()) return;
    subscription = Promise.resolve().then(() => host.listen(publish));
    void reloadStatus();
    // Reconcile changes that may have happened before the listener was installed.
    void subscription.then(reloadStatus, (error: unknown) => {
      if (!disposed)
        logger.warn("更新事件监听注册失败", { reason: String(error) });
    });
  }

  function watchIdle(
    exit: UpdateExit,
    onFailure: (message: string) => void,
    pauseInput?: () => () => void,
  ): () => void {
    let confirming = false;
    const key = "aaw-desktop/last-auto-install";
    let stopped = false;
    let resumeInput: (() => void) | undefined;
    let attempted: string | undefined;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let stopListening: (() => void) | undefined;
    let scheduled = false;
    function changed() {
      if (scheduled || stopped) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        evaluate();
      });
    }
    function evaluate() {
      clearTimeout(waiting);
      if (disposed || stopped) return;
      const snapshot = state.getState().snapshot;
      if (snapshot && host.isNative() && host.started && !confirming) {
        confirming = true;
        // The main window overlay is mounted. Check workbench contributions before committing.
        void Promise.resolve()
          .then(async () => {
            if (stopped || disposed) return;
            exit.hasExitWork("update");
            await host.started?.();
          })
          .catch((error) => {
            logger.warn("主窗口启动确认失败", { reason: String(error) });
          });
      }
      const version = snapshot?.ready?.version;
      if (
        !snapshot?.installed ||
        !snapshot.preferences.autoInstall ||
        pendingInstallPreferences > 0 ||
        snapshot.phase !== "ready" ||
        !version ||
        attempted === version
      ) {
        stopListening?.();
        stopListening = undefined;
        return;
      }
      try {
        if (storage.getItem(key) === version) return;
        if (!inAutoInstallWindow()) {
          stopListening?.();
          stopListening = undefined;
          waiting = setTimeout(changed, untilNextMinute());
          return;
        }
        // 后台连接等原生状态并不都发布前端事件，只在等待安装时兜底复查。
        waiting = setTimeout(changed, 250);
        stopListening ??= exit.subscribeExitWork?.(changed);
        if (installTask) return;
        const task = exit.requestExit({
          reason: "idle-update",
          version,
          prepareUpdate: () => {
            attempted = version;
            resumeInput = pauseInput?.();
            const preparation = host.prepare(version);
            return preparation.finally(() => storage.setItem(key, version));
          },
          handoff: () => {
            if (disposed || stopped) throw new Error("更新服务已关闭");
            return host.install();
          },
        });
        // 竞争失败或仍然忙时没有持锁，保留下一次状态变化立即重查的机会。
        if (attempted !== version) {
          void task.catch((error: unknown) => {
            attempted = version;
            onFailure(String(error));
          });
          return;
        }
        installTask = task.then((ok) => (ok ? "installed" : "busy"));
        void installTask
          .catch(async (error: unknown) => {
            resumeInput?.();
            resumeInput = undefined;
            if (attempted === version) await host.cancel().catch(() => {});
            if (!disposed && !stopped) onFailure(String(error));
          })
          .finally(() => {
            installTask = undefined;
          });
      } catch (error) {
        attempted = version;
        onFailure(String(error));
      }
    }
    const stopUpdates = state.subscribe(changed);
    changed();
    return () => {
      stopped = true;
      resumeInput?.();
      clearTimeout(waiting);
      stopUpdates();
      stopListening?.();
    };
  }
  function install(
    version: string,
    force: boolean,
    exit: UpdateExit,
  ): Promise<UpdateInstallResult> {
    if (disposed) return Promise.resolve("cancelled");
    if (installTask) return installTask;
    if (!force && exit.hasExitWork("update")) return Promise.resolve("busy");
    const preparation = Promise.resolve().then(() => host.prepare(version));
    let cancellation: Promise<void> | undefined;
    const cancel = () =>
      (cancellation ??= preparation.catch(() => {}).then(() => host.cancel()));
    cancelInstall = cancel;
    installTask = (async (): Promise<UpdateInstallResult> => {
      try {
        await preparation;
        if (!disposed && (force || !exit.hasExitWork("update"))) {
          const accepted = await exit.requestExit({
            reason: "update",
            force,
            handoff: () => {
              if (disposed) throw new Error("Updates service is disposed");
              cancelInstall = undefined;
              return host.install();
            },
          });
          if (accepted) return "installed";
        }
        await cancel();
        return !disposed && exit.hasExitWork("update") ? "busy" : "cancelled";
      } catch (error) {
        logger.error("更新安装交接失败", { error: String(error) });
        await cancel().catch(() => {});
        throw error;
      }
    })().finally(() => {
      installTask = undefined;
      cancelInstall = undefined;
    });
    return installTask;
  }

  return {
    state: view.snapshot,
    reloadStatus,
    watchIdle,
    setDialog(dialog) {
      if (!disposed) state.setState({ dialog });
    },
    check: () => runCheck(() => host.check()),
    pause: () => host.pause(),
    download: () => runCheck(() => host.download()),
    savePreferences(patch) {
      const changesInstallation = patch.autoInstall !== undefined;
      if (changesInstallation) pendingInstallPreferences++;
      const save = preferencesQueue.then(async () => {
        if (disposed) return;
        const current = await host.status();
        if (disposed) return;
        await host.preferences({ ...current.preferences, ...patch });
        if (!disposed) publish(await host.status());
      });
      const settled = save.finally(() => {
        if (
          changesInstallation &&
          --pendingInstallPreferences === 0 &&
          !disposed
        )
          state.setState({ snapshot: state.getState().snapshot });
      });
      preferencesQueue = settled.catch(() => {});
      return settled;
    },
    start,
    install,
    openFolder: () => (disposed ? Promise.resolve() : host.openFolder()),
    openExternal: (url) => (disposed ? Promise.resolve() : openExternal(url)),
    dispose(this: void) {
      return (disposal ??= (async () => {
        disposed = true;
        view.dispose();
        state.setState({ snapshot: null, dialog: false, checking: false });
        const pending = subscription;
        subscription = undefined;
        await Promise.all([
          pending?.then(
            (release) => release(),
            () => {},
          ),
          cancelInstall?.().catch(() => {}),
        ]);
      })());
    },
  } satisfies UpdatesService & {
    start(this: void): void;
    dispose(this: void): Promise<void>;
  };
}
