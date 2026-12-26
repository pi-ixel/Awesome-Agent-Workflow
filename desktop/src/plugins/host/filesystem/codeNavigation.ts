import type { IndexStatus } from "../../../shared/codeOptions.ts";
import { navigationDigest } from "../../../shared/navigationDigest.ts";
import { invoke, type NativeInvoke } from "../adapters/invoke.ts";
import { withDrafts, type DraftSource } from "./navigationDrafts.ts";
import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
export type SymbolWindow = {
  offset?: number;
  total?: number;
  ticket?: number;
  epoch?: number;
};
export type CandidatePage = SymbolWindow & {
  status?: "ok" | "partial";
  nextOffset?: number;
  previousOffset?: number;
  routeReason?: string | null;
  view?: string;
  generation?: number;
  unsupported?: boolean;
  reason?: string | null;
  complete: boolean;
  items: {
    path: string;
    name: string;
    kind: string;
    owner?: string | null;
    symbolId?: string;
    parentId?: string | null;
    body?: Destination["range"];
    signature?: string | null;
    parameters?: (string | null)[] | null;
    returns?: string | null;
    targetId?: string;
    targetCount?: number;
    origin?: Destination["range"];
    down?: boolean;
    exact?: boolean;
    route?: { direction: "definition" | "call"; uncertain: boolean };
    range?: Destination["range"];
    line: number;
    dirty?: boolean;
    draft?: boolean;
    epoch?: number;
  }[];
};
type TextHit = {
  path: string;
  line: number;
  column: number;
  snippet: string;
  endColumn?: number;
  matched?: string;
  snippetOffset?: number;
  dirty: boolean;
};
type Point = { line: number; character: number };
export type Destination = {
  path: string;
  text: string;
  range: { start: Point; end: Point };
};
export function navigationForGrant(
  root: string,
  session: string,
  current: () => boolean,
  call: NativeInvoke = invoke,
  related: readonly string[] = [],
  historyKey?: string,
) {
  if (!root || !session || isRemoteProjectPath(root))
    throw Error("需要已授权的本地工作区");
  let generation = 0;
  // FilePreview rebinds navigation listeners on each document change. Their
  // cleanup cancels jumps, but cannot invalidate a newer editor request.
  let workspaceGeneration = 0;
  const editorListeners = new Set<() => void>();
  // Automatic gutter discovery uses the same native request slot as jumps.
  // Never let it supersede a pending user action or an outline inspection.
  let pending = 0;
  const invokeHost = call;
  call = async (...args) => {
    pending++;
    try {
      return await invokeHost(...args);
    } finally {
      pending--;
    }
  };
  const cancel = () => {
    generation++;
    void call("code_navigation", {
      input: { op: "cancel", root, session },
    }).catch(() => {});
  };
  const turnPage =
    (op: "symbolsPage" | "routePage") =>
    async (query: string, page: SymbolWindow, offset: number) => {
      const version = generation;
      const { epoch, ticket } = page;
      if (!current() || epoch === undefined || ticket === undefined)
        throw Error("搜索已失效");
      const next = await call<CandidatePage>("code_navigation", {
        input: {
          op,
          root,
          session,
          query,
          epoch,
          ticket,
          offset,
        },
      });
      if (
        !current() ||
        generation !== version ||
        next.epoch !== epoch ||
        next.ticket !== ticket ||
        next.offset !== offset
      )
        throw Error("搜索已失效");
      return next;
    };
  return {
    editorCall: <T>(input: Record<string, unknown>) => {
      if (!current()) return Promise.reject<T>(Error("项目授权已变化"));
      if (!["editor", "editorCapabilities", "editorCancel", "editorConfirm"].includes(String(input.op)))
        return Promise.reject<T>(Error("不支持的编辑请求"));
      return call<T>("code_navigation", { input: { ...input, root, session } });
    },
    editorGeneration: () => workspaceGeneration,
    subscribeEditorInvalidation: (notify: () => void) => {
      editorListeners.add(notify);
      return () => {
        editorListeners.delete(notify);
      };
    },
    canDiscoverRoutes: () => pending === 0,
    id: session,
    rebuild:()=>call<{complete:boolean;indexed:number;limited?:boolean;analyzed?:number;planned?:number;persistent?:boolean}>("code_navigation",{input:{op:"rebuild",root,session}}),
    historyKey,
    related,
    root,
    current,
    cancel,
    invalidate: () => {
      generation++;
      workspaceGeneration++;
      void call("code_navigation", {
        input: { op: "invalidate", root, session },
      }).catch(() => {});
      for (const notify of editorListeners) notify();
    },
    textPage: (
      id: string,
      filters?: {
        query: string;
        folder: string;
        extensions: string;
        caseSensitive?: boolean;
        wholeWord?: boolean;
        regex?: boolean;
        includeMask?: string;
        excludeMask?: string;
        exclude: string;
      },
    ) =>
      call<{
        items: TextHit[];
        done: boolean;
        partial: boolean;
        emptySkipped?: boolean;
      }>("code_navigation", {
        input: {
          op: filters ? "text" : "textPage",
          root,
          session,
          id,
          ...filters,
        },
      }),
    textConfirm: (id: string, row: TextHit) =>
      call<boolean>("code_navigation", {
        input: { op: "textConfirm", root, session, id, row },
      }).catch(() => false),
    textClose: (id: string) =>
      void call("code_navigation", {
        input: { op: "textClose", root, session, id },
      }).catch(() => {}),
    location: (path: string) =>
      call<string>("code_navigation", {
        input: { op: "location", root, session, path },
      }).catch(() => undefined),
    confirm: (path: string, epoch?: number) =>
      call<boolean>("code_navigation", {
        input: { op: "confirm", root, session, path, epoch },
      }).catch(() => false),
    inspectCode: async (
      view: string,
      path: string,
      source: string,
      visible?: Destination["range"],
      window?: { epoch: number; offset: number; down?: boolean },
    ) => {
      const version = generation;
      if (!current()) throw Error("视图失效");
      const page = await call<CandidatePage>("code_navigation", {
        input: {
          op: visible ? "relations" : "outline",
          view,
          root,
          session,
          path,
          source,
          visible,
          ...(window && {epoch: window.epoch, offset: window.offset, down: window.down}),
        },
      });
      if (
        !current() ||
        generation !== version ||
        page.view !== view ||
        (window && (page.epoch !== window.epoch || page.offset !== window.offset)) ||
        page.epoch === undefined
      )
        throw Error("视图失效");
      return page;
    },
    cancelView: (view: string) =>
      void call("code_navigation", {
        input: { op: "cancelView", view, root, session },
      }).catch(() => {}),
    candidates: async (
      op: "definition" | "implementation" | "typeDefinition" | "references" | "routes" | "documentSymbol",
      path: string,
      source: string,
      position: Point,
      window?: { epoch: number; ticket: number; offset: number },
    ) => {
      const version = generation;
      if (!current()) throw Error("视图失效");
      if (op === "definition" && !window) throw Error("定义查询缺少翻页凭据");
      const page = await call<CandidatePage>("code_navigation", {
        input: { op, root, session, path, source, position,
          ...(op === "definition" && { includeCandidates: true }),
          ...(window && {epoch: window.epoch, ticket: window.ticket, offset: window.offset}) },
      });
      if (!current() || generation !== version || (window &&
          (page.ticket !== window.ticket || page.epoch !== window.epoch ||
           page.offset !== window.offset))) throw Error("候选已失效");
      return page;
    },
    symbolsPage: turnPage("symbolsPage"),
    routePage: turnPage("routePage"),
    routeSearch: async (query: string, markerPath?: string) => {
      const version = generation;
      if (!current()) throw Error("搜索已失效");
      const page = await call<CandidatePage>("code_navigation", {
        input: { op: "routeSearch", root, session, query, markerPath },
      });
      if (!current() || version !== generation) throw Error("搜索已失效");
      return page;
    },
    symbols: async (
      query: string,
      progress?: (p: CandidatePage) => boolean,
    ) => {
      if (!progress)
        return call<CandidatePage>("code_navigation", {
          input: { op: "symbols", root, session, query },
        });
      const first = await call<
        CandidatePage & { continuation?: number; epoch: number }
      >("code_navigation", {
        input: { op: "symbolsFirst", root, session, query },
      });
      if (first.continuation === undefined || !current() || !progress(first))
        return first;
      return call<CandidatePage>("code_navigation", {
        input: {
          op: "symbolsRest",
          root,
          session,
          query,
          epoch: first.epoch,
          continuation: first.continuation,
        },
      });
    },
    resolve: (path: string, source: string, position: Point) =>
      call<Destination | null>("code_navigation", {
        input: { op: "definition", root, session, path, source, position },
      }),
    resolveOrList: async (path: string, source: string, position: Point) => {
      const version = generation;
      if (!current()) throw Error("视图失效");
      const result = await call<Destination | CandidatePage | null>("code_navigation", {
        input: { op: "definition", root, session, path, source, position, includeCandidates: true },
      });
      if (!current() || generation !== version) throw Error("候选已失效");
      return result;
    },
  };
}
type NativeGrant = ReturnType<typeof navigationForGrant>;
type OptionalGrantFeatures = "resolveOrList" | "subscribeEditorInvalidation";
export type NavigationGrant = Omit<NativeGrant, OptionalGrantFeatures> &
  Partial<Pick<NativeGrant, OptionalGrantFeatures>>;

export type Binding = {
  related?: readonly string[];
  project: string;
  root: string;
};
export function navigationScope(call: NativeInvoke) {
  let draftSource: DraftSource | undefined;
  const listeners = new Set<() => void>();
  let selected = "",
    version = 0,
    value: NavigationGrant | undefined;
  let queue = Promise.resolve();
  const publish = (next?: NavigationGrant) => {
    value = next;
    for (const notify of listeners) notify();
  };
  const release = (pair: { root: string; session: string }) =>
    call<void>("code_navigation", { input: { op: "release", ...pair } }).catch(
      () => {},
    );
  let bound: { root: string; session: string } | undefined;
  function select(binding?: Binding) {
    const key = binding ? JSON.stringify(binding) : "";
    if (selected === key) return;
    selected = key;
    const ticket = ++version;
    publish();
    queue = queue
      .then(async () => {
        const old = bound;
        bound = undefined;
        if (!binding || version !== ticket || isRemoteProjectPath(binding.root)) {
          if (old) await release(old);
          return;
        }
        // 原生端校验登记项目和真实目录并原子切换授权，绑定失败时也要释放旧授权。
        const bind = (related = binding.related) => call<{
          root: string;
          session: string;
          related?: string[];
        }>("code_navigation", { input: { op: "bind", ...binding, related } });
        // 关联目录不可用时仍允许单独绑定主项目。
        const pair = await bind()
          .catch((error: unknown) => {
            if (binding.related?.length && version === ticket) return bind([]);
            throw error;
          })
          .catch(async (error) => {
            if (old) await release(old);
            throw error;
          });
        const historyKey = await navigationDigest(
          JSON.stringify(["project-v1", pathKey(binding.project), pathKey(pair.root)]),
        );
        if (version !== ticket) {
          await release(pair);
          return;
        }
        bound = pair;
        publish(
          navigationForGrant(
            pair.root,
            pair.session,
            () => version === ticket,
            withDrafts(call, binding.project, pair, () => draftSource, () => version === ticket),
            pair.related,
            historyKey,
          ),
        );
      })
      .catch(() => {
        if (version === ticket) publish();
      });
  }
  return {
    provideDrafts(reader: DraftSource) {
      draftSource = reader;
      return () => {
        if (draftSource === reader) draftSource = undefined;
      };
    },
    settings: (action:string,mask?:number) => call<IndexStatus>("code_navigation",{input:{op:"settings",action,mask,session:value?.id}}),
    available: () =>
      call<boolean>("code_navigation", { input: { op: "available" } }).catch(
        () => false,
      ),
    select,
    getSnapshot: () => value,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}
