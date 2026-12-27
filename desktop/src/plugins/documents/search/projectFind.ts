import { useDocumentControls } from "../editor/workbenchBindings.ts";

export function useSearchShortcuts() {
  const { shortcuts, addToChat, projectSearch } = useDocumentControls();
  const label = shortcuts?.label("editor.addToChat") ?? "Ctrl+Enter";
  return {
    addToChat,
    addHint: label ? " · " + label : "",
    find: (event: KeyboardEvent) =>
      projectSearch(event) ||
      // 非英文布局保留物理 F 键，仅在该绑定仍生效时使用。
      ((!shortcuts || shortcuts.keys("global.projectSearch").includes("Ctrl+Shift+F")) &&
        projectFind(event)),
  };
}

export function projectFind(e: KeyboardEvent) {
  return e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey &&
    !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented &&
    e.key !== "Process" && e.key !== "Dead" && !e.getModifierState?.("AltGraph") &&
    (e.code === "KeyF" || e.key.toLowerCase() === "f");
}
