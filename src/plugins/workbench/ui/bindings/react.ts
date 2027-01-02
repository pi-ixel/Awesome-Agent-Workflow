import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import type { WorkbenchContributions, WorkbenchSlot } from "../../types.ts";
import type { WorkbenchService } from "../../service.ts";
import { isRemoteProjectPath } from "../../../../shared/panelPaths.ts";
import { defaultEditorPreferences } from "../../appearance/editorPreferences.ts";
import { defaultAppearance } from "../../config.ts";
import { useRegisteredSnapshot } from "../../../../shared/state/useRegisteredSnapshot.ts";

export const WorkbenchContext = createContext<WorkbenchService | null>(null);
const noSubscription = () => () => {};
const noEntries: readonly never[] = [];

export function useEditorPreferenceService() {
  return useContext(WorkbenchContext)?.editorPreferences;
}

const remoteDefaults = { ...defaultEditorPreferences, autoSave: false, saveOnBlur: false };
export function useEditorPreferences(root?: string | null, fileType?: string) {
  const editor = useEditorPreferenceService();
  const fallback = root && isRemoteProjectPath(root) ? remoteDefaults : defaultEditorPreferences;
  const read = () => editor?.read(root, fileType) ?? fallback;
  return useSyncExternalStore(editor?.subscribe ?? noSubscription, read, read);
}

const noShortcuts = () => undefined;
export function useWorkbenchShortcuts() {
  const shortcuts = useContext(WorkbenchContext)?.shortcuts;
  const read = shortcuts?.getSnapshot ?? noShortcuts;
  useSyncExternalStore(shortcuts?.subscribe ?? noSubscription, read, read);
  return shortcuts;
}

export function useEditorTools() {
  return useContext(WorkbenchContext)?.editorTools;
}

export function useOpenExternal() {
  return useContext(WorkbenchContext)?.openExternal;
}

export function useWindowDisplayed() {
  const displayed = useContext(WorkbenchContext)?.windowChrome?.displayed;
  return useRegisteredSnapshot(displayed, (value) => value ?? true);
}

export function useWorkbenchEntries<Slot extends WorkbenchSlot>(
  slot: Slot,
): readonly WorkbenchContributions[Slot][] {
  const service = useContext(WorkbenchContext);
  const snapshot = () => service?.getSnapshot()[slot] ?? noEntries;
  return useSyncExternalStore(
    service ? (listener) => service.subscribe(listener) : noSubscription,
    snapshot,
    snapshot,
  );
}

const readDefaultAppearance = () => defaultAppearance;

export function useWorkbenchAppearance() {
  const appearance = useContext(WorkbenchContext)?.appearance;
  const read = appearance?.getSnapshot ?? readDefaultAppearance;
  const preferences = useSyncExternalStore(
    appearance?.subscribe ?? noSubscription,
    read,
    read,
  );
  return { appearance, preferences };
}

export function useWorkbenchLanguage() {
  const appearance = useContext(WorkbenchContext)?.appearance;
  const read = () => appearance?.getSnapshot().language ?? defaultAppearance.language;
  return useSyncExternalStore(appearance?.subscribe ?? noSubscription, read, read);
}

export function useWorkbenchPathOpener() {
  const workbench = useContext(WorkbenchContext);
  const resolvers = useWorkbenchEntries("pathResolvers");
  const openPath = useCallback<WorkbenchService["openPath"]>(
    (project, path, line, isCurrent, options) =>
      workbench?.openPath(
        project,
        path,
        line,
        () => workbench.getSnapshot().pathResolvers === resolvers && (isCurrent?.() ?? true),
        options,
      ) ?? Promise.resolve(false),
    [workbench, resolvers],
  );
  return resolvers.length ? openPath : undefined;
}

export function useIndexSettings() {
  const service = useContext(WorkbenchContext);
  return (current: () => boolean) => service?.navigation.getState().openSettingsTab("code-intelligence", current);
}
