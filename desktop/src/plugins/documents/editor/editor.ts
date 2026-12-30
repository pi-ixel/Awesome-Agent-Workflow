import { createStore } from "zustand";
import type {
  DocumentEditor,
  DocumentSnapshot,
  MarkdownDocument,
  MarkdownSnapshot,
} from "../types.ts";
import type { DocumentFileHost } from "../../host/types.ts";
import { insidePath, isRemoteProjectPath, pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";

import { editorOptions } from "./indentation.ts";
import { createRecovery, type RecoveryPort } from "./recovery.ts";
import { carryHistory, forgetHistory, holdHistory } from "./history.ts";
import { normalizedText, restoreLineBreaks, mergeText } from "./textChanges.ts";
export const markdownText = normalizedText;
export const markdownDirty = (doc: MarkdownDocument) =>
  doc.conflict || doc.text !== markdownText(doc.base);
export function markdownBytes(doc: MarkdownDocument, text = doc.text): string {
  return restoreLineBreaks(doc.base, text);
}

function loaded(
  path: string,
  base: string,
  previous?: DocumentSnapshot,
): DocumentSnapshot {
  const disk = markdownText(base);
  const version = previous
    ? previous.bufferVersion + Number(previous.base !== base)
    : 1;
  if (previous && markdownDirty(previous)) {
    if (previous.base === base)
      return {
        ...previous,
        conflict: false,
        externalBase: undefined,
        error: null,
      };
    const merged = previous.recovered
      ? undefined
      : mergeText(markdownText(previous.base), previous.text, disk);
    if (merged === undefined)
      return { ...previous, conflict: true, externalBase: base, error: null };
    return {
      ...previous,
      base,
      text: merged,
      conflict: false,
      externalBase: undefined,
      error: null,
      bufferVersion: version,
      savedVersion: merged === disk ? version : previous.savedVersion,
    };
  }
  return {
    path,
    base,
    docId: previous?.docId ?? crypto.randomUUID(),
    text: disk,
    bufferVersion: version,
    savedVersion: version,
    saving: false,
    conflict: false,
    error: null,
    recoveryError: previous?.recoveryError,
    receipt: previous?.receipt,
  };
}

export const markdownUnsaved = (doc: MarkdownDocument) =>
  markdownDirty(doc) || doc.saving;

export function createMarkdownEditor(
  files: Pick<DocumentFileHost, "saveMarkdown" | "saveText" | "editorConfig"> & {
    recovery?: RecoveryPort;
  },
): DocumentEditor & {
  releaseProject(this: void, project: string): void;
  dispose(this: void): void;
} {
  let disposed = false;
  const roots = new Map<string, string>();
  const bindings = new Map<
    string,
    Parameters<DocumentEditor["bindTransactions"]>[1]
  >();
  const projects = new Map<string, Set<string>>();
  const store = createStore<MarkdownSnapshot>(() => ({
    documents: {},
    confirmation: false,
    promptError: null,
  }));
  const view = createSnapshotView(store, (snapshot) => snapshot);
  const set = (
    update: (state: MarkdownSnapshot) => Partial<MarkdownSnapshot>,
  ) => {
    if (!disposed) store.setState(update);
  };
  function snapshot(path: string) {
    return disposed ? undefined : store.getState().documents[pathKey(path)];
  }
  const recovery = createRecovery(
    files.recovery,
    ({ path, docId }, message) => {
      set((state) => {
        const key = pathKey(path),
          doc = state.documents[key];
        if (!doc || doc.docId !== docId) return {};
        return {
          documents: {
            ...state.documents,
            [key]: { ...doc, recoveryError: message },
          },
        };
      });
    },
  );
  const stopRecovery = store.subscribe((state, previous) => {
    if (state.documents === previous.documents) return;
    for (const [key, prior] of Object.entries(previous.documents)) {
      const doc = state.documents[key];
      if (doc !== prior) {
        carryHistory(prior, doc);
        recovery.observe(doc, prior);
      }
    }
  });
  async function openFile(
    path: string,
    raw: string,
    workspace: string,
    current: () => boolean,
  ) {
    if (disposed || !current()) return;
    if (!files.recovery || snapshot(path)) {
      edits.receive(path, raw);
      return;
    }
    const key = pathKey(path);
    const valid = () =>
      !disposed && current() && !snapshot(path) && roots.get(key) === workspace;
    const doc = await recovery.open(workspace, loaded(path, raw), valid);
    if (doc && valid())
      set((state) => ({ documents: { ...state.documents, [key]: doc } }));
  }
  const applyEdits: DocumentEditor["applyEdits"] = (
    expected,
    changes,
    origin,
  ) => {
    const doc = snapshot(expected.path);
    if (
      !doc ||
      doc.docId !== expected.docId ||
      doc.bufferVersion !== expected.bufferVersion ||
      doc.base !== expected.base ||
      doc.conflict ||
      !changes.length
    )
      return false;
    const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
    let end = 0;
    let previous = -1;
    const valid = (n: number) =>
      Number.isInteger(n) &&
      n >= 0 &&
      n <= doc.text.length &&
      !(
        n > 0 &&
        /[\uD800-\uDBFF]/.test(doc.text[n - 1]!) &&
        /[\uDC00-\uDFFF]/.test(doc.text[n] ?? "")
      );
    for (const { from, to, insert } of sorted) {
      if (
        !valid(from) ||
        !valid(to) ||
        from < end ||
        from === previous ||
        to < from ||
        typeof insert !== "string" ||
        /[\r\0]/.test(insert)
      )
        return false;
      previous = from;
      end = to;
    }
    const apply = bindings.get(pathKey(doc.path));
    if (apply) return apply(sorted, origin);
    const parts: string[] = [];
    end = 0;
    for (const { from, to, insert } of sorted) {
      parts.push(doc.text.slice(end, from), insert);
      end = to;
    }
    edits.edit(doc.path, parts.join("") + doc.text.slice(end));
    return true;
  };
  const edits: Pick<DocumentEditor, "receive" | "edit" | "discard" | "fail"> = {
    receive: (path, base) =>
      set((state) => {
        const key = pathKey(path),
          previous = state.documents[key];
        if (previous?.saving) {
          if (base === previous.base || base === previous.pendingSave?.contents)
            return {};
          return {
            documents: {
              ...state.documents,
              [key]: { ...previous, conflict: true, externalBase: base },
            },
          };
        }
        if (
          previous &&
          previous.base === base &&
          !previous.conflict &&
          !previous.error
        )
          return {};
        const next = loaded(path, base, previous);
        return { documents: { ...state.documents, [key]: next } };
      }),
    edit: (path, text) =>
      set((state) => {
        const key = pathKey(path),
          doc = state.documents[key];
        return doc && text !== doc.text
          ? {
              documents: {
                ...state.documents,
                [key]: { ...doc, text, bufferVersion: doc.bufferVersion + 1 },
              },
            }
          : {};
      }),
    discard: (path) =>
      set((state) => {
        const key = pathKey(path),
          doc = state.documents[key];
        return doc
          ? {
              documents: {
                ...state.documents,
                [key]: {
                  ...doc,
                  text: markdownText(doc.base),
                  recovered: false,
                  externalBase: undefined,
                  bufferVersion: doc.bufferVersion + 1,
                  error: null,
                  conflict: false,
                },
              },
            }
          : {};
      }),
    fail: (path, error) =>
      set((state) => {
        const key = pathKey(path),
          doc = state.documents[key];
        return doc
          ? { documents: { ...state.documents, [key]: { ...doc, error } } }
          : {};
      }),
  };
  const saves = new Map<string, Promise<boolean>>();
  const owners = new Map<string, number>();
  function releaseCleanDocument(key: string) {
    const doc = store.getState().documents[key];
    if (owners.get(key) !== 0 || (doc && (markdownDirty(doc) || doc.saving)))
      return;
    owners.delete(key);
    roots.delete(key);
    bindings.delete(key);
    projects.delete(key);
    store.setState((state) => {
      const documents = { ...state.documents };
      delete documents[key];
      return { documents };
    });
  }
  function retain(path: string, project?: string): () => void {
    const key = pathKey(path);
    if (disposed) return () => {};
    if (project) roots.set(key, project);
    owners.set(key, (owners.get(key) ?? 0) + 1);
    const releaseHistory = project ? holdHistory(view.snapshot, path, project) : undefined;
    if (project) {
      const scopes = projects.get(key) ?? new Set<string>();
      scopes.add(pathKey(project));
      projects.set(key, scopes);
    }
    let released = false;
    return () => {
      if (released || disposed) return;
      released = true;
      releaseHistory?.();
      owners.set(key, Math.max(0, (owners.get(key) ?? 1) - 1));
      releaseCleanDocument(key);
    };
  }

  function save(path: string, force = false): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    const key = pathKey(path),
      current = store.getState().documents[key];
    const pending = saves.get(key);
    if (pending) return pending.then((ok) => ok && save(path));
    if (
      current?.saving ||
      (current?.receipt?.status === "unknown" && current.error)
    )
      return Promise.resolve(false);
    if (current?.conflict && !force) return Promise.resolve(false);
    if (!current || (!markdownDirty(current) && !force))
      return Promise.resolve(true);
    const contents = markdownBytes(current);
    const operationId = crypto.randomUUID();
    const identity = {
      docId: current.docId,
      bufferVersion: current.bufferVersion,
      operationId,
    };
    store.setState((state) => ({
      documents: {
        ...state.documents,
        [key]: {
          ...current,
          saving: true,
          error: null,
          pendingSave: {
            operationId,
            contents,
            bufferVersion: current.bufferVersion,
          },
        },
      },
    }));
    const root = roots.get(key);
    async function write() {
      // “覆盖”只允许替换用户刚确认的磁盘内容，不跳过宿主的最后一次内容比较。
      const expected = force ? current!.externalBase : current!.base;
      if (expected === undefined)
        throw new Error("文件已变化，请先重新核对磁盘内容");
      if (files.saveText && !isRemoteProjectPath(path)) {
        if (!root) throw new Error("文件不在授权项目内");
        return files.saveText(root, path, expected, contents);
      }
      if (!/\.(md|markdown)$/i.test(path))
        throw new Error("当前宿主未授权普通文件保存，草稿已保留");
      return files.saveMarkdown(path, expected, contents, false);
    }
    const task = write()
      .then(async () => {
        const latest = snapshot(path);
        if (
          !latest ||
          latest.docId !== identity.docId ||
          latest.pendingSave?.operationId !== operationId
        )
          return false;
        const conflict =
          latest.externalBase !== current.externalBase &&
          latest.externalBase !== undefined &&
          latest.externalBase !== contents;
        store.setState((state) => ({
          documents: {
            ...state.documents,
            [key]: {
              ...latest,
              base: contents,
              savedVersion: current.bufferVersion,
              saving: false,
              pendingSave: undefined,
              receipt: { ...identity, status: "saved" },
              recovered: false,
              externalBase: conflict ? latest.externalBase : undefined,
              conflict,
              error: null,
            },
          },
        }));
        await recovery.flush(path);
        return !conflict;
      })
      .catch((error: unknown) => {
        const latest = snapshot(path);
        if (
          !latest ||
          latest.docId !== identity.docId ||
          latest.pendingSave?.operationId !== operationId
        )
          return false;
        const message = error instanceof Error ? error.message : String(error);
        const conflict = latest.conflict || message.includes("文件已变化");
        const status = conflict
          ? "conflict"
          : /断开|断线|回执|超时|未知/.test(message)
            ? "unknown"
            : "failed";
        store.setState((state) => ({
          documents: {
            ...state.documents,
            [key]: {
              ...latest,
              saving: false,
              conflict,
              pendingSave: undefined,
              receipt: { ...identity, status },
              error: message,
            },
          },
        }));
        return false;
      })
      .finally(() => {
        saves.delete(key);
        if (!disposed) releaseCleanDocument(key);
      });
    saves.set(key, task);
    return task;
  }

  function unsaved(project?: string): MarkdownDocument[] {
    return Object.values(store.getState().documents).filter(
      (doc) =>
        markdownUnsaved(doc) &&
        (project === undefined ||
          projects.get(pathKey(doc.path))?.has(pathKey(project)) ||
          insidePath(project, doc.path)),
    );
  }

  function affected(project?: string, paths?: readonly string[]) {
    const dirty = unsaved(project);
    if (!paths) return dirty;
    const keys = new Set(paths.map((path) => pathKey(path)));
    return dirty.filter((doc) => keys.has(pathKey(doc.path)));
  }

  let decision:
    { project?: string; paths?: readonly string[]; resolve(allowed: boolean): void } | undefined;
  function confirm(project?: string, paths?: readonly string[]): Promise<boolean> {
    if (disposed) return Promise.resolve(false);
    if (!affected(project, paths).length) return Promise.resolve(true);
    if (decision) return Promise.resolve(false);
    return new Promise((resolve) => {
      decision = { project, paths, resolve };
      store.setState({
        confirmation: true,
        confirmationProject: project,
        confirmationPaths: paths,
        promptError: null,
      });
    });
  }

  async function settle(choice: "save" | "discard" | "cancel"): Promise<void> {
    const pending = decision;
    if (!pending) return;
    if (choice !== "cancel") {
      for (const doc of affected(pending.project, pending.paths)) {
        const key = pathKey(doc.path);
        const inFlight = saves.get(key);
        if (inFlight) await inFlight;
        if (decision !== pending) return;
        if (choice === "discard") {
          edits.discard(doc.path);
          await recovery.flush(doc.path);
          releaseCleanDocument(key);
        } else if (!(await save(doc.path))) {
          if (decision === pending)
            store.setState({
              promptError: "保存失败，请取消返回文件处理错误或外部修改冲突。",
            });
          return;
        }
      }
      if (decision !== pending) return;
      if (choice === "save" && affected(pending.project, pending.paths).length) return;
    }
    decision = undefined;
    store.setState({
      confirmation: false,
      confirmationProject: undefined,
      confirmationPaths: undefined,
      promptError: null,
    });
    pending.resolve(choice !== "cancel");
  }

  function guard(action: () => void, project?: string, paths?: readonly string[]): boolean {
    if (disposed) return false;
    if (!affected(project, paths).length) return true;
    if (!decision)
      void confirm(project, paths).then((allowed) => {
        if (allowed && !disposed) action();
      });
    return false;
  }

  return {
    state: view.snapshot,
    ...edits,
    async indentOptions(path) {
      const root = roots.get(pathKey(path));
      if (!root || !files.editorConfig || isRemoteProjectPath(root) || !insidePath(root, path)) return {};
      const configs = await files.editorConfig(root, path);
      if (disposed || roots.get(pathKey(path)) !== root) return {};
      return editorOptions(path.slice(projectFolderPath(root).length).replaceAll("\\", "/").replace(/^\/+/, ""), configs);
    },
    openFile,
    flushRecovery: recovery.flush,
    snapshot,
    subscribeDraft(listener) {
      return view.snapshot.subscribe(({ documents }, previous) => {
        if (documents === previous.documents) return;
        const keys = new Set([
          ...Object.keys(documents),
          ...Object.keys(previous.documents),
        ]);
        for (const key of keys) {
          const doc = documents[key],
            old = previous.documents[key];
          if (doc !== old) listener(doc?.path ?? old!.path, doc);
        }
      });
    },
    applyEdits,
    bindTransactions(path, apply) {
      const key = pathKey(path);
      bindings.set(key, apply);
      return () => {
        if (bindings.get(key) === apply) bindings.delete(key);
      };
    },
    retain,
    save,
    unsaved,
    confirm,
    settle,
    guard,
    releaseProject(project) {
      const scope = pathKey(project);
      for (const [key, scopes] of projects) {
        const document = store.getState().documents[key];
        if (scopes.has(scope)) forgetHistory(view.snapshot, key, project);
        if (scopes.has(scope) && (!document || !markdownUnsaved(document))) {
          scopes.delete(scope);
          releaseCleanDocument(key);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopRecovery();
      view.dispose();
      decision?.resolve(false);
      decision = undefined;
      owners.clear();
      roots.clear();
      bindings.clear();
      saves.clear();
      projects.clear();
      store.setState({
        documents: {},
        confirmation: false,
        confirmationProject: undefined,
        promptError: null,
      });
    },
  };
}
