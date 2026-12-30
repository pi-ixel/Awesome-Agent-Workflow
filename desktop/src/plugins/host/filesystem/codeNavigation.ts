import { listen } from "@tauri-apps/api/event";
import type { IndexCommand, IndexProgress } from "../../../shared/indexProgress.ts";
import { isMapperXml, type IndexStatus } from "../../../shared/codeOptions.ts";
import { navigationDigest } from "../../../shared/navigationDigest.ts";
import { invoke, type NativeInvoke } from "../adapters/invoke.ts";
import { withDrafts, type DraftSource } from "./navigationDrafts.ts";
import { insidePath, isRemoteProjectPath, normalizePath, pathKey } from "../../../shared/panelPaths.ts";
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
    summary?: string | null;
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
  endLine?: number;
  endColumn?: number;
  hitByte?: number;
  endByte?: number;
  matched?: string;
  matchedTruncated?: boolean;
  proof?: string;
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
  text?: { invoke: NativeInvoke; drafts: () => ReturnType<DraftSource> },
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
  // Text cursors are project-local. Never flush unrelated language or linked-root
  // overlays for a text page, and never retain draft contents in the grant.
  const sendText = text?.invoke ?? call;
  // 后台任务只处理授权主根的已保存文件，不触发草稿同步或占用前台查询序列。
  let eventId: string | undefined;
  let subscription: string | undefined;
  let listening: Promise<() => void> | undefined;
  const indexProgress: IndexCommand = async (op) => {
    if (op === "indexStart" && listening) {
      const pending = listening;
      await pending;
      if (pending !== listening) throw Error("索引订阅已变化");
    }
    if (!current()) throw Error("项目授权已变化");
    const send = text?.invoke ?? invokeHost;
    const input = { op, root, session, ...(op === "indexStart" && subscription ? { subscription } : {}) };
    const result = await send<IndexProgress>("code_navigation", { input });
    if (!current()) throw Error("项目授权已变化");
    if (!result || !["idle", "scanning", "indexing", "ready", "partial", "failed", "cancelled", "invalidated"].includes(result.phase) ||
        ![result.planned, result.analyzed, result.indexed, result.elapsedMs].every((n) => Number.isFinite(n) && n >= 0))
      throw Error("无法确认进度");
    return result;
  };
  indexProgress.subscribeInvalidation = (notify) => {
    eventId ??= crypto.randomUUID();
    const id = eventId;
    subscription = id;
    const pending = listen<string>("navigation-index-invalidated", ({ payload }) => {
      if (current() && subscription === id && payload === id) notify();
    });
    listening = pending;
    // A disabled language mask may never send indexStart.
    void pending.catch(() => {});
    return () => {
      if (subscription === id) {
        subscription = undefined;
        listening = undefined;
      }
      void pending.then((off) => off()).catch(() => {});
    };
  };
  let cursor: { id: string; versions: string } | undefined;
  const closeText = (id: string) => {
    if (cursor?.id === id) cursor = undefined;
    void sendText("code_navigation", {
      input: { op: "textClose", root, session, id },
    }).catch(() => {});
  };
  const drafts = () =>
    (text?.drafts() ?? []).filter(
      (d) => !isRemoteProjectPath(d.path) && insidePath(root, d.path),
    );
  const fingerprint = (docs: ReturnType<DraftSource>) =>
    JSON.stringify(
      docs.map((d) => [pathKey(d.path), d.docId, d.bufferVersion]),
    );
  async function requestText<T>(
    id: string,
    input: Record<string, unknown>,
  ): Promise<T> {
    if (!current()) throw Error("项目授权已变化");
    const first = input.op === "text";
    const docs = drafts();
    const versions = fingerprint(docs);
    if (first) {
      if (cursor && cursor.id !== id) closeText(cursor.id);
      cursor = { id, versions };
    }
    const start = cursor;
    if (!start || start.id !== id || start.versions !== versions) {
      if (start?.id === id) closeText(id);
      throw Error("正文查询已失效");
    }
    pending++;
    try {
      const check = () => {
        if (
          cursor !== start ||
          !current() ||
          fingerprint(drafts()) !== versions
        )
          throw Error("正文查询已失效");
      };
      const byPath = new Map(docs.map((d) => [pathKey(d.path), d]));
      const draft = (file: string) => {
        const doc = byPath.get(pathKey(file));
        if (!doc) throw Error("正文草稿已变化");
        return { path: normalizePath(doc.path), text: doc.text };
      };
      const row =
        input.op === "textConfirm" ? (input.row as TextHit) : undefined;
      let payload: Record<string, unknown> = {
        ...input,
        ...(first && docs.length
          ? { draftPaths: docs.map(({ path }) => normalizePath(path)) }
          : {}),
        ...(row?.dirty && byPath.has(pathKey(row.path))
          ? { draft: draft(row.path) }
          : {}),
      };
      const served = new Set<string>();
      for (;;) {
        check();
        const result = await sendText<
          T | { needDraft: string; offset: number }
        >("code_navigation", {
          input: { ...payload, root, session, id },
        });
        check();
        if (!result || typeof result !== "object" || !("needDraft" in result))
          return result;
        if (
          row ||
          typeof result.needDraft !== "string" ||
          !Number.isSafeInteger(result.offset) ||
          result.offset < 0 ||
          served.has(pathKey(result.needDraft))
        )
          throw Error("正文草稿请求无效");
        served.add(pathKey(result.needDraft));
        payload = {
          op: "textPage",
          offset: result.offset,
          draft: draft(result.needDraft),
        };
      }
    } catch (error) {
      if (cursor === start || cursor?.id !== id) closeText(id);
      throw error;
    } finally {
      pending--;
    }
  }
  const cancel = () => {
    if (cursor) closeText(cursor.id);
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
    indexProgress,
    editorCall: <T>(input: Record<string, unknown>) => {
      if (!current()) return Promise.reject<T>(Error("项目授权已变化"));
      if (!["editor", "editorCapabilities", "editorCancel", "editorConfirm", "mapperHover"].includes(String(input.op)))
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
      if (cursor) closeText(cursor.id);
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
      offset?: number,
    ) =>
      requestText<{
        items: TextHit[];
        offset?: number;
        nextOffset?: number;
        scanned?: number;
        done: boolean;
        partial: boolean;
        emptySkipped?: boolean;
      }>(id, {
        op: filters ? "text" : "textPage",
        ...filters,
        ...(offset === undefined ? {} : { offset }),
      }),
    textConfirm: (id: string, row: TextHit) =>
      requestText<boolean>(id, { op: "textConfirm", row }).catch(() => false),
    textClose: closeText,
    location: (path: string) =>
      call<string>("code_navigation", {
        input: { op: "location", root, session, path },
      }).catch(() => undefined),
    previewCandidate: async (path: string, epoch: number, preview: Point) => {
      const version = generation;
      if (!current()) throw Error("预览已失效");
      const result = await call<{ text: string; first: number; column: number; epoch: number }>(
        "code_navigation", { input: { op: "confirm", root, session, path, epoch, preview } },
      );
      if (!current() || version !== generation || result.epoch !== epoch) throw Error("预览已失效");
      return result;
    },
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
    mapperOrigins: async (
      view: string,
      path: string,
      source: string,
      visible: Destination["range"],
      epoch?: number,
    ) => {
      const version = generation;
      if (!current() || !insidePath(root, path) ||
          (!path.endsWith(".java") && !isMapperXml(root, path)))
        throw Error("项目授权已变化");
      const page = await call<CandidatePage>("code_navigation", {
        input: { op: "mapperOrigins", view, root, session, path, source, visible,
          ...(epoch === undefined ? {} : { epoch }) },
      });
      if (!current() || generation !== version || page.view !== view ||
          page.epoch === undefined || !Number.isSafeInteger(page.epoch) ||
          (epoch !== undefined && page.epoch !== epoch))
        throw Error("映射声明已失效");
      return page;
    },
    cancelView: (view: string) =>
      void call("code_navigation", {
        input: { op: "cancelView", view, root, session },
      }).catch(() => {}),
    candidates: async (
      op: "definition" | "implementation" | "typeDefinition" | "references" | "routes" | "documentSymbol" | "hover",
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
type OptionalGrantFeatures = "previewCandidate" | "resolveOrList" | "mapperOrigins" | "subscribeEditorInvalidation" | "indexProgress";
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
            { invoke: call, drafts: () => draftSource?.(binding.project) ?? [] },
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
    settings: async (action: string, mask?: number) => {
      const grant = value;
      // 语言设置可早于绑定，状态和清理仅限当前已授权项目。
      if (action !== "flags" && !grant?.current()) throw Error("需要当前本地项目");
      const status = await call<IndexStatus>("code_navigation", {
        input: { op: "settings", action, mask, session: grant?.id },
      });
      if (action !== "flags" && !grant?.current()) throw Error("项目授权已变化");
      return status;
    },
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
