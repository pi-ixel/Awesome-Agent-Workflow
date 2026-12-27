import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { codeOptions } from "../../../shared/codeOptions.ts";
import {
  insidePath,
  isRemoteProjectPath,
  pathKey,
} from "../../../shared/panelPaths.ts";
import type { DocumentsService } from "../service.ts";
import type { Grant } from "../search/textLocation.ts";
import type {
  EditorIntelligence,
  EditorOperation,
  EditorPage,
} from "./intelligence.ts";
import { useIntelligenceControls } from "./workbenchBindings.ts";

type EditorGrant = Grant & {
  editorCall?<T>(this: void, input: Record<string, unknown>): Promise<T>;
  editorGeneration?(this: void): number;
};
type Capabilities = { operations: EditorOperation[]; epoch: number };
const known: EditorOperation[] = [
  "completion",
  "signatureHelp",
  "hover",
  "diagnostics",
  "codeActions",
  "format",
];
const stale = () => new DOMException("工作区或编辑内容已变化", "AbortError");
const validEpoch = (epoch: number) => Number.isSafeInteger(epoch) && epoch >= 0;

function connect(
  documents: DocumentsService,
  path: string,
  grant: EditorGrant,
  authorized: () => boolean,
  ready: (value: EditorIntelligence) => void,
) {
  const { editorCall, editorGeneration } = grant;
  const roots = [grant.root, ...(grant.related ?? [])];
  const includes = (file: string) =>
    roots.some((root) => insidePath(root, file));
  if (
    !editorCall ||
    !editorGeneration ||
    isRemoteProjectPath(path) ||
    !includes(path)
  )
    return;

  let live = true;
  const current = () =>
    live && documents.isActive() && grant.current() && authorized();
  if (!current()) return;
  let drafts = 0;
  const key = pathKey(path);
  const listeners = new Set<() => void>();
  const invalidate = () => {
    if (!current()) return;
    for (const notify of listeners) notify();
  };
  const stopWatching = grant.subscribeEditorInvalidation?.(invalidate);
  const unsubscribe = documents.editor.state.subscribe(
    ({ documents: next }, { documents: previous }) => {
      if (previous === next) return;
      const ids = new Set([...Object.keys(previous), ...Object.keys(next)]);
      let hasExternalChange = false;
      for (const id of ids) {
        const a = previous[id];
        const b = next[id];
        // 仅保存进度、错误提示等状态变化不会改变语言服务的输入。
        if (
          a === b ||
          (a &&
            b &&
            a.docId === b.docId &&
            a.bufferVersion === b.bufferVersion &&
            a.base === b.base &&
            a.text === b.text &&
            a.conflict === b.conflict &&
            a.path === b.path)
        )
          continue;
        if (!includes(b?.path ?? a!.path)) continue;
        drafts++;
        // CM6 已取消当前文档的旧请求并排入本次输入触发的新补全。
        if (id !== key) hasExternalChange = true;
      }
      if (hasExternalChange) invalidate();
    },
  );
  const pending = new Set<() => void>();
  const tickets = new WeakMap<
    AbortSignal,
    {
      epoch: number;
      current: () => boolean;
      id: string;
      cursor: string;
      release: () => void;
    }
  >();
  const provider = (operations: EditorOperation[]): EditorIntelligence => {
    return {
      operations,
      current,
      subscribeInvalidation(listener) {
        if (live) listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async query(request, signal) {
        const ticket = tickets.get(signal);
        const generation = editorGeneration();
        const revision = drafts;
        const doc = documents.editor.snapshot(path);
        const valid = () => {
          if (
            !current() ||
            signal.aborted ||
            revision !== drafts ||
            generation !== editorGeneration()
          )
            return false;
          const now = documents.editor.snapshot(path);
          return (
            !!now &&
            !now.conflict &&
            now.docId === request.docId &&
            now.bufferVersion === request.bufferVersion &&
            now.text === request.text &&
            now.base === doc?.base
          );
        };
        if (
          (request.cursor !== undefined &&
            (!ticket?.current() ||
              ticket.id !== request.requestId ||
              request.cursor !== ticket.cursor)) ||
          path !== request.path ||
          !operations.includes(request.action.op) ||
          !valid()
        )
          throw stale();
        ticket?.release();
        let cancelled = false;
        let abort!: () => void;
        const cancellation = new Promise<never>((_, reject) => {
          abort = () => {
            if (cancelled) return;
            cancelled = true;
            reject(stale());
            void editorCall({
              op: "editorCancel",
              id: request.requestId,
            }).catch(() => {});
          };
        });
        pending.add(abort);
        signal.addEventListener("abort", abort, { once: true });
        try {
          const page = await Promise.race([
            editorCall<EditorPage & { epoch: number }>({
              op: "editor",
              path,
              request,
            }),
            cancellation,
          ]);
          if (
            !valid() ||
            !validEpoch(page.epoch) ||
            page.requestId !== request.requestId ||
            page.docId !== request.docId ||
            page.bufferVersion !== request.bufferVersion ||
            (request.cursor !== undefined && ticket?.epoch !== page.epoch) ||
            !(await Promise.race([
              editorCall<boolean>({
                op: "editorConfirm",
                path,
                epoch: page.epoch,
                id: request.requestId,
              }),
              cancellation,
            ])) ||
            !valid()
          )
            throw stale();
          const check =
            request.cursor !== undefined && ticket ? ticket.current : valid;
          if (!check()) throw stale();
          // 用户停留在首屏时也持有续页票据。关闭补全框要释放原生请求。
          if (page.nextCursor) {
            const id = request.requestId;
            const release = () => {
              signal.removeEventListener("abort", cancelCursor);
              pending.delete(cancelCursor);
              tickets.delete(signal);
            };
            const cancelCursor = () => {
              release();
              void editorCall({ op: "editorCancel", id }).catch(() => {});
            };
            tickets.set(signal, {
              epoch: page.epoch,
              current: check,
              id,
              cursor: page.nextCursor,
              release,
            });
            signal.addEventListener("abort", cancelCursor, { once: true });
            pending.add(cancelCursor);
          }
          return {
            ...page,
            current: check,
            async confirmTarget(target: string) {
              if (
                !check() ||
                !insidePath(grant.root, target) ||
                !codeOptions.allows(target)
              )
                return false;
              try {
                const ok = await editorCall<boolean>({
                  op: "editorConfirm",
                  path: target,
                  id: crypto.randomUUID(),
                  epoch: page.epoch,
                });
                return ok === true && check();
              } catch {
                return false;
              }
            },
          };
        } finally {
          signal.removeEventListener("abort", abort);
          pending.delete(abort);
        }
      },
    };
  };
  let probing = false;
  let answered = false;
  let confirmed = -1;
  const probe = async () => {
    if (probing || answered) return;
    probing = true;
    try {
      while (current()) {
        const revision = drafts;
        const at = confirmed;
        const generation = editorGeneration();
        try {
          const info = await editorCall<Capabilities>({
            op: "editorCapabilities",
            path,
          });
          if (!current()) return;
          if (drafts !== revision || generation !== editorGeneration())
            continue;
          if (!validEpoch(info.epoch) || !Array.isArray(info.operations))
            return;
          if (info.epoch < confirmed) {
            if (at !== confirmed) continue;
            return;
          }
          answered = true;
          const operations = known.filter((op) => info.operations.includes(op));
          if (operations.length) ready(provider(operations));
          return;
        } catch {
          if (drafts === revision && at === confirmed) return;
        }
      }
    } finally {
      probing = false;
    }
  };
  void probe();
  return {
    // 监听器可能在首探时推进原生代次，草稿本身没有变化。仅在同一文档
    // 已确认新大纲后重新请求能力，不能从大纲推断支持的操作或绕过授权。
    confirm(epoch: number) {
      if (!current() || !validEpoch(epoch) || epoch <= confirmed) return;
      confirmed = epoch;
      void probe();
    },
    dispose() {
      live = false;
      unsubscribe();
      stopWatching?.();
      listeners.clear();
      for (const abort of pending) abort();
    },
  };
}

export function useEditorIntelligence(
  documents: DocumentsService,
  path: string,
  grant?: EditorGrant,
  confirmedEpoch?: number,
) {
  const { revision, binding } = useSyncExternalStore(
    codeOptions.subscribe,
    codeOptions.read,
  );
  const enabled = codeOptions.allows(path);
  const scope = useMemo(
    () => ({ documents, path, grant, revision, binding, enabled }),
    [documents, path, grant, revision, binding, enabled],
  );
  const [ready, setReady] = useState<{
    scope: typeof scope;
    provider: EditorIntelligence;
  }>();
  const connection = useRef<ReturnType<typeof connect>>(undefined);
  useLayoutEffect(() => {
    if (!scope.enabled || !scope.grant) return;
    const authorized = () =>
      codeOptions.read().binding === scope.binding &&
      codeOptions.read().revision === scope.revision &&
      codeOptions.allows(scope.path);
    const active = connect(
      scope.documents,
      scope.path,
      scope.grant,
      authorized,
      (provider) => setReady({ scope, provider }),
    );
    connection.current = active;
    return () => {
      connection.current = undefined;
      active?.dispose();
    };
  }, [scope]);
  useLayoutEffect(() => {
    if (confirmedEpoch !== undefined)
      connection.current?.confirm(confirmedEpoch);
  }, [scope, confirmedEpoch]);
  const provider =
    ready?.scope === scope && ready.provider.current()
      ? ready.provider
      : undefined;
  useIntelligenceControls(provider?.operations);
  return provider;
}
