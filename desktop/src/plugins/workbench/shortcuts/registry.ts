import type { ConfigurationScope } from "../../configuration/types.ts";
import {
  defaults,
  type ShortcutHandler,
  type ShortcutOverrides,
  type Shortcuts,
  type ShortcutSnapshot,
} from "./catalog.ts";
import { chord, focusScope, isComposing, validKey } from "./keyboard.ts";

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
  function keys(id: string) {
    const action = find(id);
    return action ? (snapshot.overrides[id] ?? action.defaults) : [];
  }
  function conflicts(id: string, candidate: readonly string[]) {
    const action = find(id);
    return snapshot.actions.filter(
      (other) =>
        other.id !== id &&
        (other.scope === "global" ||
          action?.scope === "global" ||
          action?.scope === other.scope) &&
        keys(other.id).some((key) => candidate.includes(key)),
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
      const clashes = conflicts(id, values);
      if (clashes.length && !replace) throw Error("快捷键冲突");
      const patch = { ...snapshot.overrides };
      for (const other of clashes)
        patch[other.id] = keys(other.id).filter((key) => !values.includes(key));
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
    function handle(event: KeyboardEvent) {
      if (composing || event.defaultPrevented || isComposing(event)) return;
      if (!event.ctrlKey && !event.altKey && !event.key.startsWith("F")) return;
      const key = chord(event);
      if (!key || !validKey(key)) return;
      const focus = focusScope(event.target);
      if (
        !focus ||
        host.document.querySelector("[aria-modal=true]:not([hidden])")
      )
        return;
      const candidates =
        focus === "terminal" || focus === "global"
          ? [focus]
          : [focus, "global"];
      for (const scope of candidates) {
        for (const action of snapshot.actions) {
          if (
            action.scope !== scope ||
            !(snapshot.overrides[action.id] ?? action.defaults).includes(key)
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
    }
    host.addEventListener("compositionstart", start, true);
    host.addEventListener("compositionend", end, true);
    host.addEventListener("blur", end);
    host.addEventListener("keydown", handle, true);
    return () => {
      host.removeEventListener("compositionstart", start, true);
      host.removeEventListener("compositionend", end, true);
      host.removeEventListener("blur", end);
      host.removeEventListener("keydown", handle, true);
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
