import type { SessionItem, UserMessageItem } from "./types.ts";
import { nativeMessageImages } from "./snapshotStorage.ts";
import type { StorageItem } from "../../diagnostics/service.ts";

type SavedUser = Pick<
  UserMessageItem,
  "text" | "attachments" | "imageFallbackText"
> & {
  /** 附件仍在，但这条记录已经无法定位到当前回放的消息顺序。 */
  readonly retained?: true;
};

function mergeSavedUsers(
  previous: readonly SavedUser[],
  users: readonly SavedUser[],
): readonly SavedUser[] {
  const unmatched = new Map<string, SavedUser[]>();
  for (const user of users) {
    if (!user.attachments?.length) continue;
    const matches = unmatched.get(user.text) ?? [];
    matches.push(user);
    unmatched.set(user.text, matches);
  }
  const retained: SavedUser[] = [];
  for (const old of previous) {
    if (!old.attachments?.length) continue;
    const matches = unmatched.get(old.text);
    const index =
      matches?.findIndex(
        (user) =>
          old.imageFallbackText === user.imageFallbackText &&
          (old.attachments === user.attachments ||
            JSON.stringify(old.attachments) === JSON.stringify(user.attachments)),
      ) ?? -1;
    if (index < 0) retained.push(old.retained ? old : { ...old, retained: true });
    else matches?.splice(index, 1);
  }
  return retained.length ? [...users, ...retained] : users;
}
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("aaw-message-images", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("sessions");
    let blocked = false;
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("图片历史存储被占用"));
    };
    request.onerror = () =>
      reject(request.error ?? new Error("图片历史存储失败"));
  });
}
/** Cache and write ordering belong to the Project that owns the sessions. */
export function createMessageImageHistory() {
  const memory = new Map<string, readonly SavedUser[]>();
  const loadedScopes = new Set<string>();
  const scopeWrites = new Map<string, Promise<void>>();
  const saveErrors = new Map<string, string>();
  const deletedScopes = new Set<string>();
  let writes: Promise<void> = Promise.resolve();
  let active = true;
  let migrationError: string | undefined;
  const legacy = new Map<string, StorageItem>();

  function save(scope: string, items: readonly SessionItem[]): Promise<void> {
    if (!active || deletedScopes.has(scope)) return Promise.resolve();
    const users = items
      .filter((item): item is UserMessageItem => item.kind === "user")
      .map(({ text, attachments, imageFallbackText }) => ({
        text,
        attachments,
        ...(imageFallbackText ? { imageFallbackText } : {}),
      }));
    if (!users.some((item) => item.attachments?.length))
      return Promise.resolve();
    return persist(scope, users);
  }

  function persist(scope: string, users: readonly SavedUser[]): Promise<void> {
    writes = writes
      .catch(() => {})
      .then(async () => {
        if (deletedScopes.has(scope)) return;
        const current = mergeSavedUsers(memory.get(scope) ?? [], users);
        memory.set(scope, current);
        // 初次保存之前读旧文件。读取失败时保留待写内容并报告错误。
        const merged = loadedScopes.has(scope)
          ? current
          : mergeSavedUsers(await readStored(scope), current);
        memory.set(scope, merged);
        loadedScopes.add(scope);
        if (nativeMessageImages.available()) {
          await nativeMessageImages.write(scope, JSON.stringify(merged));
          return;
        }
        if (typeof indexedDB === "undefined") return;
        const db = await open();
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("sessions", "readwrite");
            tx.objectStore("sessions").put(merged, scope);
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () =>
              reject(tx.error ?? new Error("图片历史保存失败"));
          });
        } finally {
          db.close();
        }
      })
      .then(
        () => { saveErrors.delete(scope); },
        (error: unknown) => {
          saveErrors.set(scope, String(error));
          throw error;
        },
      );
    const pending = writes;
    scopeWrites.set(scope, pending);
    const release = () => {
      if (scopeWrites.get(scope) === pending) scopeWrites.delete(scope);
    };
    void pending.then(release, release);
    return pending;
  }

  async function flushForUpdate(): Promise<void> {
    let pending;
    do {
      pending = writes;
      await pending.catch(() => {});
    } while (pending !== writes);
    const [error] = saveErrors.values();
    if (error) throw new Error(`已发送图片保存失败：${error}`);
  }
  async function read(scope: string): Promise<readonly SavedUser[]> {
    await scopeWrites.get(scope)?.catch(() => {});
    if (!active || deletedScopes.has(scope)) return [];
    const cached = memory.get(scope);
    if (cached && loadedScopes.has(scope)) return cached;
    try {
      const stored = await readStored(scope);
      return cached ? mergeSavedUsers(stored, cached) : stored;
    } catch (error) {
      migrationError = String(error);
      const legacy = await readWebview(scope);
      return cached ? mergeSavedUsers(legacy, cached) : legacy;
    }
  }

  async function readStored(scope: string): Promise<readonly SavedUser[]> {
    if (nativeMessageImages.available()) {
      const value = await nativeMessageImages.read(scope);
      if (value !== null) return parseSavedUsers(value);
      const legacy = await readWebview(scope);
      if (!legacy.length) return [];
      await nativeMessageImages.write(scope, JSON.stringify(legacy), true);
      const persisted = await nativeMessageImages.read(scope);
      if (persisted === null) throw new Error("图片历史迁移后无法读取");
      return parseSavedUsers(persisted);
    }
    return readWebview(scope);
  }

  async function readWebview(scope: string): Promise<readonly SavedUser[]> {
    if (typeof indexedDB === "undefined") return [];
    const db = await open();
    try {
      return await new Promise<readonly SavedUser[]>((resolve, reject) => {
        const request = db
          .transaction("sessions")
          .objectStore("sessions")
          .get(scope);
        request.onsuccess = () =>
          resolve((request.result as readonly SavedUser[] | undefined) ?? []);
        request.onerror = () =>
          reject(request.error ?? new Error("图片历史读取失败"));
      });
    } finally {
      db.close();
    }
  }

  async function legacyStorageEntries() {
    if (typeof indexedDB === "undefined") return [];
    await writes.catch(() => {});
    const db = await open();
    try {
      return await new Promise<{ key: string; revision: string }[]>(
        (resolve, reject) => {
          const entries: { key: string; revision: string }[] = [];
          const request = db
            .transaction("sessions")
            .objectStore("sessions")
            .openCursor();
          request.onerror = () =>
            reject(request.error ?? new Error("图片历史读取失败"));
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return resolve(entries);
            if (typeof cursor.key === "string")
              entries.push({
                key: cursor.key,
                revision: JSON.stringify(cursor.value),
              });
            cursor.continue();
          };
        },
      );
    } finally {
      db.close();
    }
  }

  async function migrateLegacy() {
    if (!nativeMessageImages.available()) return;
    try {
      if (typeof indexedDB === "undefined") return;
      const db = await open();
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const request = db
          .transaction("sessions")
          .objectStore("sessions")
          .getAllKeys();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error("旧消息图片读取失败"));
      }).finally(() => db.close());
      const failures: string[] = [];
      for (const key of keys) {
        if (!active || typeof key !== "string" || deletedScopes.has(key)) continue;
        try {
          const value = JSON.stringify(await readWebview(key));
          const revision = await storageRevision(value);
          const entry = {
            key,
            revision,
            bytes: (key.length + value.length) * 2,
          };
          legacy.set(key, {
            ...entry,
            protected: true,
            protectedReason: "已发送图片尚未完成迁移核验",
          });
          await nativeMessageImages.write(key, value, true);
          legacy.set(key, entry);
        } catch (error) {
          failures.push(String(error));
        }
      }
      migrationError = failures.length ? failures.join("；") : undefined;
    } catch (error) {
      migrationError = String(error);
    }
  }

  async function storageEntries() {
    if (nativeMessageImages.available()) return nativeMessageImages.list();
    return (await legacyStorageEntries()).map((entry) => ({
      ...entry,
      bytes: (entry.key.length + entry.revision.length) * 2,
    }));
  }

  function removeStorageEntry(
    scope: string,
    revision: unknown,
    protectedNow: () => boolean,
    fromWebview = false,
  ) {
    const removal = writes
      .catch(() => {})
      .then(async () => {
        if (!active || protectedNow()) return false;
        if (nativeMessageImages.available() && !fromWebview) {
          const removed = await nativeMessageImages.remove({
            key: scope,
            revision,
            bytes: 0,
          });
          if (removed) {
            memory.delete(scope);
            loadedScopes.delete(scope);
            saveErrors.delete(scope);
          }
          return removed;
        }
        const db = await open();
        try {
          const removed = await new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction("sessions", "readwrite");
            const store = tx.objectStore("sessions");
            const request = store.get(scope);
            let changed = false;
            request.onsuccess = () => {
              if (
                !active ||
                protectedNow() ||
                JSON.stringify(request.result) !== revision
              )
                return;
              store.delete(scope);
              changed = true;
            };
            tx.oncomplete = () => resolve(changed);
            tx.onabort = tx.onerror = () =>
              reject(tx.error ?? new Error("图片历史清理失败"));
          });
          if (removed && fromWebview) legacy.delete(scope);
          if (removed && !fromWebview) {
            memory.delete(scope);
            loadedScopes.delete(scope);
            saveErrors.delete(scope);
          }
          return removed;
        } finally {
          db.close();
        }
      });
    writes = removal.then(() => {});
    return removal;
  }

  return {
    async listScopes(): Promise<readonly string[]> {
      const scopes = new Set(memory.keys());
      if (nativeMessageImages.available())
        for (const entry of await nativeMessageImages.list())
          scopes.add(entry.key);
      if (typeof indexedDB !== "undefined") {
        const db = await open();
        try {
          const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
            const request = db
              .transaction("sessions")
              .objectStore("sessions")
              .getAllKeys();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () =>
              reject(request.error ?? new Error("图片历史索引读取失败"));
          });
          for (const key of keys) if (typeof key === "string") scopes.add(key);
        } finally {
          db.close();
        }
      }
      return [...scopes];
    },
    async removeSession(scope: string, removeNative = true) {
      deletedScopes.add(scope);
      await writes.catch(() => {});
      memory.delete(scope);
      loadedScopes.delete(scope);
      if (removeNative && nativeMessageImages.available())
        await nativeMessageImages.deleteSession(scope);
      if (typeof indexedDB !== "undefined") {
        const db = await open();
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction("sessions", "readwrite");
            tx.objectStore("sessions").delete(scope);
            tx.oncomplete = () => resolve();
            tx.onabort = tx.onerror = () =>
              reject(tx.error ?? new Error("图片历史删除失败"));
          });
        } finally {
          db.close();
        }
      }
      legacy.delete(scope);
      saveErrors.delete(scope);
    },
    storageEntries,
    migrateLegacy,
    legacyEntries: () => [...legacy.values()],
    async removeLegacy(scope: string, revision: unknown) {
      const entry = legacy.get(scope);
      if (!entry || entry.protected || entry.revision !== revision)
        return false;
      const value = JSON.stringify(await readWebview(scope));
      if ((await storageRevision(value)) !== revision) return false;
      return removeStorageEntry(
        scope,
        value,
        () => legacy.get(scope)?.revision !== revision,
        true,
      );
    },
    saveFailure: {
      message: () => saveErrors.values().next().value ?? migrationError,
      async retry() {
        for (const scope of [...saveErrors.keys()]) {
          const users = memory.get(scope);
          if (users && !deletedScopes.has(scope)) await persist(scope, users);
        }
        if (migrationError) await migrateLegacy();
      },
    },
    flushForUpdate,
    removeStorageEntry,
    save,
    read,
    dispose() {
      active = false;
      return writes.catch(() => {}).finally(() => {
        memory.clear();
        loadedScopes.clear();
      });
    },
  };
}

function parseSavedUsers(value: string): readonly SavedUser[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error("图片历史格式无效");
  return parsed as SavedUser[];
}

export async function storageRevision(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function matchesReplayText(
  saved: SavedUser,
  text: string,
  matchesImageReplaySuffix?: (suffix: string) => boolean,
): boolean {
  if (saved.text === text) return true;
  const wire = saved.text || saved.imageFallbackText;
  if (!wire) return false;
  return (
    wire === text ||
    (matchesImageReplaySuffix !== undefined &&
      !!saved.attachments?.length &&
      text.startsWith(wire) &&
      matchesImageReplaySuffix(text.slice(wire.length)))
  );
}

/** 只有能核对到原消息时才恢复原文和图片。 */
export function restoreMessageImages(
  items: readonly SessionItem[],
  source: readonly SavedUser[],
  options?: {
    readonly isFork?: boolean;
    readonly matchesImageReplaySuffix?: (suffix: string) => boolean;
  },
): readonly SessionItem[] {
  if (!source.some((old) => old.attachments?.length)) return items;
  const users = items.filter(
    (item): item is UserMessageItem => item.kind === "user",
  );
  const ordered = source.filter((old) => !old.retained);
  const aligned = options?.isFork ? ordered.slice(0, users.length) : ordered;
  const match = (old: SavedUser, text: string) =>
    matchesReplayText(old, text, options?.matchesImageReplaySuffix);
  const sameSequence =
    users.length === aligned.length &&
    users.every((item, i) => match(aligned[i]!, item.text));
  const retained = source.filter((old) => old.retained);
  const conflictsWith = (original: SavedUser, text: string) =>
    retained.some((old) => match(old, text)) ||
    (original.text !== text &&
      ordered.some(
        (old) =>
          (old.text !== original.text ||
            old.imageFallbackText !== original.imageFallbackText) &&
          match(old, text),
      ));
  // 分支只继承已核对的历史前缀，不能按文本搜索分支点之后的图片。
  if (
    options?.isFork &&
    (!sameSequence ||
      users.some((item, i) => conflictsWith(aligned[i]!, item.text)))
  )
    return items;
  let index = 0;
  return items.map((item) => {
    if (item.kind !== "user") return item;
    const ordinal = index++;
    let original = sameSequence ? aligned[ordinal] : undefined;
    // 对齐失败时，文本与增强后的文本必须在两边都只指向同一条。
    if (original) {
      if (conflictsWith(original, item.text)) return item;
    } else {
      const matches = source.filter((old) => match(old, item.text));
      const candidate = matches.length === 1 ? matches[0] : undefined;
      if (
        !candidate ||
        users.filter((user) => match(candidate, user.text)).length !== 1
      )
        return item;
      original = candidate;
    }
    if (!original?.attachments?.length) return item;
    return {
      ...item,
      text: original.text,
      attachments: item.attachments?.length
        ? item.attachments
        : original.attachments,
      ...(original.imageFallbackText
        ? { imageFallbackText: original.imageFallbackText }
        : {}),
    };
  });
}
