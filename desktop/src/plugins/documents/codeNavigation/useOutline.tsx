import { mapperHint } from "./mapperHint.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import type { EditorView } from "@codemirror/view";
import { ArrowDownIcon, ArrowUpIcon } from "../../../shared/ui/icons.tsx";
import { codeOptions, isMapperXml } from "../../../shared/codeOptions.ts";
import { indexProgress } from "../../../shared/indexProgress.ts";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CandidatePage } from "../../host/types.ts";
import type { DocumentsService } from "../service.ts";
import type { Grant } from "../search/textLocation.ts";
import { insidePath, pathKey, pathName } from "../../../shared/panelPaths.ts";
import { structurePages } from "./structurePages.ts";
import { inspectWindow } from "./useOutlineWindow.ts";
import { watchScope } from "./watch.ts";
import { findMapper, revealJavaTarget } from "../ui/javaDefinition.ts";
type Row = CandidatePage["items"][number];
type Span = NonNullable<Row["range"]>;
type Point = Span["start"];
type State = {
  grant: Grant;
  path: string;
  source: string;
  page: CandidatePage;
  edges?: CandidatePage;
  context?: Row[];
  valid: () => boolean;
};
type Follow = (page: CandidatePage, origin: Span, valid: () => boolean) => void;
const before = (p: Point, q: Point) =>
  p.line < q.line || (p.line === q.line && p.character < q.character);
type Markers = Pick<State, "grant" | "path" | "source" | "valid"> & {
  byLine: Map<number, Row[]>;
  epoch: number;
  xml: boolean;
};

// H1 给出的仅是可查找的源声明，不从文件名或同名单词推断跳转目标。
function mapperRows(page: CandidatePage, path: string, xml: boolean, lines: string[], visible: Span) {
  const groups = new Map<number, Row[]>();
  for (const row of page.items) {
    if (!row.range || row.dirty || !row.name || row.kind !== (xml ? "statement" : "method") ||
        row.epoch !== page.epoch || pathKey(row.path) !== pathKey(path)) continue;
    const { start, end } = row.range;
    if (start.line !== end.line || row.line !== start.line + 1 ||
        !Number.isSafeInteger(start.line) || !Number.isSafeInteger(start.character) ||
        start.character < 0 || end.character !== start.character + row.name.length ||
        before(start, visible.start) || before(visible.end, end) ||
        lines[start.line]?.slice(start.character, end.character) !== row.name) continue;
    const rows = groups.get(start.line) ?? [];
    if (rows.some((entry) => entry.range!.start.character === start.character)) continue;
    rows.push(row);
    groups.set(start.line, rows);
  }
  return groups;
}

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
  const [markers, mark] = useState<Markers>();
  const [point, focus] = useState<Point>({ line: 0, character: 0 });
  const { revision: settingsRevision, binding, gutter: enabled } = useSyncExternalStore(
    codeOptions.subscribe,
    codeOptions.read,
  );
  const [revision, refresh] = useState(0);
  const [owner, setOwner] = useState({ grant, path, source, el, revision });
  if (
    grant !== owner.grant ||
    path !== owner.path ||
    source !== owner.source ||
    el !== owner.el ||
    revision !== owner.revision
  ) {
    setOwner({ grant, path, source, el, revision });
    set(undefined);
    mark(undefined);
    focus({ line: 0, character: 0 });
  }
  useEffect(() => {
    // Release the previous document, including its snapshot and grant, even
    // when the editor stays mounted after navigation is switched off.
    if (
      !grant?.inspectCode ||
      !el ||
      editor === null ||
      !source ||
      !insidePath(grant.root, path)
    )
      return;
    const xml = isMapperXml(grant.root, path);
    const origins = (xml || (enabled && path.endsWith(".java"))) && grant.resolveOrList
      ? grant.mapperOrigins : undefined;
    if (xml && !origins) return;
    const lines = source.split("\n");
    let cursor: Point = { line: 0, character: 0 };
    let covered: Span | undefined;

    let live = true,
      view = "",
      timer: number | undefined,
      last = "",
      doc: State | undefined;
    const valid = () =>
      live && grant.current() && documents.isActive() && el.isConnected;
    const active = () =>
      valid() && !el.closest('[hidden],[aria-hidden="true"]');
    const node =
      editor?.scrollDOM ?? el.querySelector<HTMLElement>("[data-code-scroll]");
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
      if (!row || !el?.contains(row)) {
        if (editor?.hasFocus && event.type === "selectionchange") {
          const head = editor.state.selection.main.head;
          const line = editor.state.doc.lineAt(head);
          cursor = { line: line.number - 1, character: head - line.from };
          focus(cursor);
          if (doc?.page.nextOffset !== undefined) schedule();
        }
        return;
      }
      const line = Number(row.dataset.fileLine) - 1,
        code = row.querySelector("code");
      let character: number;
      if (code && anchor && selection && code.contains(anchor)) {
        const range = document.createRange();
        range.selectNodeContents(code);
        range.setEnd(anchor, selection.focusOffset);
        character = range.toString().length;
      } else character = lines[line]?.search(/\S/) ?? 0;
      cursor = { line, character: Math.max(0, character) };
      focus(cursor);
      if (doc?.page.nextOffset !== undefined) schedule();
    }
    queueMicrotask(() => {
      if (live) caret(new Event("selectionchange"));
    });
    let paused = 0;
    let staleCatalog = false;
    const reloadCatalog = () => {
      if (!live || !grant.current()) return;
      live = false;
      refresh((n) => n + 1);
    };
    let inspecting = false;
    const blocked = () =>
      !!document.querySelector(
        '[role="dialog"][aria-label="文件结构"],[role="dialog"][aria-label="选择关联声明"]',
      );
    const run = async () => {
      if (paused || !active() || blocked()) return;
      const current = crypto.randomUUID();
      const windowRange = visible(el, lines);
      const key = JSON.stringify(windowRange ?? null);
      const target = cursor;
      const covers = (range: Span | undefined) =>
        range && !before(target, range.start) && before(target, range.end);
      const context = covers(windowRange)
        ? windowRange!
        : {
            start: { line: target.line, character: 0 },
            end: { line: target.line + 1, character: 0 },
          };
      if (
        (doc || xml) &&
        key === last &&
        (doc?.page.nextOffset === undefined || covers(covered))
      )
        return;
      if (view) grant.cancelView(view);
      view = current;
      inspecting = true;
      const ok = () => active() && view === current;
      try {
        if (discovery.current) {
          await discovery.current;
          if (!ok()) return;
        }
        if (!doc && !xml) {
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
        if (!ok()) return;
        // 关系先显示，不等待读取光标附近的后续结构页。
        if (doc && windowRange && key !== last) {
          const noTypes =
            /\.[jt]sx?$/i.test(path) &&
            doc.page.complete &&
            doc.page.nextOffset === undefined &&
            doc.page.previousOffset === undefined &&
            doc.page.items.length > 0 &&
            doc.page.items.every(
              (item) => item.kind === "function" || item.kind === "variable",
            );
          if (!noTypes) {
            const edges = await grant.inspectCode(
              current,
              path,
              source,
              windowRange,
            );
            if (
              !ok() ||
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
            doc = { ...doc, edges: edges.unsupported ? undefined : edges };
            set(doc);
          }
        }
        if (doc && doc.page.nextOffset !== undefined && !covers(covered)) {
          const rows: Row[] = [];
          const read = (page: CandidatePage, offset: number) =>
            inspectWindow(grant, current, path, source, page, offset);
          const scanning = () => ok() && !blocked();
          for await (const page of structurePages(doc.page, read, scanning)) {
            for (const row of page.items) {
              if (
                row.body &&
                before(row.body.start, context.end) &&
                before(context.start, row.body.end)
              )
                rows.push(row);
            }
          }
          if (!scanning()) return;
          covered = context;
          doc = { ...doc, context: rows };
          set(doc);
        }
        if (origins && windowRange && key !== last && ok() && !blocked()) {
          // 最后才发现映射，避免阻塞 HTTP、关系箭头及原有 Java 结构分页。
          const page = await origins(current, path, source, windowRange, doc?.page.epoch)
            .catch(() => undefined);
          if (!ok()) return;
          const byLine = page && !page.unsupported && page.view === current &&
            page.epoch !== undefined && (!doc || page.epoch === doc.page.epoch)
            ? mapperRows(page, path, xml, lines, windowRange) : undefined;
          if (page?.epoch !== undefined && byLine && (byLine.size || xml) && await grant.confirm(path, page.epoch)) {
            if (!ok()) return;
            const allowed = () => active() && (xml || codeOptions.read().gutter) &&
              codeOptions.read().binding === binding && codeOptions.read().revision === settingsRevision;
            mark({ grant, path, source, byLine, xml, epoch: page.epoch, valid: allowed });
          } else if (ok()) mark(undefined);
          if (!ok()) return;
        }
        last = key;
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
        if (--paused !== 0) return;
        if (staleCatalog) reloadCatalog();
        else if (active()) schedule();
      };
    });
    // A completed scan may invalidate a pre-watch catalog. Keep matching
    // inspections, and never restart the index from this observer.
    let seenCatalog = indexProgress.read()?.data?.catalogEpoch;
    const stopCalibration = indexProgress.subscribe(() => {
      const data = indexProgress.read()?.data;
      const epoch = data?.catalogEpoch;
      if (epoch == null || epoch === seenCatalog ||
          (data?.phase !== "indexing" && data?.phase !== "partial" && data?.phase !== "ready")) return;
      seenCatalog = epoch;
      if (!live || (!view && !doc) || !grant.current()) return;
      const inspected = doc?.page.epoch;
      if (inspected !== undefined && inspected >= epoch) return;
      if (paused) staleCatalog = true;
      else reloadCatalog();
    });
    let observer: ResizeObserver | undefined;
    const ready = watchScope(documents, grant.root, (failed) => {
      if (!live) return;
      live = false;
      set(undefined);
      mark(undefined);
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
      stopCalibration();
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
  }, [
    documents,
    grant,
    path,
    source,
    el,
    revision,
    settingsRevision,
    binding,
    enabled,
    discovery,
    registerPause,
    editor,
  ]);
  const current =
    state &&
    state.grant === grant &&
    state.path === path &&
    state.source === source &&
    state.valid()
      ? state
      : undefined;
  const chain = useMemo(
    () => enclosing(current?.context ?? current?.page.items ?? [], point),
    [current, point],
  );
  const groups = useMemo(() => {
    const byLine = new Map<number, Map<string, Row[]>>();
    for (const edge of current?.edges?.items ?? []) {
      const n = edge.origin!.start.line;
      const groups = byLine.get(n) ?? new Map<string, Row[]>();
      const origin = edge.origin!;
      const key = [
        origin.start.character,
        origin.end.line,
        origin.end.character,
        Number(edge.down),
      ].join("/");
      const hits = groups.get(key) ?? [];
      hits.push(edge);
      groups.set(key, hits);
      byLine.set(n, groups);
    }
    return byLine;
  }, [current]);
  const mapped = markers && markers.grant === grant && markers.path === path &&
    markers.source === source && markers.valid() ? markers : undefined;
  useEffect(() => editor && mapped?.xml ? mapperHint(editor, mapped) : undefined, [editor, mapped]);
  function mapperGutter(line: number) {
    if (!enabled || !mapped || !editor) return null;
    const rows = mapped.byLine.get(line);
    if (!rows) return null;
    return rows.map((row) => {
      const range = row.range!;
      const label = (mapped.xml ? "查找 Java 声明 " : "查找 Mapper ") + row.name +
        (rows.length > 1 ? " · 第 " + (range.start.character + 1) + " 列" : "");
      return (
        <IconButton
          iconSize="compact"
          key={range.start.character}
          type="button"
          aria-label={label}
          data-hint={label}
          className="code-relation code-mapper cursor-pointer rounded-control hover:bg-surface-hover"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            if (mapped.valid()) findMapper(editor, {
              path, range, source: mapped.source, valid: mapped.valid,
              confirm: () => mapped.grant.confirm(path, row.epoch),
            });
          }}
        >
          {mapped.xml ? (
            <ArrowUpIcon className="ui-icon-20 text-info-ink" strokeWidth={2.5} />
          ) : (
            <ArrowDownIcon className="ui-icon-20 text-ok-ink" strokeWidth={2.5} />
          )}
        </IconButton>
      );
    });
  }
  function relationGutter(line: number) {
    const items = groups.get(line);
    if (!items || !current?.edges) return null;
    const edges = current.edges;
    return [...items].map(([key, hits]) => {
      const down = hits[0]!.down;
      const count = hits[0]!.targetCount ?? hits.length;
      const label = down
        ? "转到实现"
        : hits[0]?.kind === "Override"
          ? "转到父声明"
          : "转到接口";
      const info =
        count > hits.length
          ? count + " 个候选"
          : hits
              .map((r) => pathName(r.path) + " · " + r.name + " :" + r.line)
              .join("\n");
      const uncertain = count > 1 || hits.some((r) => !r.exact);
      return (
        <IconButton
          iconSize="compact"
          key={key}
          type="button"
          aria-label={
            label +
            " " +
            hits[0]!.name +
            (items.size > 1
              ? " · 第 " + (hits[0]!.origin!.start.character + 1) + " 列"
              : "")
          }
          onMouseDown={(e) => e.preventDefault()}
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
          {down ? (
            <ArrowDownIcon
              className="ui-icon-20 text-ok-ink"
              strokeWidth={2.5}
            />
          ) : (
            <ArrowUpIcon
              className="ui-icon-20 text-info-ink"
              strokeWidth={2.5}
            />
          )}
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
  return {
    relations: current,
    page: current?.page,
    hasMappers: enabled && !!mapped?.byLine.size,
    gutter(line: number) {
      const relations = relationGutter(line);
      const markers = mapperGutter(line);
      return relations && markers ? <>{relations}{markers}</> : relations ?? markers;
    },
    crumbs,
    active: chain.at(-1),
  };
}
