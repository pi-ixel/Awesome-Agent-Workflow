import { defaults, type Shortcuts, type ShortcutScope } from "./catalog.ts";

export function isComposing(event: KeyboardEvent) {
  return (
    event.isComposing ||
    event.keyCode === 229 ||
    event.key === "Process" ||
    event.key === "Dead" ||
    event.getModifierState?.("AltGraph")
  );
}

const physical: Record<string, string> = {
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Equal: "=",
  Minus: "-",
  Backquote: "`",
};
export function chord(event: KeyboardEvent): string {
  if (
    isComposing(event) ||
    ["Shift", "Control", "Meta", "Alt", "AltGraph", "Unidentified"].includes(
      event.key,
    )
  )
    return "";
  const key =
    // Keep Latin layouts logical, but honor the physical shortcut on non-Latin layouts.
    (/^Key[A-Z]$/.test(event.code) &&
    event.key.length === 1 &&
    !/^[a-z]$/i.test(event.key)
      ? event.code.slice(-1)
      : undefined) ??
    physical[event.code] ??
    (/^Digit\d$/.test(event.code)
      ? event.code.slice(-1)
      : event.key === " "
        ? "Space"
        : event.key.length === 1
          ? event.key.toUpperCase()
          : event.key);
  return [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Meta",
    key,
  ]
    .filter(Boolean)
    .join("+");
}
export function validKey(value: string) {
  // Do not let shortcuts intercept normal typing, system control or clipboard keys.
  if (
    /^(?:Alt\+(?:Tab|F4|Space|Escape)|Ctrl\+(?:Alt\+Delete|Escape|Shift\+Escape|[ACVX])|Shift\+F10|Alt\+Shift\+Tab)$/.test(
      value,
    )
  )
    return false;
  return (
    /^(?:Ctrl\+|Alt\+|Shift\+)?F(?:[1-9]|1\d|2[0-4])$/.test(value) ||
    /^(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|[./,;='[\]\\`-]|F(?:[1-9]|1\d|2[0-4])|Enter|Space|Backspace|Delete|Tab|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert)$/.test(
      value,
    )
  );
}
/** Popovers own focus and dispatch locally, but use the same bindings and IME rules. */
export function matchesShortcut(
  shortcuts: Shortcuts | undefined,
  id: string,
  event: KeyboardEvent,
) {
  if (event.defaultPrevented || isComposing(event)) return false;
  const keys = shortcuts
    ? shortcuts.keys(id)
    : defaults.find((action) => action.id === id)?.defaults;
  return keys?.includes(chord(event)) ?? false;
}
export function focusScope(target: EventTarget | null): ShortcutScope | null {
  if (!(target instanceof Element)) return "global";
  if (
    target.closest(
      '[inert],[hidden],[aria-modal=true],[role=dialog],[role=menu],[data-voice-shortcut],[data-shortcut-capture],[data-testid="browser-panel"],[data-browser-viewport]',
    )
  )
    return null;
  const owner = target.closest<HTMLElement>(
    '[data-shortcut-scope],.xterm,[data-testid="terminal-panel"]',
  );
  if (!owner) return "global";
  const scope = owner.dataset.shortcutScope;
  if (
    scope === "terminal" ||
    owner.matches('.xterm,[data-testid="terminal-panel"]')
  )
    return "terminal";
  if (
    scope === "editor" ||
    scope === "tree" ||
    scope === "problems" ||
    scope === "chat"
  ) {
    if (scope !== "chat" && target.closest("input,textarea,select"))
      return "global";
    return scope;
  }
  return "global";
}
