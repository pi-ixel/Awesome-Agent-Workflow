export function projectFind(e: KeyboardEvent) {
  return e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey &&
    !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented &&
    (e.code === "KeyF" || e.key.toLowerCase() === "f");
}
