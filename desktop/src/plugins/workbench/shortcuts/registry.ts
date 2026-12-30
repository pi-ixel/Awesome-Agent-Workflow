import type { ConfigurationScope } from "../../configuration/types.ts";
import {
  defaults,
  type ShortcutHandler,
  type ShortcutScope,
  type ShortcutOverrides,
  type Shortcuts,
  type ShortcutSnapshot,
} from "./catalog.ts";
import { chord, focusScope, isComposing, validKey } from "./keyboard.ts";

// A terminal owns its keyboard exclusively. Other scoped views share global actions.
function applies(scope: ShortcutScope, focus: ShortcutScope) {
  return scope === focus || (scope === "global" && focus !== "terminal");
}
function overlaps(a: ShortcutScope, b: ShortcutScope) {
  return applies(a, b) || applies(b, a);
}
function editingText(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest(
      "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]",
    )
  );
}

export function readOverrides(value: unknown): ShortcutOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result = new Map<string, readonly string[]>();
  for (const [id, raw] of Object.entries(value)) {
    if (!/^[a-zA-Z][\w-]*\.[\w.-]+$/.test(id)) continue;
    // A scalar binding is the legacy single-key form. [] explicitly unbinds.
    const keys: unknown = typeof raw === "string" ? [raw] : raw;
    if (
      Array.isArray(keys) &&
      keys.every((key) => typeof key === "string" && validKey(key))
    )
      result.set(id, [...new Set<string>(keys)]);
  }
  return Object.fromEntries(result);
}

export function createShortcuts(
  scope: ConfigurationScope,
  openSettings: () => void,
) {
  let overrides: ShortcutOverrides = {};
  try {
    overrides = readOverrides(scope.read()?.shortcutOverrides);
  } catch {
    /* Unreadable settings use defaults until the next successful update. */
  }
  let snapshot: ShortcutSnapshot = {
    actions: [],
    overrides,
    filter: "",
    request: 0,
  };
  const leases = new Map<string, number>();
  const listeners = new Set<() => void>();
  const handlers = new Map<string, Set<ShortcutHandler>>();
  function publish(change: Partial<ShortcutSnapshot>) {
    snapshot = { ...snapshot, ...change };
    for (const notify of listeners) notify();
  }
  const unsubscribe = scope.subscribe((record) =>
    publish({ overrides: readOverrides(record.shortcutOverrides) }),
  );
  function find(id: string) {
    return snapshot.actions.find((action) => action.id === id);
  }
  // Previously configured bindings win over newly introduced defaults,
  // even before the corresponding editor or language plugin mounts.
  const dormant = new Set([
    "editor.recentTabs",
    "editor.inlineEdit",
    "tree.rename",
  ]);
  function customized() {
    return Object.keys(snapshot.overrides).flatMap(
      (id) =>
        find(id) ??
        (dormant.has(id)
          ? []
          : (defaults.find((action) => action.id === id) ?? [])),
    );
  }
  function keys(id: string, action = find(id)): readonly string[] {
    if (!action) return [];
    if (snapshot.overrides[id]) return snapshot.overrides[id];
    const claims = customized();
    if (!claims.length) return action.defaults;
    return action.defaults.filter(
      (key) =>
        !claims.some(
          (other) =>
            overlaps(action.scope, other.scope) &&
            snapshot.overrides[other.id]?.includes(key),
        ),
    );
  }
  function conflicts(id: string, candidate: readonly string[]) {
    const action = find(id);
    if (!action) return [];
    return [...new Set([...snapshot.actions, ...customized()])].filter(
      (other) =>
        other.id !== id &&
        overlaps(action.scope, other.scope) &&
        (snapshot.overrides[other.id] ?? keys(other.id)).some((key) =>
          candidate.includes(key),
        ),
    );
  }
  function store(next: ShortcutOverrides) {
    scope.update({ shortcutOverrides: next });
  }
  const service: Shortcuts = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    keys,
    conflicts,
    label: (id) => keys(id).join(" / "),
    open(filter = "") {
      publish({ filter, request: snapshot.request + 1 });
      openSettings();
    },
    enable(...ids) {
      const requested = new Set(ids);
      const actions = defaults.filter((action) => requested.has(action.id));
      if (requested.size !== actions.length) throw Error("未知的快捷键动作");
      const added = actions.filter((action) => !leases.has(action.id));
      for (const { id } of actions) leases.set(id, (leases.get(id) ?? 0) + 1);
      if (added.length) publish({ actions: [...snapshot.actions, ...added] });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const removed = new Set<string>();
        for (const { id } of actions) {
          const count = leases.get(id) ?? 0;
          if (count > 1) leases.set(id, count - 1);
          else {
            leases.delete(id);
            removed.add(id);
            handlers.delete(id);
          }
        }
        if (removed.size)
          publish({
            actions: snapshot.actions.filter(
              (action) => !removed.has(action.id),
            ),
          });
      };
    },
    register(action) {
      if (
        find(action.id) ||
        defaults.some((entry) => entry.id === action.id) ||
        !action.defaults.every(validKey) ||
        !/^[a-zA-Z][\w-]*\.[\w.-]+$/.test(action.id)
      )
        throw Error("快捷键动作无效或已注册");
      publish({ actions: [...snapshot.actions, action] });
      return () => {
        if (!snapshot.actions.includes(action)) return;
        handlers.delete(action.id);
        publish({ actions: snapshot.actions.filter((a) => a !== action) });
      };
    },
    bind(id, handler) {
      const group = handlers.get(id) ?? new Set<ShortcutHandler>();
      handlers.set(id, group);
      group.add(handler);
      return () => {
        group.delete(handler);
        if (!group.size && handlers.get(id) === group) handlers.delete(id);
      };
    },
    update(id, next, replace = false) {
      const action = find(id);
      if (!action) throw Error("动作已移除");
      const values = [...new Set(next ?? action.defaults)];
      if (!values.every(validKey)) throw Error("系统保留或不支持的快捷键");
      if (
        action.scope !== "terminal" &&
        values.includes("Ctrl+Shift+F") &&
        !find("global.projectSearch")
      )
        throw Error("项目全文搜索正在使用 Ctrl+Shift+F");
      const clashes = conflicts(id, values);
      if (clashes.length && !replace) throw Error("快捷键冲突");
      const patch = { ...snapshot.overrides };
      for (const other of clashes)
        patch[other.id] = (
          snapshot.overrides[other.id] ?? keys(other.id)
        ).filter((key) => !values.includes(key));
      if (next === undefined) delete patch[id];
      else patch[id] = values;
      store(patch);
    },
    reset: () => store({}),
  };
  function attach(host: Window) {
    let composing = false;
    const start = () => {
      composing = true;
    };
    const end = () => {
      composing = false;
    };
    function handle(event: KeyboardEvent, global: boolean) {
      if (composing || event.defaultPrevented || isComposing(event)) return;
      if (!event.ctrlKey && !event.altKey && !event.key.startsWith("F")) return;
      const key = chord(event);
      if (!key || !validKey(key)) return;
      // The non-modal file find bar allows only the project search command
      // to cross its boundary. Other dialogs still own all their shortcuts.
      const bar =
        event.target instanceof Element
          ? event.target.closest(
              '[role="dialog"],[role="menu"],[inert],[hidden],[data-shortcut-capture],[data-browser-viewport],.xterm',
            )
          : null;
      const inFind =
        bar !== null &&
        bar.hasAttribute("data-file-find") &&
        !bar.matches("[inert],[hidden]");
      const focus = focusScope(inFind ? bar.parentElement : event.target);
      if (
        !focus ||
        host.document.querySelector("[aria-modal=true]:not([hidden])")
      )
        return;
      if (
        key === "Ctrl+Shift+F" &&
        focus !== "terminal" &&
        !find("global.projectSearch")
      )
        return;
      for (const action of snapshot.actions) {
        // CM6 can handle a printable Shift chord as its unshifted binding.
        // Dispatch only the configured project search before the editor keymap.
        const editorSearch =
          (focus === "editor" || inFind) &&
          action.id === "global.projectSearch";
        if (
          (inFind && !editorSearch) ||
          (action.scope === "global" && !editorSearch) !== global ||
          !applies(action.scope, focus) ||
          !keys(action.id, action).includes(key)
        )
          continue;
        if (
          global &&
          action.id !== "global.projectSearch" &&
          !(action.id === "global.settings" && focus === "editor") &&
          !(action.id === "global.problems" && focus === "editor") &&
          editingText(event.target)
        )
          continue;
        const group = handlers.get(action.id);
        if (!group) continue;
        for (const run of [...group].reverse()) {
          if (!run(event)) continue;
          event.preventDefault();
          event.stopImmediatePropagation();
          return;
        }
      }
    }
    // Capture scoped commands before the editor's own keymap. Run global
    // fallback only after voice, existing search and focused controls had first refusal.
    const scoped = (event: KeyboardEvent) => handle(event, false);
    const fallback = (event: KeyboardEvent) => handle(event, true);
    host.addEventListener("compositionstart", start, true);
    host.addEventListener("compositionend", end, true);
    host.addEventListener("blur", end);
    host.addEventListener("focusin", end, true);
    host.addEventListener("keydown", scoped, true);
    host.addEventListener("keydown", fallback);
    return () => {
      host.removeEventListener("compositionstart", start, true);
      host.removeEventListener("compositionend", end, true);
      host.removeEventListener("blur", end);
      host.removeEventListener("focusin", end, true);
      host.removeEventListener("keydown", scoped, true);
      host.removeEventListener("keydown", fallback);
    };
  }
  return {
    service,
    attach,
    dispose() {
      unsubscribe();
      leases.clear();
      handlers.clear();
      listeners.clear();
      scope.dispose();
    },
  };
}
