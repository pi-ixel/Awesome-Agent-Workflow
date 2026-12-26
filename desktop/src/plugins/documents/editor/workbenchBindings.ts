// 文档插件的工作台适配层。编辑器内核与文件端口不需要加载工作台。
import {
  matchesShortcut,
  useEditorPreferenceService,
  useEditorPreferences,
  useWorkbenchShortcuts,
  type WorkbenchService,
} from "../../workbench/service.ts";

export function enableDocumentControls(workbench: WorkbenchService) {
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
    "editor.implementation",
    "editor.references",
    "editor.quickDefinition",
    "editor.back",
    "editor.forward",
  );
  return () => {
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
    addToChat: (event: KeyboardEvent) =>
      matchesShortcut(shortcuts, "editor.addToChat", event),
  };
}
