import { IconButton } from "../../../shared/ui/IconButton.tsx";
import type { EditorView } from "@codemirror/view";
import { ArrowDownIcon, ArrowUpIcon } from "../../../shared/ui/icons.tsx";
import { codeOptions } from "../../../shared/codeOptions.ts";
import { useEffect, useMemo, useState,useSyncExternalStore } from "react";
import type { CandidatePage } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import type { Grant } from "../search/textLocation.ts";
import { insidePath, pathKey, pathName } from "../../../shared/panelPaths.ts";
import { watchScope } from "./watch.ts";
import { revealJavaTarget } from "../ui/javaDefinition.ts";
type Row = CandidatePage["items"][number];
type Span = NonNullable<Row["range"]>;
type Point = Span["start"];
type State = {
  grant: Grant;
  path: string;
  source: string;
  page: CandidatePage;
  edges?: CandidatePage;
  valid: () => boolean;
};
type Follow = (page: CandidatePage, origin: Span, valid: () => boolean) => void;
const before = (p: Point, q: Point) =>
  p.line < q.line || (p.line === q.line && p.character < q.character);
export function enclosing(rows: Row[], p: Point) {
  const at = rows.filter(
    (r) => r.body && !before(p, r.body.start) && before(p, r.body.end),
  );
  at.sort(
    (a, b) =>
      a.body!.start.line - b.body!.start.line ||
      a.body!.start.character - b.body!.start.character,
  );
  const result: Row[] = [];
  let item = at.at(-1);
  while (item && !result.includes(item)) {
    result.unshift(item);
    const parent: string | null | undefined = item.parentId;
    item = parent ? at.find((r) => r.symbolId === parent) : undefined;
  }
  return result;
}
export function caption(r: Row) {
  return (
    r.signature ||
    (r.parameters?.every((t) => t != null)
      ? r.name + "(" + r.parameters.join(", ") + ")"
      : r.name)
  );
}
const isOwner = (row: Row) =>
  /^(class|interface|record|struct|trait|impl|enum|object|type|module|namespace)$/i.test(
    row.kind,
  );
// 在实际已渲染的行中二分定位可见范围，避免每行请求关系。
function visible(el: HTMLElement, lines: string[]) {
  const body = el.querySelector<HTMLElement>("[data-code-scroll]");
  if (!body || !body.clientHeight) return;
  const nodes = body.querySelectorAll<HTMLElement>("[data-file-line]");
  const { top, bottom } = body.getBoundingClientRect();
  function first(y: number) {
    let a = 0,
      b = nodes.length;
    while (a < b) {
      const i = (a + b) >>> 1;
      if (nodes[i]!.getBoundingClientRect().bottom <= y) a = i + 1;
      else b = i;
    }
    return a;
  }
  // CM 只挂载可见区与少量缓冲行。DOM 下标随滚动改变，协议始终使用文档行号。
  const startIndex = first(top);
  const endIndex = Math.min(first(bottom), nodes.length - 1);
  if (startIndex > endIndex) return;
  const line = Number(nodes[startIndex]?.dataset.fileLine) - 1;
  const last = Number(nodes[endIndex]?.dataset.fileLine) - 1;
  if (!(line >= 0 && last >= line && last < lines.length)) return;
  const start = { line, character: 0 };
  const end =
    last + 1 < lines.length
      ? { line: last + 1, character: 0 }
      : { line: last, character: lines[last]?.replace(/\r$/, "").length ?? 0 };
  if (before(start, end)) return { start, end };
}
export function useOutline(
  documents: DocumentsService,
  grant: Grant | undefined,
  path: string,
  source: string | undefined,
  el: HTMLElement | null,
  follow: Follow,
  discovery: { readonly current?: Promise<void> },
  registerPause: (pause: (() => () => void) | undefined) => void,
  editor?: EditorView | null,
) {
  const [state, set] = useState<State>();
  const [point, focus] = useState<Point>({ line: 0, character: 0 });
  const settingsRevision=useSyncExternalStore(codeOptions.subscribe,codeOptions.read).revision;
  const [revision, refresh] = useState(0);
  const [owner,setOwner] = useState({grant,path,source,el,revision});
  if(grant!==owner.grant || path!==owner.path || source!==owner.source || el!==owner.el || revision!==owner.revision){
    setOwner({grant,path,source,el,revision});
    set(undefined);
    focus({line:0,character:0});
  }
  useEffect(() => {
    // Release the previous document, including its snapshot and grant, even
    // when the editor stays mounted after navigation is switched off.
    if (!grant?.inspectCode || !el || editor === null || !source || !insidePath(grant.root, path))
      return;
    const lines = source.split("\n");

    let live = true,
      view = "",
      timer: number | undefined,
      last = "",
      doc: State | undefined;
    const valid = () =>
      live && grant.current() && documents.isActive() && el.isConnected;
    const active = () =>
      valid() && !el.closest('[hidden],[aria-hidden="true"]');
    const node = editor?.scrollDOM ?? el.querySelector<HTMLElement>("[data-code-scroll]");
    function caret(event: Event) {
      const selection = window.getSelection(),
        anchor = selection?.focusNode;
      const target = event.target instanceof Element ? event.target : null;
      const row =
        target?.closest<HTMLElement>("[data-file-line]") ??
        (anchor instanceof Element
          ? anchor
          : anchor?.parentElement
        )?.closest<HTMLElement>("[data-file-line]");
      if (!row || !el?.contains(row)) return;
      const line = Number(row.dataset.fileLine) - 1,
        code = row.querySelector("code");
      let character: number;
      if (code && anchor && selection && code.contains(anchor)) {
        const range = document.createRange();
        range.selectNodeContents(code);
        range.setEnd(anchor, selection.focusOffset);
        character = range.toString().length;
      } else character = lines[line]?.search(/\S/) ?? 0;
      focus({ line, character: Math.max(0, character) });
    }
    queueMicrotask(() => { if (live) caret(new Event("selectionchange")); });
    let paused = 0;
    let inspecting = false;
    const run = async () => {
      if (
        paused || !active() ||
        document.querySelector('[role="dialog"][aria-label="文件结构"]')
      )
        return;
      const current = crypto.randomUUID();
      const windowRange = visible(el, lines);
      const key = JSON.stringify(windowRange ?? null);
      if (doc && key === last) return;
      if (view) grant.cancelView(view);
      view = current;
      inspecting = true;
      const ok = () => active() && view === current;
      try {
        if (discovery.current) {
          await discovery.current;
          if (!ok()) return;
        }
        if (!doc) {
          const page = await grant.inspectCode(current, path, source);
          if (
            !ok() ||
            page.unsupported ||
            !(await grant.confirm(path, page.epoch)) ||
            !ok()
          )
            return;
          if (
            page.items.some(
              (r) =>
                !r.range ||
                !r.body ||
                r.epoch !== page.epoch ||
                pathKey(r.path) !== pathKey(path),
            )
          )
            return;
          doc = { grant, path, source, page, valid };
          set(doc);
        }
        if (!windowRange || !ok()) return;
        // Web relations connect types and members. A complete list of
        // functions and variables has no eligible source for these arrows.
        if (
          /\.[jt]sx?$/i.test(path) &&
          doc.page.complete &&
          doc.page.items.length > 0 &&
          doc.page.items.every((item) => item.kind === "function" || item.kind === "variable")
        )
          return;
        last = key;
        const edges = await grant.inspectCode(
          current,
          path,
          source,
          windowRange,
        );
        if (
          !ok() ||
          edges.unsupported ||
          edges.epoch !== doc.page.epoch ||
          !(await grant.confirm(path, edges.epoch)) ||
          !ok()
        )
          return;
        if (
          edges.items.some(
            (r) =>
              !r.origin ||
              !r.range ||
              r.epoch !== edges.epoch ||
              !insidePath(grant.root, r.path),
          )
        )
          return;
        set({ ...doc, edges });
      } catch {
        if (ok()) last = "";
      } finally {
        if (view === current) inspecting = false;
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), 100);
    };
    // The foreground confirm also needs the host snapshot lock. Cancel only
    // this editor's unfinished inspection before requesting that lock.
    registerPause(() => {
      paused++;
      if (inspecting && view) {
        grant.cancelView(view);
        view = last = "";
        inspecting = false;
      }
      return () => {
        if (--paused === 0 && active()) schedule();
      };
    });
    let observer: ResizeObserver | undefined;
    const ready = watchScope(documents, grant.root, (failed) => {
      if (!live) return;
      live = false;
      set(undefined);
      if (view) grant.cancelView(view);
      if (!failed) refresh((n) => n + 1);
    });
    void ready.then(
      () => {
        if (!valid()) return;
        schedule();
        if (typeof ResizeObserver !== "undefined" && node) {
          observer = new ResizeObserver(schedule);
          observer.observe(node);
        }
      },
      () => {},
    );
    el.addEventListener("focusin", schedule);
    node?.addEventListener("scroll", schedule);
    el.addEventListener("click", caret);
    document.addEventListener("selectionchange", caret);
    return () => {
      live = false;
      window.clearTimeout(timer);
      registerPause(undefined);
      observer?.disconnect();
      el.removeEventListener("focusin", schedule);
      node?.removeEventListener("scroll", schedule);
      el.removeEventListener("click", caret);
      document.removeEventListener("selectionchange", caret);
      if (view) grant.cancelView(view);
      void ready.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [documents, grant, path, source, el, revision,settingsRevision,discovery,registerPause,editor]);
  const current =
    state &&
    state.grant === grant &&
    state.path === path &&
    state.source === source &&
    state.valid()
      ? state
      : undefined;
  const chain = useMemo(
    () => enclosing(current?.page.items ?? [], point),
    [current, point],
  );
  const groups = useMemo(() => {
    const byLine = new Map<number, Row[]>();
    for (const edge of current?.edges?.items ?? []) {
      const n = edge.origin!.start.line;
      const items = byLine.get(n) ?? [];
      items.push(edge);
      byLine.set(n, items);
    }
    return byLine;
  }, [current]);
  function gutter(line: number) {
    const items = groups.get(line);
    if (!items || !current?.edges) return null;
    const edges = current.edges;
    return [true, false].map((down) => {
      const hits = items.filter((r) => r.down === down);
      if (!hits.length) return null;
      const label = down
        ? "转到实现"
        : hits[0]?.kind === "Override"
          ? "转到父声明"
          : "转到接口";
      const info = hits
        .map((r) => pathName(r.path) + " · " + r.name + " :" + r.line)
        .join("\n");
      const uncertain =
        hits.length > 1 || hits.some((r) => !r.exact);
      return (
        <IconButton iconSize="compact"
          key={String(down)}
          type="button"
          aria-label={label + " " + hits[0]!.name}
          onMouseDown={e => e.preventDefault()}
          data-hint={label + (uncertain ? " · 候选" : "") + "\n" + info}
          className="code-relation cursor-pointer rounded-control hover:bg-surface-hover"
          onClick={(e) => {
            e.stopPropagation();
            if (current.valid())
              follow(
                { ...edges, items: hits },
                hits[0]!.origin!,
                current.valid,
              );
          }}
        >
          {down ? <ArrowDownIcon className="ui-icon-20 text-ok-ink" strokeWidth={2.5} /> : <ArrowUpIcon className="ui-icon-20 text-info-ink" strokeWidth={2.5} />}
        </IconButton>
      );
    });
  }
  function crumbs(browse: (item: Row) => void) {
    return chain.map((item) => ({
      key: item.symbolId,
      label: caption(item),
      hint: item.signature ?? item.name,
      onSelect: () => {
        if (!current?.valid() || !el || !item.range) return;
        if (isOwner(item)) browse(item);
        else
          void current.grant.confirm(path, item.epoch).then((ok) => {
            if (ok && current.valid() && item.range) {
              el.focus({ preventScroll: true });
              revealJavaTarget(el, {
                path,
                text: current.source,
                range: item.range,
              });
            }
          });
      },
    }));
  }
  return { relations: current, page: current?.page, gutter, crumbs, active: chain.at(-1) };
}
