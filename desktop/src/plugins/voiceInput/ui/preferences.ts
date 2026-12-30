import type { VoiceHost } from "../../../contracts/voiceInput/types.ts";
import { useSyncExternalStore } from "react";
export type Rule = {
  from: string;
  to: string;
  context?: string;
  exclude?: string;
  project?: string;
};
export function aliases(from: string) {
  return [
    ...new Set(
      from
        .split(/[,，、\n]/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}
export function conflict(shortcut: string) {
  return /^(Ctrl\+([ACFVXSZYPRNTWLOHJKBUIGDE]|[0-9]|[=+-])|Ctrl\+Shift\+[CFIJNPRSTVWZ]|Alt\+[DF])$/.test(
    shortcut,
  );
}
export async function changeDevice(
  host: VoiceHost,
  device: number,
  warn: (message: string) => void,
) {
  try {
    await host.control("idle", "");
    save({ device });
    warn("");
  } catch {
    warn("请先结束听写或底噪测量，再切换麦克风");
  }
}
export const defaults = {
  enabled: true,
  calibration: {} as Record<string, number>,
  device: -1,
  noise: true,
  shortcut: "Ctrl+Shift+D",
  mode: "auto",
  silence: 60,
  idle: 60,
  correct: true,
  rules: [] as Rule[],
};
const key = "aaw.voiceInput.1";
function read() {
  try {
    return {
      ...defaults,
      ...JSON.parse(localStorage.getItem(key) ?? "{}"),
    } as typeof defaults;
  } catch {
    return defaults;
  }
}
let prefs = read();
const listeners = new Set<() => void>();
function notify() {
  prefs = read();
  listeners.forEach((fn) => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(fn);
    if (!listeners.size) window.removeEventListener("storage", notify);
  };
}
export const usePrefs = () => useSyncExternalStore(subscribe, () => prefs);
export function save(change: Partial<typeof defaults>) {
  localStorage.setItem(key, JSON.stringify({ ...prefs, ...change }));
  notify();
}
export function resetVoicePreferences() {
  save({ ...defaults, rules: prefs.rules });
}

export function observeVoiceEnabled(listener: (enabled: boolean) => void) {
  let last = prefs.enabled;
  listener(last);
  return subscribe(() => {
    if (last === prefs.enabled) return;
    last = prefs.enabled;
    listener(last);
  });
}
