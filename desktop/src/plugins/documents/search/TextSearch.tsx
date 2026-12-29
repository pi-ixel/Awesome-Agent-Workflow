import { useSearchShortcuts } from "./projectFind.ts";
import { useDraftContext } from "../codeNavigation/draftContext.ts";
import { SearchContext } from "./SearchContext.tsx";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { insidePath } from "../../../shared/panelPaths.ts";
import {
  ActionButton,
  rowSelectedClass,
} from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { fieldSurfaceClass } from "../../../shared/ui/inputStyles.ts";
import { ListFilterIcon, SearchIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { watchScope } from "../codeNavigation/watch.ts";
import { markdownDirty } from "../editor/editor.ts";
import type { DocumentNavigation, DocumentsService } from "../service.ts";
import { encodedTarget, revealEncoded } from "./encodedHit.ts";
import { previewHit, type HitPreview } from "./textPreview.ts";
import {
  groupHits,
  hitKey,
  readHit,
  revealLocation,
  type Grant,
  type Hit,
} from "./textLocation.ts";

type Form = {
  query: string;
  folder: string;
  exclude: string;
  extensions: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  includeMask: string;
  excludeMask: string;
};
type Page = {
  id: string;
  offset: number;
  more: boolean;
  items: Hit[];
  done: boolean;
  partial: boolean;
  emptySkipped?: boolean;
};
type Props = {
  initialQuery?: string;
  grant: Grant;
  root: string;
  documents: DocumentsService;
  navigation: DocumentNavigation;
  current: () => boolean;
  close: () => void;
};
// 只记筛选和位置。重开必须重新搜索，不能复用旧游标、内容或授权。
const saved = new WeakMap<
  Grant,
  {
    form: Form;
    key?: string;
    scroll: number;
    expanded: boolean;
    offset: number;
  }
>();
// 限制活动列表和预取行数，不限制整个项目的匹配总数。
const windowSize = 128;
const empty = {
  query: "",
  folder: "",
  exclude: "",
  extensions: "",
  caseSensitive: true,
  wholeWord: false,
  regex: false,
  includeMask: "",
  excludeMask: "",
};
const switches = [
  ["caseSensitive", "Aa", "区分大小写"],
  ["wholeWord", "ab", "全字匹配"],
  ["regex", ".*", "正则表达式"],
] as const;
function snippet(row: Hit) {
  const i = row.snippetOffset;
  if (
    i === undefined ||
    !row.matched ||
    !row.snippet.startsWith(row.matched, i)
  )
    return row.snippet.trimStart();
  return (
    <>
      {row.snippet.slice(0, i).trimStart()}
      <mark>{row.matched.replace(/\r\n?|\n/g, "↵ ")}</mark>
      {row.matchedTruncated ? (
        <span aria-label="仅显示匹配前缀">…</span>
      ) : (
        row.snippet.slice(i + row.matched.length)
      )}
    </>
  );
}
const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const relative = (grant: Grant, path: string) =>
  path.slice(grant.root.length + 1).replaceAll("\\", "/");

export function TextSearch({
  initialQuery,
  grant,
  root,
  documents,
  navigation,
  current,
  close,
}: Props) {
  const [initial] = useState(() => {
    const previous = saved.get(grant);
    if (!initialQuery) return previous;
    return {
      form: { ...(previous?.form ?? empty), query: initialQuery },
      expanded: previous?.expanded ?? false,
      key: undefined,
      offset: 0,
      scroll: 0,
    };
  });
  const [form, setForm] = useState(initial?.form ?? empty);
  const [expanded, expand] = useState(initial?.expanded ?? false);
  const [wanted, select] = useState(initial?.key);
  const [page, show] = useState<Page>();
  const [notice, report] = useState("");
  const [watching, ready] = useState(false);
  const [version, bump] = useState(0);
  const [preview, display] = useState<{
    row: Hit;
    target: HitPreview | null;
  }>();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const restore = useRef(initial?.scroll);
  const scroll = useRef(initial?.scroll ?? 0);
  const revision = useRef(0);
  const request = useRef(0);
  const offset = useRef(initial?.offset ?? 0);
  const turn = useRef<((at: number, last?: boolean) => void) | undefined>(
    undefined,
  );
  const [opening, setOpening] = useState(false);
  const groups = useMemo(() => groupHits(page?.items ?? []), [page]);
  const rows = useMemo(() => Array.from(groups.values()).flat(), [groups]);
  const index = rows.findIndex((row) => hitKey(row) === wanted);
  const selected = rows[index] ?? (!wanted || page?.done ? rows[0] : undefined);
  const query = form.query;
  const queryRows = query.split("\n", 4).length;
  const valid = useCallback(
    () => grant.current() && current() && documents.isActive(),
    [grant, current, documents],
  );
  const cancelPending = useCallback(() => {
    revision.current++;
    request.current++;
  }, []);
  const invalidate = useCallback(() => {
    cancelPending();
    show(undefined);
    display(undefined);
    report("");
    setOpening(false);
  }, [cancelPending]);
  const change = (patch: Partial<Form>) => {
    invalidate();
    offset.current = 0;
    restore.current = undefined;
    scroll.current = 0;
    select(undefined);
    setForm({ ...form, ...patch });
  };
  const choose = (row: Hit) => {
    restore.current = undefined;
    request.current++;
    setOpening(false);
    report("");
    select(hitKey(row));
  };
  useLayoutEffect(() => {
    input.current?.focus();
    return cancelPending;
  }, [cancelPending]);
  useLayoutEffect(() => {
    saved.set(grant, {
      form,
      key: selected ? hitKey(selected) : wanted,
      scroll: scroll.current,
      offset: offset.current,
      expanded,
    });
  }, [grant, form, selected, wanted, expanded, page?.offset]);
  // 后续页追加时不抢走用户正在浏览的滚动位置。
  const lastSelection = useRef<Hit | undefined>(undefined);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !selected) return;
    if (restore.current !== undefined && index >= 0) {
      el.scrollTop = restore.current;
      if (el.scrollTop >= restore.current - 1 || page?.done) {
        restore.current = undefined;
        lastSelection.current = selected;
      }
    } else if (lastSelection.current !== selected) {
      restore.current = undefined;
      lastSelection.current = selected;
      el.querySelector('[aria-selected="true"]')?.scrollIntoView?.({
        block: "nearest",
      });
    }
  }, [selected, index, page?.done, rows.length]);
  useEffect(() => {
    let live = true,
      stop: (() => void) | undefined;
    const dirty = new Set(documents.editor?.unsaved?.().map((doc) => doc.path));
    const stopDraft = documents.editor?.subscribeDraft?.((path, doc) => {
      if (!live || !insidePath(grant.root, path)) return;
      const wasDirty = dirty.delete(path);
      if (doc && markdownDirty(doc)) dirty.add(path);
      else if (!wasDirty) return;
      invalidate();
      bump((v) => v + 1);
    });
    void watchScope(documents, grant.root, (failed) => {
      if (!live) return;
      invalidate();
      ready(!failed);
      bump((v) => v + 1);
    })
      .then((end) => {
        if (!live) end();
        else {
          stop = end;
          ready(true);
        }
      })
      .catch(() => {
        if (live) ready(false);
      });
    return () => {
      live = false;
      stopDraft?.();
      stop?.();
    };
  }, [documents, grant, invalidate]);
  useEffect(() => {
    if (!watching || !form.query) return;
    const id = crypto.randomUUID(),
      generation = revision.current;
    const started = performance.now();
    let live = true;
    const active = () => live && generation === revision.current && valid();
    type Result = Awaited<ReturnType<Grant["textPage"]>>;
    let ahead: Result | undefined;
    let first = true;
    let measured = false;
    let job = 0;
    let timer: number;
    const move = (at: number, last = false, restoring = false) => {
      if (!active() || at < 0) return;
      const ticket = ++job;
      const currentPage = () => active() && ticket === job;
      window.clearTimeout(timer);
      if (!restoring) {
        request.current++;
        restore.current = undefined;
        scroll.current = 0;
        if (list.current) list.current.scrollTop = 0;
        select(undefined);
        show(undefined);
        display(undefined);
        report("");
        setOpening(false);
      }
      offset.current = at;
      const items: Hit[] = [];
      let next = at;
      let partial = false;
      let emptySkipped = false;
      async function read() {
        if (!currentPage()) return;
        try {
          // 宿主按时间片交付，空页也可能仍在读文件或追赶旧偏移。
          const result: Result =
            ahead?.offset === next
              ? ahead
              : first && next === 0
                ? await grant.textPage(id, form)
                : await grant.textPage(id, first ? form : undefined, next);
          if (!currentPage()) return;
          first = false;
          ahead = undefined;
          if (result.done && !items.length && !result.items.length && at > 0) {
            move(0);
            return;
          }
          const following = next + result.items.length;
          if (
            (result.offset !== undefined && result.offset !== next) ||
            (result.nextOffset !== undefined && result.nextOffset !== following)
          )
            throw Error("搜索页已失效");
          partial ||= result.partial;
          emptySkipped ||= !!result.emptySkipped;
          const available = windowSize - (next - at);
          const batch = result.items.slice(0, available);
          for (const row of batch) {
            if (insidePath(grant.root, row.path)) items.push(row);
            else partial = true;
          }
          const more = result.items.length > available;
          if (more) {
            // 多读到的原始行（含 proof）仅保留到下一页，避免顺序翻页重复扫描。
            ahead = {
              ...result,
              items: result.items.slice(available),
              offset: at + windowSize,
            };
          }
          next = following;
          const done = result.done || more;
          if (!measured && items.length) {
            measured = true;
            performance.measure("search.text.first", { start: started });
          }
          if (done || batch.length) {
            if (last && done && items.length)
              select(hitKey(items[items.length - 1]!));
            show({
              id,
              offset: at,
              items: [...items],
              done,
              more,
              partial,
              emptySkipped,
            });
          }
          // 空页没有可展示的结果。仍让出事件循环，首批显示后再为渲染留出时间。
          if (!done) timer = window.setTimeout(() => void read(), items.length ? 12 : 0);
        } catch (error) {
          if (currentPage()) {
            grant.textClose(id);
            invalidate();
            const message =
              error instanceof Error ? error.message : String(error);
            report(
              /^(正则表达式|文件掩码|全文搜索|仅支持单行文本|仅支持项目相对目录)/.test(
                message,
              )
                ? message
                : "搜索未完成，请检查范围或重新搜索",
            );
          }
        }
      }
      timer = window.setTimeout(() => void read(), first ? 150 : 0);
    };
    turn.current = move;
    move(offset.current, false, true);
    return () => {
      live = false;
      turn.current = undefined;
      window.clearTimeout(timer);
      grant.textClose(id);
    };
  }, [watching, grant, form, version, valid, invalidate]);
  const id = page?.id;
  useEffect(() => {
    if (!selected || !id) return;
    const generation = revision.current;
    let live = true;
    const active = () => live && generation === revision.current && valid();
    const timer = window.setTimeout(() => {
      void previewHit(documents, grant, id, selected, query, active)
        .catch(() => null)
        .then((target) => {
          if (active()) display({ row: selected, target });
        });
    }, 45);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id, documents, grant, selected, query, valid]);
  const { find } = useSearchShortcuts();
  const draft = useDraftContext(root);
  async function open(row: Hit, adding = false) {
    const append = adding ? draft?.() : undefined;
    if (adding && !append) return;
    if (
      !id ||
      !valid() ||
      opening ||
      (row.dirty && !documents.editor?.snapshot?.(row.path)) ||
      !insidePath(grant.root, row.path)
    )
      return;
    if (row !== selected) choose(row);
    const ticket = ++request.current;
    const active = () => ticket === request.current && valid();
    setOpening(true);
    try {
      // A preview is a bounded excerpt, never a navigation or chat target.
      const encoded = row.encoding && !append
        ? await encodedTarget(documents, grant, id, row, active)
        : null;
      const target = row.encoding && !append
        ? null
        : await readHit(documents, grant, id, row, query, active);
      if (!active()) return;
      if ((!target && !encoded) || !(await grant.textConfirm(id, row))) {
        if (active()) report("无法核实匹配位置，请重新搜索");
        return;
      }
      if (!active()) return;
      if (append && target) {
        append(row.path, target);
        return;
      }
      const opened = await navigation.openPath(
        root,
        row.path,
        row.line,
        active,
        () => {
          if (!active()) return;
          close();
          if (encoded) revealEncoded(grant, encoded);
          else if (target) revealLocation(grant, target, true);
        },
      );
      if (!opened && active()) report("未能打开该文件");
    } catch {
      if (active()) report("无法核实匹配位置，请重新搜索");
    } finally {
      if (active()) setOpening(false);
    }
  }
  const status =
    notice ||
    (!watching
      ? "文件监听尚未就绪"
      : !query
        ? "输入要查找的文本"
        : !page?.done
          ? "正在搜索…"
          : page.partial
            ? "部分结果 · 有内容未能检索"
            : page.emptySkipped
              ? "已跳过零长度匹配"
              : !rows.length
                ? "未找到匹配行"
                : "");
  return (
    <ModalShell
      label="项目内容搜索"
      size="fileSearch"
      onDismiss={close}
      onPanelKeyDown={(e) => {
        if (e.target === input.current && (
          (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) ||
          (queryRows > 1 && (e.key === "ArrowDown" || e.key === "ArrowUp"))
        )) return;
        if (find(e.nativeEvent) && valid()) {
          e.preventDefault();
          e.stopPropagation();
          input.current?.focus();
          input.current?.select();
          return;
        }
        if (
          e.nativeEvent.isComposing ||
          e.nativeEvent.keyCode === 229 ||
          e.altKey ||
          e.metaKey ||
          e.shiftKey ||
          e.ctrlKey
        )
          return;
        if (
          e.key === "Enter" &&
          !(
            e.target instanceof Element &&
            e.target.closest("button:not([role=option])")
          )
        ) {
          e.preventDefault();
          if (selected) void open(selected);
        } else if (e.key === "PageUp" || e.key === "PageDown") {
          if (!page?.done) return;
          e.preventDefault();
          if (e.key === "PageDown" && page.more)
            turn.current?.(page.offset + windowSize);
          if (e.key === "PageUp" && page.offset)
            turn.current?.(page.offset - windowSize);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (
            page?.done &&
            e.key === "ArrowDown" &&
            page.more &&
            selected === rows.at(-1)
          ) {
            turn.current?.(page.offset + windowSize);
            return;
          }
          if (
            page?.done &&
            e.key === "ArrowUp" &&
            page.offset &&
            selected === rows[0]
          ) {
            turn.current?.(page.offset - windowSize, true);
            return;
          }
          const next =
            rows[
              Math.min(
                rows.length - 1,
                Math.max(
                  0,
                  (index < 0 ? 0 : index) + (e.key === "ArrowDown" ? 1 : -1),
                ),
              )
            ];
          if (next) choose(next);
        }
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-3 text-ui-sm">
        <h2 className="shrink-0 font-medium">在文件中查找</h2>
        <span
          data-hint={grant.root}
          className="min-w-0 flex-1 truncate text-center text-ink-subtle"
        >
          {basename(grant.root)} / 当前工作区
        </span>
        <IconButton aria-label="关闭" onClick={close}>
          <XIcon className="ui-icon-14" />
        </IconButton>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2">
        <div role="search" aria-label="搜索内容与匹配方式"
          className={`${fieldSurfaceClass} relative flex min-w-0 flex-1 items-center gap-0.5 pr-1 focus-within:border-focus-ring`}>
          <SearchIcon className="ui-icon-14 pointer-events-none absolute left-2.5 text-ink-mute" />
          <textarea
            ref={input}
            aria-label="搜索内容"
            aria-controls="text-results"
            aria-activedescendant={selected ? "text-current" : undefined}
            rows={queryRows}
            wrap="off"
            spellCheck={false}
            className="min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 pl-8 pr-1 text-ui-sm outline-none placeholder:text-ink-ghost"
            value={query}
            onChange={(event) => change({ query: event.target.value })}
            placeholder={form.regex ? "输入单行正则表达式" : "输入搜索文本"}
          />
          {query && (
            <IconButton iconSize="compact" appearance="toolbar" aria-label="清空搜索内容"
              onClick={() => { change({ query: "" }); input.current?.focus(); }}>
              <XIcon className="ui-icon-14" />
            </IconButton>
          )}
          {switches.map(([key, caption, label]) => (
            <IconButton
              key={key}
              appearance="toolbar"
              iconSize="compact"
              aria-label={label}
              aria-pressed={form[key]}
              className="flex shrink-0 items-center justify-center rounded-control font-mono text-ui-sm text-ink-subtle hover:bg-hover aria-pressed:bg-(--color-selected) aria-pressed:text-ink"
              onClick={() => change({ [key]: !form[key] })}
            >
              <span className={key === "wholeWord" ? "underline underline-offset-2" : undefined}>{caption}</span>
            </IconButton>
          ))}
        </div>
        <IconButton
          aria-label="筛选目录"
          title="筛选目录"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ListFilterIcon className="ui-icon-16" />
        </IconButton>
      </div>
      {!expanded &&
        (form.extensions ||
          form.folder ||
          form.exclude ||
          form.includeMask ||
          form.excludeMask) && (
          <div className="truncate border-b border-line px-3 py-1 text-ui-sm text-ink-subtle">
            {form.extensions && "文件类型 " + form.extensions}{" "}
            {form.folder && "目录 " + form.folder}{" "}
            {form.exclude && "排除 " + form.exclude}{" "}
            {form.includeMask && "包含文件 " + form.includeMask}{" "}
            {form.excludeMask && "排除文件 " + form.excludeMask}
          </div>
        )}
      {expanded && (
        <div className="grid grid-cols-2 gap-2 border-b border-line px-3 py-2 sm:grid-cols-5">
          <PageFilterSearch
            label="文件类型"
            className="min-w-0"
            placeholder="*.java, *.ts"
            value={form.extensions}
            onChange={(extensions) => change({ extensions })}
          />
          <PageFilterSearch
            label="相对目录"
            className="flex-1"
            placeholder="目录 src"
            value={form.folder}
            onChange={(folder) => change({ folder })}
          />
          <PageFilterSearch
            label="排除目录"
            className="flex-1"
            placeholder="排除 src/test"
            value={form.exclude}
            onChange={(exclude) => change({ exclude })}
          />
          <PageFilterSearch
            className="min-w-0"
            label="包含文件掩码"
            placeholder="包含 **/Api*.java"
            value={form.includeMask}
            onChange={(includeMask) => change({ includeMask })}
          />
          <PageFilterSearch
            className="min-w-0"
            label="排除文件掩码"
            placeholder="排除 *.test.ts,*.d.ts"
            value={form.excludeMask}
            onChange={(excludeMask) => change({ excludeMask })}
          />
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-rows-2 sm:grid-cols-[34%_minmax(0,1fr)] sm:grid-rows-1">
        <div
          ref={list}
          id="text-results"
          role="listbox"
          aria-label="匹配行"
          onScroll={(e) => {
            scroll.current = e.currentTarget.scrollTop;
            const memory = saved.get(grant);
            if (memory) memory.scroll = scroll.current;
          }}
          className="selection-popup min-h-0 overflow-auto border-b border-line p-2 sm:border-r sm:border-b-0"
        >
          {!rows.length && (
            <p className="p-3 text-ui-sm text-ink-subtle">{status}</p>
          )}
          {Array.from(groups, ([path, hits]) => {
            const file = relative(grant, path);
            return (
              <section
                key={path}
                role="group"
                aria-label={file}
                className="mb-1"
              >
                <div
                  data-hint={file}
                  className="flex items-center gap-1.5 px-2 py-1 text-ui-sm"
                >
                  <FileDisplayIcon
                    name={resolveIconName(path)}
                    className="ui-icon-14 shrink-0"
                  />
                  <span className="shrink-0 max-w-[70%] truncate">
                    {basename(file)}
                  </span>
                  <span className="truncate text-ui-sm text-ink-faint">
                    {file.slice(0, file.lastIndexOf("/") + 1)}
                  </span>
                </div>
                {hits.map((row) => (
                  <ActionButton
                    key={hitKey(row)}
                    role="option"
                    id={row === selected ? "text-current" : undefined}
                    aria-selected={row === selected}
                    tabIndex={-1}
                    tone="menu"
                    contentLayout="custom"
                    align="start"
                    title={file + ":" + row.line + ":" + row.column}
                    className={
                      "flex w-full items-center gap-2 " +
                      (row === selected ? rowSelectedClass : "")
                    }
                    onClick={() => choose(row)}
                    onDoubleClick={() => void open(row)}
                  >
                    <span className="shrink-0 font-mono text-ui-sm text-ink-faint">
                      {row.line}:{row.column}
                    {row.endLine !== undefined && row.endLine > row.line && `–${row.endLine}:${row.endColumn}`}
                    </span>
                    <span className="truncate text-ui-sm">
                      {row.dirty ? "未保存 · " : ""}
                      {snippet(row)}
                    </span>
                  </ActionButton>
                ))}
              </section>
            );
          })}
        </div>
        <div className="flex min-h-0 min-w-0 flex-col">
          {selected && preview?.row === selected && preview.target ? (
            <SearchContext target={preview.target} firstLine={preview.target.firstLine} />
          ) : (
            <p className="m-auto px-4 text-ui-sm text-ink-subtle">
              {!selected
                ? null
                : preview?.row === selected
                  ? selected.dirty
                    ? "未能核实草稿版本，仅显示匹配片段"
                    : "无法安全预览该位置，请重新搜索"
                  : "正在读取上下文…"}
            </p>
          )}
        </div>
      </div>
      <footer className="flex min-h-8 shrink-0 items-center justify-between gap-2 border-t border-line px-3 text-ui-sm text-ink-subtle">
        <span role="status" className="min-w-0 truncate">
          {page && (page.offset > 0 || page.more) ? "本页 " : ""}
          {groups.size} 个文件 ·{" "}
          {
            new Set(rows.map((row) => JSON.stringify([row.path, row.line])))
              .size
          }{" "}
          {rows.some((row) => row.endLine && row.endLine > row.line) ? "起始行" : "行"} · {rows.length} 处 {status}
        </span>
        {page && (page.offset > 0 || page.more) && (
          <div className="flex shrink-0 items-center gap-1">
            <ActionButton
              tone="menu"
              disabled={!page.done || !page.offset}
              onClick={() => turn.current?.(page.offset - windowSize)}
            >
              上一页
            </ActionButton>
            <span>第 {page.offset / windowSize + 1} 页</span>
            <ActionButton
              tone="menu"
              disabled={!page.done || !page.more}
              onClick={() => turn.current?.(page.offset + windowSize)}
            >
              下一页
            </ActionButton>
          </div>
        )}
        {draft &&
          selected &&
          (!selected.dirty ||
            (preview?.row === selected && preview.target)) && (
            <ActionButton
              tone="menu"
              disabled={opening}
              onClick={() => void open(selected, true)}
            >
              ＋ 加入当前会话
            </ActionButton>
          )}
      </footer>
    </ModalShell>
  );
}
