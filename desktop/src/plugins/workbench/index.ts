import { createEditorPreferences } from "./appearance/editorPreferences.ts";
import { createShortcuts } from "./shortcuts/registry.ts";
import type { Context } from "cordis";
import type { ConfigurationScope } from "../configuration/types.ts";
import { desktopSettingsKey } from "../configuration/service.ts";
import { appearanceFields } from "./config.ts";
import {
  bindWorkbenchAppearance,
  createWorkbenchAppearance,
} from "./appearance/appearance.ts";
import { DesktopWorkbench } from "./composition/workbench.ts";
import { bindPersistedColumnWidths } from "./ui/columnWidths.ts";
import { WorkbenchWindow } from "./ui/WorkbenchWindow.tsx";
import { createWindowChrome } from "./window/windowChrome.ts";
import { observeTaskbarUnread } from "./window/taskbarUnread.ts";
import { createLogger, type LoggerFactory } from "../../shared/logging/logger.ts";
import type { PanelLayoutCompatibility } from "./types.ts";
import { openLauncherPanel } from "./navigation/launcher.ts";

export const name = "workbench";
export const inject = ["host", "configuration"];

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.ts"));
}
export function apply(
  ctx: Context,
  options?: {
    registerAppearanceStorage?: (scope: ConfigurationScope, reset: () => void) => () => void;
    appearanceRoot?: HTMLElement;
    suppressNativeContextMenu?: boolean;
    shutdownWindow?: (force: boolean) => Promise<void>;
    createLogger?: LoggerFactory;
    panelLayoutCompatibility?: readonly PanelLayoutCompatibility[];
  },
): void {
  const scope = ctx.configuration.register(
    desktopSettingsKey,
    appearanceFields,
  );
  ctx.effect(() => () => scope.dispose(), "workbench:appearance-configuration");
  const loggerFactory = options?.createLogger ?? createLogger;
  const appearance = createWorkbenchAppearance(scope, loggerFactory("settings"));
  ctx.effect(() => () => appearance.dispose(), "workbench:appearance-state");
  const registerAppearanceStorage = options?.registerAppearanceStorage;
  if (registerAppearanceStorage)
    ctx.effect(() => registerAppearanceStorage(scope, appearance.resetStorage), "workbench:appearance-storage");
  const { window, storage, shell, exitGate } = ctx.host;
  const logger = loggerFactory("ui");
  const chrome = window.chrome ? createWindowChrome(window.chrome, logger) : undefined;
  const editor = createEditorPreferences(ctx.configuration.register(
    desktopSettingsKey, ["editorPreferences", "editorRemoteSave", "editorSoftWrap"],
  ));
  ctx.effect(() => () => editor.dispose(), "workbench:editor-configuration");
  const shortcuts = createShortcuts(
    ctx.configuration.register(desktopSettingsKey, ["shortcutOverrides"]),
    () => workbench.navigation.getState().openSettingsTab("shortcuts"),
  );
  ctx.effect(() => () => shortcuts.dispose(), "workbench:shortcut-configuration");
  const workbench = new DesktopWorkbench(
    window,
    appearance,
    storage,
    {
      editorTools: ctx.host.files?.editorTools,
      editorPreferences: editor.service,
      shortcuts: shortcuts.service,
      exitGate,
      Window: WorkbenchWindow,
      shutdownWindow: options?.shutdownWindow,
      windowChrome: chrome?.service,
      panelLayoutCompatibility: options?.panelLayoutCompatibility,
      shell,
      logger,
    },
  );
  ctx.provide(name, workbench.service);
  const keyboardWindow = options?.appearanceRoot?.ownerDocument.defaultView ?? globalThis.window;
  if (keyboardWindow)
    ctx.effect(() => shortcuts.attach(keyboardWindow), "workbench:shortcut-listener");
  ctx.effect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void ctx.host.listenLauncher((target) => {
      if (!active) throw new Error("工作台正在关闭。");
      return openLauncherPanel(workbench.service, target);
    }).then((dispose) => { if (active) stop = dispose; else dispose(); }).catch((error: unknown) => logger.warn("launcher-listener", { error: String(error) }));
    return () => { active = false; stop?.(); };
  }, "workbench:launcher");
  ctx.effect(() => () => workbench.dispose(), "workbench:resources");
  if (ctx.host.isNative() && window.setTaskbarUnread) {
    const write = window.setTaskbarUnread.bind(window);
    ctx.effect(
      () => observeTaskbarUnread(workbench.service, write, logger),
      "workbench:taskbar-unread",
    );
  }
  if (chrome) ctx.effect(() => chrome.observe(), "workbench:window-chrome");
  if (options?.shutdownWindow)
    ctx.effect(() => workbench.observeWindowClose(), "workbench:window-close");
  if (options?.appearanceRoot) {
    const root = options.appearanceRoot;
    ctx.effect(
      () => bindWorkbenchAppearance(root, appearance),
      "workbench:appearance-dom",
    );
    ctx.effect(
      () => bindPersistedColumnWidths(root, storage),
      "workbench:column-widths",
    );
    if (options.suppressNativeContextMenu ?? ctx.host.isNative()) {
      ctx.effect(() => {
        const document = root.ownerDocument;
        const suppress = (event: Event) => event.preventDefault();
        document.addEventListener("contextmenu", suppress, true);
        return () => document.removeEventListener("contextmenu", suppress, true);
      }, "workbench:native-context-menu");
    }
  }
}
