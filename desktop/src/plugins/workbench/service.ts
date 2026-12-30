import type { HostService } from "../host/service.ts";
import type { Shortcuts } from "./shortcuts/catalog.ts";
import type { EditorPreferenceService } from "./appearance/editorPreferences.ts";
export type { EditorPreferences, EditorPreferenceService, EditorCapability } from "./appearance/editorPreferences.ts";
import type { ComponentType } from "react";
import type { ReadonlySnapshot } from "../../shared/state/readonlySnapshot.ts";
import type { ToastInput, ToastSnapshot } from "./feedback/types.ts";
import type {
  NavigationTarget,
  PanelTab,
  WorkbenchAppearance,
  WorkbenchContributions,
  WorkbenchExit,
  WorkbenchLayout,
  WorkbenchSlot,
  WorkbenchSnapshot,
  WorkbenchWindowChrome,
  WorkbenchWindowClose,
} from "./types.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    workbench: WorkbenchService;
  }
}

export { matchesShortcut } from "./shortcuts/keyboard.ts";
export type { Shortcuts, ShortcutAction, ShortcutScope } from "./shortcuts/catalog.ts";
export { useIndexSettings, useWorkbenchShortcuts, useEditorPreferences, useEditorPreferenceService } from "./ui/bindings/react.ts";

export interface WorkbenchService extends WorkbenchExit, WorkbenchLayout {
  readonly shortcuts?: Shortcuts;
  readonly editorPreferences?: EditorPreferenceService;
  readonly editorTools?: HostService["files"]["editorTools"];
  readonly Window: ComponentType;
  readonly appearance: WorkbenchAppearance;
  readonly windowClose: WorkbenchWindowClose;
  readonly windowChrome?: WorkbenchWindowChrome;
  readonly toasts: ReadonlySnapshot<ToastSnapshot>;
  readonly showToast: (input: ToastInput) => void;
  readonly dismissToast: (id: number) => void;
  openExternal(this: void, url: string): Promise<void>;
  canOpen(this: void, target: NavigationTarget): boolean;
  createReferenceInspector(this: void, project: string, root?: string): (
    path: string,
    signal: AbortSignal,
  ) => Promise<NavigationTarget | null>;
  openPath(
    this: void,
    project: string,
    path: string,
    line?: number,
    isCurrent?: () => boolean,
    options?: {
      readonly root?: string;
      readonly anchor?: HTMLElement;
      readonly present?: (tab: PanelTab) => boolean;
    },
  ): Promise<boolean>;
  saveSidebarWidth(this: void, width: number): void;
  /** Listen for explicit view activation, including reselecting the current view. */
  onViewOpened(this: void, listener: () => void): () => void;
  getSnapshot(): WorkbenchSnapshot;
  subscribe(listener: () => void): () => void;
  register<Slot extends WorkbenchSlot>(
    slot: Slot,
    contribution: WorkbenchContributions[Slot],
  ): () => void;
}

export { useWindowDisplayed, useWorkbenchLanguage } from "./ui/bindings/react.ts";
export { useFullViewConversation, useRightPanelWidthHold } from "./ui/right-panel/fullViewContext.ts";
export { useWorkbenchColumnResizing } from "./ui/columnResizeContext.ts";
export {
  bindSecondaryWindowAppearance,
  publishWorkbenchAppearance,
} from "./appearance/windowAppearance.ts";
