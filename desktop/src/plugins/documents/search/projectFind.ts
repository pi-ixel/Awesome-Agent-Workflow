import { useDocumentControls } from "../editor/workbenchBindings.ts";

// 搜索框和弹层保留切页、选区、剪贴板、撤销与输入法按键，不能因此把源码加入会话。
const reservedKeys = new Set([
  "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", " ", "Space",
]);

function reserved(key: string, ctrl: boolean, alt: boolean) {
  return reservedKeys.has(key) || (ctrl && !alt && /^[ACVXYZ]$/i.test(key));
}

function reservedEvent(event: KeyboardEvent) {
  return reserved(event.key, event.ctrlKey, event.altKey);
}

export function isEditingShortcut(event: KeyboardEvent) {
  return reservedEvent(event) && event.target instanceof Element &&
    !!event.target.closest(
      'input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]',
    );
}

export function useSearchShortcuts() {
  const { shortcuts, addToChat, projectSearch } = useDocumentControls();
  const label = (shortcuts?.keys("editor.addToChat") ?? ["Ctrl+Enter"])
    .filter((binding) => {
      const parts = binding.split("+");
      return !reserved(parts.at(-1)!, parts.includes("Ctrl"), parts.includes("Alt"));
    })
    .join(" / ");
  return {
    addToChat: (event: KeyboardEvent) => !reservedEvent(event) && addToChat(event),
    addHint: label ? " · " + label : "",
    find: (event: KeyboardEvent) =>
      (!reservedEvent(event) && projectSearch(event)) ||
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
