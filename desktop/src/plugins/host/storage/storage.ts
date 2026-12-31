import type { HostManagedStorage, HostStorage } from "../types.ts";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { createStore } from "zustand/vanilla";
import { retainedSessions, finishSessionRecovery } from "./sessionRecovery.ts";

const configurationKeys = new Set([
  "aaw-desktop.settings.v1",
  "aaw-desktop/session-deletions.v1",
  "aaw-desktop/model-probe-sessions.v1",
  "aaw-desktop/session-forks.v1",
  "aaw-desktop.auth.v1",
  "aaw-desktop.personal-tools.v1",
  "aaw-desktop/workspace/v1",
  "aaw-desktop/remote-projects/v1",
  "aaw-desktop/sidebar/view",
  "aaw-desktop/storage-reminders.v1",
  "aaw-desktop/scheduled-tasks.v1",
  "aaw-desktop/task-board.v1",
  "aaw-desktop/task-board-assistant.v1",
  "aaw-desktop/supervisor.v1",
  "aaw-desktop/supervisor-permissions.v1",
  "aaw-desktop/supervisor-oversight.v1",
  "aaw-desktop/supervisor-bot-ideas.v1",
  "aaw-desktop/supervisor-review.v1",
  "aaw-desktop/supervisor-copies.v1",
  "aaw-desktop/supervisor-view.v1",
  "aaw-desktop/supervisor-settings.v1",
  "aaw-desktop/experiments.v1",
  "aaw-desktop/skill-packages.v1",
  // 工坊的两项设置（自定义项目根目录 + 每个工具项目最后用的那条会话）。
  // 以前漏在这里，于是它只写进了 WebView2 的 localStorage：搬资料目录、换机器、
  // 换一个 WebView2 profile，这两项全丢——「继续开发」回到哪条会话就没保证了。
  // 2026-11-24 实机 `workshop-store-difference.json` 记的就是这个差异。
  "aaw-desktop.tools-workshop.v1",
  "aaw-desktop.tool-agent-sessions.v1",
  "aaw-desktop/close-to-tray.v1",
  "aaw-desktop/right-panel/zcode-v1",
  "aaw-desktop/right-panel/v1",
  "aaw:document-outline-width",
]);
const legacySessionKeys = new Set([
  "aaw-desktop/archived-sessions.v1",
  "aaw-desktop/archived-session-metadata.v1",
  "aaw-desktop/session-project-owners.v1",
  "aaw-desktop/session-working-directories.v1",
  "aaw-desktop/session-unread-replies.v1",
]);
export function isNativeConfigurationKey(key: string): boolean {
  return (
    configurationKeys.has(key) ||
    [
      "aaw-desktop/layout/",
      "aaw-desktop/file-split/",
      "aaw-desktop/legacy-owner/",
      // 工作流的会话归属、运行设置、节点计划与通知状态：存应用数据目录，不占 WebView 本地存储。
      "aaw-workflow/",
    ].some((prefix) => key.startsWith(prefix))
  );
}

type Records = Record<string, string | null>;
export function isConversationTextKey(key: string): boolean {
  return (
    key.startsWith("aaw-desktop/draft/") ||
    key.startsWith("aaw-desktop/prompt-history/") ||
    key.startsWith("aaw-desktop/session-projects/")
  );
}

function createNativeRecords(
  matches: (key: string) => boolean,
  conversationText: boolean,
) {
  let persisted: Records | undefined;
  let pending = new Map<string, string | null>();
  const inFlight = new Map<string, string | null>();
  let writer: Promise<void> | undefined;
  let confirmed: Promise<void> | undefined;
  let loading: Promise<void> | undefined;
  const status = createStore(() => ({ error: "", saving: false }));

  function load(): void | Promise<void> {
    if (!isTauri() || persisted) return;
    loading ??= (async () => {
      try {
        const legacy = Object.fromEntries(
          Object.keys(localStorage)
            .filter(matches)
            .map((key) => [key, localStorage.getItem(key)]),
        );
        persisted = await invoke("storage_configuration_load", {
          legacy,
          conversationText,
        });
        status.setState({ error: "" });
      } catch (error) {
        status.setState({ error: String(error) });
      }
    })().finally(() => {
      loading = undefined;
    });
    return loading;
  }

  function flush(): void | Promise<void> {
    if (!isTauri()) return;
    if (confirmed) return confirmed.catch(() => {}).then(() => flush());
    if (!pending.size && !writer) return;
    writer ??= (async () => {
      status.setState({ saving: true });
      await load();
      if (!persisted) return;
      while (pending.size) {
        const batch = pending;
        pending = new Map();
        const changes = Object.fromEntries(batch);
        try {
          await invoke("storage_configuration_write", {
            changes,
            conversationText,
          });
          Object.assign(persisted, changes);
          status.setState({ error: "" });
        } catch (error) {
          pending = new Map([...batch, ...pending]);
          status.setState({ error: String(error) });
          return;
        }
      }
    })().finally(() => {
      writer = undefined;
      if (!status.getState().error) inFlight.clear();
      status.setState({ saving: false });
    });
    return writer;
  }

  function writeConfirmed(changes: Readonly<Record<string, string>>): Promise<void> {
    const previous = confirmed ?? writer;
    const task = Promise.resolve(previous).catch(() => {}).then(async () => {
      await load();
      if (!persisted) throw new Error(status.getState().error || "配置存储未就绪");
      const replaced = new Map<string, string | null>();
      for (const key of Object.keys(changes)) {
        if (pending.has(key)) {
          replaced.set(key, pending.get(key) ?? null);
          pending.delete(key);
        }
      }
      try {
        await invoke("storage_configuration_write", { changes, conversationText });
      } catch (error) {
        pending = new Map([...replaced, ...pending]);
        throw error;
      }
      Object.assign(persisted, changes);
      for (const key of Object.keys(changes)) {
        if (!pending.has(key)) inFlight.delete(key);
      }
      if (!pending.size) status.setState({ error: "" });
    }).finally(() => {
      if (confirmed !== task) return;
      confirmed = undefined;
      void flush();
    });
    confirmed = task;
    return task;
  }

  return {
    load,
    flush,
    status,
    writeConfirmed,
    getItem(key: string) {
      if (inFlight.has(key)) return inFlight.get(key) ?? null;
      return persisted ? (persisted[key] ?? null) : localStorage.getItem(key);
    },
    setItem(key: string, value: string | null) {
      pending.set(key, value);
      inFlight.set(key, value);
      void flush();
    },
    adopt(values: Readonly<Record<string, string | null>>) {
      // Rust 已在交接锁内验证并保存，不触发二次写入。
      if (persisted) Object.assign(persisted, values);
    },
    migrated(key: string) {
      return !!persisted && Object.hasOwn(persisted, key);
    },
    keys() {
      return persisted
        ? Object.keys(persisted)
        : Object.keys(localStorage).filter(matches);
    },
    bytes() {
      return (
        persisted && new TextEncoder().encode(JSON.stringify(persisted)).length
      );
    },
  };
}

const configuration = createNativeRecords(isNativeConfigurationKey, false);
const conversation = createNativeRecords(isConversationTextKey, true);
export const nativeConfigurationStatus = configuration.status;
export const nativeConversationTextStatus = conversation.status;

export function migratedConfigurationKey(key: string): boolean {
  return (isConversationTextKey(key) ? conversation : configuration).migrated(
    key,
  );
}

export async function loadNativeConfiguration(): Promise<void> {
  await Promise.all([configuration.load(), conversation.load()]);
}

export async function flushNativeConfiguration(): Promise<void> {
  await Promise.all([configuration.flush(), conversation.flush()]);
}

export const desktopManagedStorage: HostManagedStorage = {
  retainedSessions,
  finishSessionRecovery,
  available: () => isTauri(),
  request: (command, args) => invoke(command, args),
  load: loadNativeConfiguration,
  flush: flushNativeConfiguration,
  async flushConfiguration() { await configuration.flush(); },
  migrated: migratedConfigurationKey,
  isManagedKey: (key) =>
    isNativeConfigurationKey(key) || isConversationTextKey(key),
  conversationKeys: () => conversation.keys(),
  adoptConversationDraft: (values) => conversation.adopt(values),
  configurationBytes: () => configuration.bytes(),
  configurationError: () => nativeConfigurationStatus.getState().error,
  conversationError: () => nativeConversationTextStatus.getState().error,
};

function nativeRecords(key: string) {
  if (!isTauri()) return;
  if (isNativeConfigurationKey(key)) return configuration;
  if (isConversationTextKey(key)) return conversation;
}

function change(key: string, value: string | null): void {
  const records = nativeRecords(key);
  if (records) records.setItem(key, value);
  else if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
}

async function setConfigurationItems(changes: Readonly<Record<string, string>>): Promise<void> {
  const keys = Object.keys(changes);
  if (keys.some((key) => !isNativeConfigurationKey(key)))
    throw new Error("未登记的配置键");
  if (isTauri()) return configuration.writeConfirmed(changes);
  const previous = new Map<string, string | null>();
  try {
    for (const key of keys) {
      const old = localStorage.getItem(key);
      localStorage.setItem(key, changes[key]!);
      previous.set(key, old);
    }
  } catch (error) {
    for (const [key, value] of [...previous].reverse()) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    throw error;
  }
}

export const webviewStorage: HostStorage = {
  configurationKeys: () => configuration.keys(),
  managed: desktopManagedStorage,
  getItem(key) {
    const records = nativeRecords(key);
    return records ? records.getItem(key) : localStorage.getItem(key);
  },
  setItem: change,
  async setConfigurationItem(key, value) {
    if (!isTauri() && legacySessionKeys.has(key)) {
      localStorage.setItem(key, value);
      return;
    }
    await setConfigurationItems({ [key]: value });
  },
  setConfigurationItems,
  removeItem: (key) => change(key, null),
};
