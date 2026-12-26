import type { IndexStatus } from "../../../shared/codeOptions.ts";
import { navigationDigest } from "../../../shared/navigationDigest.ts";
import { invoke, type NativeInvoke } from "../adapters/invoke.ts";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
export type SymbolWindow = {
  offset?: number;
  total?: number;
  ticket?: number;
  epoch?: number;
};
export type CandidatePage = SymbolWindow & {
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
    origin?: Destination["range"];
    down?: boolean;
    exact?: boolean;
    route?: { direction: "definition" | "call"; uncertain: boolean };
    range?: Destination["range"];
    line: number;
    dirty?: boolean;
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
      void call("code_navigation", {
        input: { op: "invalidate", root, session },
      }).catch(() => {});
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
        },
      });
      if (
        !current() ||
        generation !== version ||
        page.view !== view ||
        page.epoch === undefined
      )
        throw Error("视图失效");
      return page;
    },
    cancelView: (view: string) =>
      void call("code_navigation", {
        input: { op: "cancelView", view, root, session },
      }).catch(() => {}),
    candidates: (
      op: "implementation" | "references" | "routes" | "documentSymbol",
      path: string,
      source: string,
      position: Point,
    ) =>
      call<CandidatePage>("code_navigation", {
        input: { op, root, session, path, source, position },
      }),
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
  };
}
export type NavigationGrant = ReturnType<typeof navigationForGrant>;

export type Binding = {
  related?: readonly string[];
  project: string;
  root: string;
  agent: string;
  id: string;
};
export function navigationScope(call: NativeInvoke) {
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
  function select(binding?: Binding, retry = false) {
    const key = binding ? JSON.stringify(binding) : "";
    if (selected === key && (!retry || value)) return;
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
        // Native verifies both identities and revokes the previous ticket atomically.
        // A failed bind must not leave the former grant active.
        const pair = await call<{
          root: string;
          session: string;
          related?: string[];
        }>("code_navigation", { input: { op: "bind", ...binding, previous: old?.session } })
          .catch(async (error) => {
            if (old) await release(old);
            throw error;
          });
        const historyKey =
          binding.agent && binding.project && binding.id && binding.root
            ? await navigationDigest(
                JSON.stringify([
                  binding.agent,
                  binding.project,
                  binding.id,
                  binding.root,
                  pair.root,
                ]),
              )
            : undefined;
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
            call,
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
