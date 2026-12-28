import { indexProgress, type IndexCommand } from "../../../shared/indexProgress.ts";
import { useLayoutEffect } from "react";
import type { EditorOperation } from "./intelligence.ts";
// 文档插件的工作台适配层。编辑器内核与文件端口不需要加载工作台。
import { contextBindings } from "./chatContext.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import {
  matchesShortcut,
  useIndexSettings,
  useEditorPreferenceService,
  useEditorPreferences,
  useWorkbenchShortcuts,
  type WorkbenchService,
  type Shortcuts,
} from "../../workbench/service.ts";

export function useDocumentIndexSettings(command?: IndexCommand) {
  const open = useIndexSettings();
  return () => open(() => indexProgress.owns(command));
}

export function problemSourceKey(shortcuts: Shortcuts | undefined, event: KeyboardEvent) {
  return matchesShortcut(shortcuts, "problems.source", event);
}

export function enableDocumentControls(
  workbench: WorkbenchService,
  context?: DocumentsService["editorContext"],
) {
  const preferences = workbench.editorPreferences;
  const binding = contextBindings(context);
  const releaseContext =
    preferences &&
    binding?.controls({
      enabled: () => preferences.read().editorContext,
      active(project, tab) {
        const current = workbench.navigation.getState().contextPath;
        if (current && pathKey(project) !== pathKey(current)) return false;
        const panel = workbench.panels.getState().projects[pathKey(project)];
        return !!panel?.open && panel.active === tab;
      },
      subscribe(refresh, closed) {
        const panels = workbench.panels.subscribe(({ projects }, previous) => {
          if (projects !== previous.projects) {
            for (const [project, before] of Object.entries(previous.projects)) {
              const after = projects[project]?.tabs;
              if (before.tabs === after) continue;
              const remaining = new Set(after?.map((tab) => tab.id));
              for (const tab of before.tabs) {
                if (!remaining.has(tab.id)) closed(project, tab.id);
              }
            }
          }
          refresh();
        });
        const navigation = workbench.navigation.subscribe(refresh);
        const settings = preferences.subscribe(refresh);
        return () => {
          panels();
          navigation();
          settings();
        };
      },
    });
  const releaseOption = binding && preferences?.enable("editorContext");
  const settings = workbench.editorPreferences?.enable(
    "autoSave",
    "font",
    "tabSize",
    "softWrap",
  );
  const shortcuts = workbench.shortcuts?.enable(
    "global.projectSearch",
    "editor.save",
    "editor.saveAll",
    "editor.undo",
    "editor.redo",
    "editor.find",
    "editor.replace",
    "editor.goToLine",
    "editor.toggleComment",
    "editor.moveLineUp",
    "editor.moveLineDown",
    "editor.copyLineUp",
    "editor.copyLineDown",
    "editor.selectNext",
    "editor.selectAllMatches",
    "editor.cursorAbove",
    "editor.cursorBelow",
    "editor.structure",
    "editor.addToChat",
    "editor.definition",
    "editor.typeDefinition",
    "editor.implementation",
    "editor.references",
    "editor.quickDefinition",
    "editor.back",
    "editor.forward",
  );
  return () => {
    releaseContext?.();
    releaseOption?.();
    shortcuts?.();
    settings?.();
  };
}

export function useDocumentControls(root?: string | null, fileType?: string) {
  const preferenceService = useEditorPreferenceService();
  const preferences = useEditorPreferences(root, fileType);
  const shortcuts = useWorkbenchShortcuts();
  return {
    preferences,
    preferenceService,
    shortcuts,
    projectSearch: (event: KeyboardEvent) =>
      matchesShortcut(shortcuts, "global.projectSearch", event),
    addToChat: (event: KeyboardEvent) =>
      matchesShortcut(shortcuts, "editor.addToChat", event),
  };
}

export function useIntelligenceControls(
  operations?: readonly EditorOperation[],
) {
  const shortcuts = useWorkbenchShortcuts();
  useLayoutEffect(() => {
    if (!shortcuts || !operations) return;
    const ids: string[] = [];
    if (operations.includes("format")) ids.push("editor.format");
    if (operations.includes("completion")) ids.push("editor.completion");
    if (operations.includes("diagnostics")) {
      ids.push("editor.nextProblem", "editor.previousProblem");
      if (operations.includes("codeActions")) ids.push("editor.quickFix");
    }
    if (ids.length) return shortcuts.enable(...ids);
  }, [operations, shortcuts]);
}
