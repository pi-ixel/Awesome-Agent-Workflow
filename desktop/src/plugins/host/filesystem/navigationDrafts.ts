import { insidePath, normalizePath, pathKey } from "../../../shared/panelPaths.ts";
import { codeOptions, isMapperXml } from "../../../shared/codeOptions.ts";
import type { NativeInvoke } from "../adapters/invoke.ts";

export type NavigationDraft = {
  readonly path: string;
  readonly docId: string;
  readonly bufferVersion: number;
  readonly text: string;
};

export type DraftSource = (project: string) => readonly NavigationDraft[];

// 与原生 input_language 的输入集合一致。文档、日志等无关草稿既不应
// 发送给语言服务，也不能因保存路径失效而阻断整个项目的导航。
function languageInput(roots: readonly string[], path: string) {
  const root = roots.find(owner => insidePath(owner, path));
  if (!root) return false;
  const name = normalizePath(path).slice(normalizePath(root).replace(/\/$/, "").length + 1);
  const { mask } = codeOptions.read();
  if (/\.java$|(?:^|\/)pom\.xml$/.test(name) || (root === roots[0] && isMapperXml(root, path)))
    return !!(mask & 1);
  if (/\.rs$|(?:^|\/)Cargo\.toml$/.test(name)) return !!(mask & 4);
  return !!(mask & 2) && (
    /\.(?:[jt]sx?|vue)$/.test(name) ||
    /(?:^|\/)(?:package\.json|\.prettierrc(?:\.json)?)$/.test(name) ||
    name === "tsconfig.json" || name === "pnpm-workspace.yaml"
  );
}

// 只记住已确认的标识。源码仍由编辑器持有，直到查询实际需要最新草稿。
export function withDrafts(
  call: NativeInvoke,
  project: string,
  pair: { root: string; session: string; related?: readonly string[] },
  source: () => DraftSource | undefined,
  current: () => boolean,
): NativeInvoke {
  const roots = [pair.root, ...(pair.related ?? [])];
  const entries = () =>
    (source()?.(project) ?? []).filter((d) =>
      languageInput(roots, d.path),
    );
  const id = (doc: NavigationDraft) => doc.docId + "/" + doc.bufferVersion;
  let sent = new Map<string, string>();
  let revision = 0;
  let uncertain = false;
  let pending: Promise<void> | undefined;
  const stale = () => new Error("项目或草稿已变化");
  function unchanged() {
    const docs = entries();
    return (
      current() &&
      docs.length === sent.size &&
      docs.every((d) => sent.get(pathKey(d.path)) === id(d))
    );
  }
  async function flush() {
    while (current()) {
      if (pending) {
        await pending;
        continue;
      }
      const docs = entries();
      const next = new Map(docs.map((d) => [pathKey(d.path), id(d)]));
      const changes = docs
        .filter((d) => uncertain || sent.get(pathKey(d.path)) !== id(d))
        .map(({ path, docId, bufferVersion, text }) => ({
          path,
          docId,
          bufferVersion,
          text,
        }));
      if (!uncertain && !changes.length && sent.size === next.size) return;
      uncertain = true;
      const ticket = ++revision;
      const task = call<number>("code_navigation", {
        input: {
          op: "drafts",
          root: pair.root,
          session: pair.session,
          revision: ticket,
          changes,
          alive: docs.map((d) => d.docId),
        },
      }).then((ack) => {
        if (ack !== ticket || !current()) throw stale();
        sent = next;
        uncertain = false;
      });
      pending = task;
      try {
        await task;
      } finally {
        if (pending === task) pending = undefined;
      }
    }
    throw stale();
  }
  return async <T>(...args: Parameters<NativeInvoke>): Promise<T> => {
    const input: unknown =
      args[1] && "input" in args[1] ? args[1].input : undefined;
    if (
      !input ||
      typeof input !== "object" ||
      !("op" in input) ||
      ["cancel", "cancelView", "editorCancel", "invalidate", "textClose"].includes(
        String(input.op),
      )
    )
      return call<T>(...args);
    // The cursor's source is a separate IPC field, independent of dirty overlays.
    // A disabled language must not send it, including after waiting for another file.
    const carriesSource = "source" in input || input.op === "editor";
    const path = "path" in input ? input.path : undefined;
    if (carriesSource && typeof path === "string" && path.endsWith(".xml") &&
        (!isMapperXml(pair.root, path) || (input.op !== "definition" && input.op !== "documentSymbol" && input.op !== "mapperOrigins")))
      throw stale();
    const options = codeOptions.read();
    const permitted = () => {
      const now = codeOptions.read();
      return now.binding === options.binding && now.revision === options.revision &&
        now.mask === options.mask &&
        (!carriesSource || (typeof path === "string" && languageInput(roots, path)));
    };
    if (!permitted()) throw stale();
    await flush();
    if (!permitted() || !unchanged()) throw stale();
    const expected = revision;
    const result = await call<T>(...args);
    if (expected !== revision || !permitted() || !unchanged()) throw stale();
    return result;
  };
}
