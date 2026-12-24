// Window lifetime only. Startup never opts a user in.
type Preference = "unavailable" | "off" | "on";
let probe: (() => Promise<boolean>) | undefined;
let mounted = 0;
// A reload can restore an explicit choice, never a session token or grant.
const preferenceKey = "aaw.code-navigation.window.v1";
function optedIn() {
  try {
    return sessionStorage.getItem(preferenceKey) === "on";
  } catch {
    return false;
  }
}
type Scope = "ssh" | "unbound" | "ready";
let scope: Scope = "unbound";
const scopeListeners = new Set<() => void>();
function updateScope(next: Scope) {
  if (next === scope) return;
  scope = next;
  for (const notify of scopeListeners) notify();
}
function refresh() {
  const check = probe;
  if ((mounted || optedIn()) && check && value === "unavailable")
    void check().then((ok) => {
      if (ok && probe === check && value === "unavailable") publish(optedIn() ? "on" : "off");
    });
}
let value: Preference = "unavailable";
const subscribers = new Set<() => void>();
function publish(next: Preference) {
  if (value === next) return;
  value = next;
  for (const cb of subscribers) cb();
}
export const navigationPreference = {
  scope: () => scope,
  subscribeScope: (notify: () => void) => {
    scopeListeners.add(notify);
    return () => {
      scopeListeners.delete(notify);
    };
  },
  register: (
    check: () => Promise<boolean>,
    observe?: (update: (scope: Scope) => void) => () => void,
  ) => {
    probe = check;
    const stop = observe?.((next) => {
      if (probe === check) updateScope(next);
    });
    refresh();
    return () => {
      stop?.();
      if (probe === check) {
        updateScope("unbound");
        probe = undefined;
        publish("unavailable");
      }
    };
  },
  inspect: () => {
    mounted++;
    refresh();
    return () => {
      mounted--;
    };
  },
  read: () => value,
  subscribe: (cb: () => void) => {
    subscribers.add(cb);
    return () => {
      subscribers.delete(cb);
    };
  },
  supported: () => {
    if (value === "unavailable") publish("off");
  },
  set: (enabled: boolean) => {
    if (value === "unavailable") return;
    try {
      if (enabled) sessionStorage.setItem(preferenceKey, "on");
      else sessionStorage.removeItem(preferenceKey);
    } catch {
      // Storage disabled: keep this choice in memory only.
    }
    publish(enabled ? "on" : "off");
  },
};
