import type { ConfigurationScope } from "../../configuration/types.ts";
import {
  isRemoteProjectPath,
  parseRemoteProjectPath,
} from "../../../shared/panelPaths.ts";

// This is the editor's own persisted font size, independent of the chrome.
const fontSize = 14;
export const defaultEditorPreferences = {
  renderJavaDocs: false,
  autoSave: true,
  autoSaveDelayMs: 3000,
  saveOnBlur: true,
  remoteAutoSave: false,
  fontFamily: "Consolas, 'Cascadia Mono', monospace",
  fontSize,
  softWrap: true,
  tabSize: 4,
  inlineEdit: true,
  editorContext: true,
};
export type EditorPreferences = Readonly<typeof defaultEditorPreferences>;
type Options = Omit<EditorPreferences, "remoteAutoSave" | "saveOnBlur">;
export type EditorCapability =
  "autoSave" | "remoteAutoSave" | "font" | "tabSize" | "softWrap" | "editorContext";
export interface EditorPreferenceService {
  enable(...capabilities: EditorCapability[]): () => void;
  supports(capability?: EditorCapability): boolean;
  read(this: void, root?: string | null, fileType?: string): EditorPreferences;
  subscribe(this: void, listener: () => void): () => void;
  update(this: void, patch: Partial<Options>): void;
  setRemoteAutoSave(this: void, root: string, enabled: boolean): void;
  setSoftWrap(this: void, fileType: string, value: boolean | undefined): void;
  reset(this: void): void;
}
function bounded(value: unknown, fallback: number, min: number, max: number) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : fallback;
}
function settings(value: unknown): Options {
  const raw: Record<string, unknown> =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const d = defaultEditorPreferences;
  const fontSize = bounded(raw.fontSize, d.fontSize, 8, 72);
  return {
    renderJavaDocs: raw.renderJavaDocs === true,
    autoSave: raw.autoSave !== false,
    autoSaveDelayMs: bounded(
      raw.autoSaveDelayMs,
      d.autoSaveDelayMs,
      100,
      600000,
    ),
    fontSize,
    fontFamily:
      typeof raw.fontFamily === "string" &&
      raw.fontFamily.trim() &&
      raw.fontFamily.length <= 160 &&
      !/[;{}\r\n]/.test(raw.fontFamily)
        ? raw.fontFamily.trim()
        : d.fontFamily,
    tabSize: bounded(raw.tabSize, d.tabSize, 1, 16),
    softWrap: raw.softWrap !== false,
    inlineEdit: raw.inlineEdit !== false,
    editorContext: raw.editorContext !== false,
  };
}
function flags(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (pair): pair is [string, boolean] => typeof pair[1] === "boolean",
    ),
  );
}
export function createEditorPreferences(scope: ConfigurationScope) {
  let record;
  try {
    record = scope.read();
  } catch {
    record = null;
  }
  let options = settings(record?.editorPreferences);
  let remote = flags(record?.editorRemoteSave);
  let wrap = flags(record?.editorSoftWrap);
  const cache = new Map<string, EditorPreferences>();
  const listeners = new Set<() => void>();
  const leases = new Map<EditorCapability, number>();
  function notify() {
    cache.clear();
    for (const listener of listeners) listener();
  }
  const unsubscribe = scope.subscribe((next) => {
    options = settings(next.editorPreferences);
    remote = flags(next.editorRemoteSave);
    wrap = flags(next.editorSoftWrap);
    notify();
  });
  const service: EditorPreferenceService = {
    enable(...capabilities) {
      const requested = new Set(capabilities);
      for (const key of requested) leases.set(key, (leases.get(key) ?? 0) + 1);
      notify();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        for (const key of requested) {
          const count = leases.get(key) ?? 0;
          if (count <= 1) leases.delete(key);
          else leases.set(key, count - 1);
        }
        notify();
      };
    },
    supports(capability) {
      return capability === undefined
        ? leases.size > 0
        : leases.has(capability);
    },
    read(root, fileType) {
      const projectId = root && parseRemoteProjectPath(root)?.projectId;
      const autoSave =
        root && isRemoteProjectPath(root)
          ? !!projectId && remote[projectId] === true
          : options.autoSave;
      const remoteAutoSave = !!projectId && autoSave;
      const key = fileType?.toLowerCase();
      const softWrap =
        key && Object.hasOwn(wrap, key) ? wrap[key]! : options.softWrap;
      const id = [autoSave, remoteAutoSave, softWrap].join("/");
      const old = cache.get(id);
      if (old) return old;
      const current = {
        ...options,
        autoSave,
        saveOnBlur: autoSave,
        remoteAutoSave,
        softWrap,
      };
      cache.set(id, current);
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update(patch) {
      scope.update({ editorPreferences: settings({ ...options, ...patch }) });
    },
    setRemoteAutoSave(root, enabled) {
      const projectId = parseRemoteProjectPath(root)?.projectId;
      if (!projectId) throw Error("无效的 SSH 项目");
      const next = { ...remote };
      if (enabled) next[projectId] = true;
      else delete next[projectId];
      scope.update({ editorRemoteSave: next });
    },
    setSoftWrap(fileType, value) {
      const next = { ...wrap };
      if (value === undefined) delete next[fileType.toLowerCase()];
      else next[fileType.toLowerCase()] = value;
      scope.update({ editorSoftWrap: next });
    },
    reset() {
      scope.update({
        editorPreferences: settings(null),
        editorRemoteSave: {},
        editorSoftWrap: {},
      });
    },
  };
  return {
    service,
    dispose() {
      unsubscribe();
      scope.dispose();
      leases.clear();
      listeners.clear();
      cache.clear();
    },
  };
}
