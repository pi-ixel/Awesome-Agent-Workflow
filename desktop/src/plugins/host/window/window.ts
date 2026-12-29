import type { DesktopWindowHost, WindowChromeHost } from "../types.ts";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriEnv } from "../adapters/host.ts";
import { invoke } from "../adapters/invoke.ts";
import { observePlacement, readPlacement, restorePlacement } from "./windowPlacement.ts";

export const windowChromeHost = {
  startResizeDragging: typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent)
    ? async (direction) => getCurrentWindow().startResizeDragging(direction)
    : undefined,
  minimize: async () => getCurrentWindow().minimize(),
  toggleMaximize: async () => getCurrentWindow().toggleMaximize(),
  requestClose: async () => getCurrentWindow().close(),
  isMaximized: async () => getCurrentWindow().isMaximized(),
  listenForResize: async (receive) => getCurrentWindow().onResized(receive),
  async isDisplayed() {
    const window = getCurrentWindow();
    const [visible, minimized] = await Promise.all([
      window.isVisible(),
      window.isMinimized(),
    ]);
    return visible && !minimized;
  },
  listenForFocusChange: async (receive) => getCurrentWindow().onFocusChanged(receive),
} satisfies WindowChromeHost;

export const windowHost: DesktopWindowHost = {
  observePlacement,
  readPlacement,
  restorePlacement,
  listenForScheduledTasksTick: async (tick) => {
    const { listen } = await import("@tauri-apps/api/event");
    return listen("aaw://scheduled-tasks-tick", tick);
  },
  claimScheduledTasks: () => isTauriEnv() ? invoke("claim_scheduled_tasks") : Promise.resolve(true),
  setCloseToTray: async (enabled) => {
    if (isTauriEnv()) await invoke("set_close_to_tray", { enabled });
  },
  setTaskbarUnread: async (count) => {
    if (isTauriEnv()) await invoke("set_taskbar_unread", { count });
  },
  async listenForClose(onClose) {
    if (!isTauriEnv()) return () => {};
    const { listen } = await import("@tauri-apps/api/event");
    return listen("aaw://close-requested", onClose);
  },
  async hide() {
    await getCurrentWindow().hide();
  },
  forceClose: () => invoke("force_close"),
  async isFocused() {
    return getCurrentWindow().isFocused();
  },
  async showAndFocus() {
    const window = getCurrentWindow();
    await window.show();
    await window.unminimize();
    await window.setFocus();
  },
};
