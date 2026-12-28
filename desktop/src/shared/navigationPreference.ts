// 重启只恢复用户明确开启的选择，每次重新校验项目权限。
type Preference = "unavailable" | "off" | "on";
type Probe = (restore: boolean) => Promise<boolean>;
let probe: Probe | undefined;
let checking: Probe | undefined;
let mounted = 0;
// A reload can restore an explicit choice, never a session token or grant.
const preferenceKey = "aaw.code-navigation.enabled.v1";
function optedIn() {
  try {
    return localStorage.getItem(preferenceKey) === "on";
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
  const restore = optedIn();
  if ((!mounted && !restore) || !check || checking === check || value !== "unavailable") return;
  checking = check;
  void check(restore).catch(() => false).then((ok) => {
    if (checking === check) checking = undefined;
    if (ok && probe === check && value === "unavailable" && restore === optedIn())
      publish(restore ? "on" : "off");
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
    check: Probe,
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
        checking = undefined;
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
      if (enabled) localStorage.setItem(preferenceKey, "on");
      else localStorage.removeItem(preferenceKey);
    } catch {
      // Storage disabled: keep this choice in memory only.
    }
    publish(enabled ? "on" : "off");
  },
};
