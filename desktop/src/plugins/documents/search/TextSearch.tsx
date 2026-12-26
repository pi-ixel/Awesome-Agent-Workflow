import { projectFind } from "./projectFind.ts";
import { useDraftContext } from "../codeNavigation/draftContext.ts";
import { SearchContext } from "./SearchContext.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { insidePath } from "../../../shared/panelPaths.ts";
import {
  ActionButton,
  rowSelectedClass,
} from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { ListFilterIcon, XIcon } from "../../../shared/ui/icons.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { watchScope } from "../codeNavigation/watch.ts";
import type { DocumentNavigation, DocumentsService } from "../service.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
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
  items: Hit[];
  done: boolean;
  partial: boolean;
  emptySkipped?: boolean;
};
type Props = {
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
  { form: Form; key?: string; scroll: number; expanded: boolean }
>();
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
  ["wholeWord", "W", "全字匹配"],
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
      <mark>{row.matched}</mark>
      {row.snippet.slice(i + row.matched.length)}
    </>
  );
}
const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const relative = (grant: Grant, path: string) =>
  path.slice(grant.root.length + 1).replaceAll("\\", "/");

export function TextSearch({
  grant,
  root,
  documents,
  navigation,
  current,
  close,
}: Props) {
  const [initial] = useState(() => saved.get(grant));
  const [form, setForm] = useState(initial?.form ?? empty);
  const [expanded, expand] = useState(initial?.expanded ?? false);
  const [wanted, select] = useState(initial?.key);
  const [page, show] = useState<Page>();
  const [notice, report] = useState("");
  const [watching, ready] = useState(false);
  const [version, bump] = useState(0);
  const [preview, display] = useState<{
    row: Hit;
    target: DefinitionTarget | null;
  }>();
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const restore = useRef(initial?.scroll);
  const scroll = useRef(initial?.scroll ?? 0);
  const revision = useRef(0);
  const request = useRef(0);
  const [opening, setOpening] = useState(false);
  const groups = useMemo(() => groupHits(page?.items ?? []), [page]);
  const rows = useMemo(() => Array.from(groups.values()).flat(), [groups]);
  const index = rows.findIndex((row) => hitKey(row) === wanted);
  const selected = rows[index] ?? (!wanted || page?.done ? rows[0] : undefined);
  const query = form.query;
  const valid = () => grant.current() && current() && documents.isActive();
  const invalidate = () => {
    revision.current++;
    request.current++;
    show(undefined);
    display(undefined);
    report("");
    setOpening(false);
  };
  const change = (patch: Partial<Form>) => {
    invalidate();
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
    return () => {
      revision.current++;
      request.current++;
    };
  }, []);
  useLayoutEffect(() => {
    saved.set(grant, {
      form,
      key: selected ? hitKey(selected) : wanted,
      scroll: scroll.current,
      expanded,
    });
  }, [grant, form, selected, wanted, expanded]);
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
      stop?.();
    };
  }, [documents, grant]);
  useEffect(() => {
    if (!watching || !form.query) return;
    const id = crypto.randomUUID(),
      generation = revision.current;
    const started = performance.now();
    let live = true;
    const active = () => live && generation === revision.current && valid();
    const items: Hit[] = [];
    let timer = window.setTimeout(() => void read(true), 150);
    async function read(first: boolean) {
      if (!active()) return;
      try {
        const result = await grant.textPage(id, first ? form : undefined);
        if (!active()) return;
        const accepted = result.items.filter((row) =>
          insidePath(grant.root, row.path),
        );
        if (!items.length && accepted.length)
          performance.measure("search.text.first", { start: started });
        items.push(...accepted);
        show({
          id,
          items: [...items],
          done: result.done,
          partial: result.partial,
          emptySkipped: result.emptySkipped,
        });
        if (!result.done) timer = window.setTimeout(() => void read(false), 12);
      } catch (error) {
        if (active()) {
          grant.textClose(id);
          invalidate();
          const message =
            error instanceof Error ? error.message : String(error);
          report(
            /^(正则表达式|文件掩码|仅支持单行文本|仅支持项目相对目录)/.test(
              message,
            )
              ? message
              : "搜索未完成，请检查范围或重新搜索",
          );
        }
      }
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
      grant.textClose(id);
    };
  }, [watching, grant, form, version]);
  const id = page?.id;
  useEffect(() => {
    if (!selected || !id || selected.dirty) return;
    const generation = revision.current;
    let live = true;
    const active = () => live && generation === revision.current && valid();
    const timer = window.setTimeout(() => {
      void readHit(documents, grant, id, selected, query, active)
        .catch(() => null)
        .then((target) => {
          if (active()) display({ row: selected, target });
        });
    }, 45);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id, documents, grant, selected, query]);
  const draft = useDraftContext(root);
  async function open(row: Hit, adding = false) {
    const append = adding ? draft?.() : undefined;
    if (adding && !append) return;
    if (
      !id ||
      !valid() ||
      opening ||
      row.dirty ||
      !insidePath(grant.root, row.path)
    )
      return;
    if (row !== selected) choose(row);
    const ticket = ++request.current;
    const active = () => ticket === request.current && valid();
    setOpening(true);
    try {
      const target =
        preview?.row === row
          ? preview.target
          : await readHit(documents, grant, id, row, query, active);
      if (!active()) return;
      if (!target || !(await grant.textConfirm(id, row))) {
        if (active()) report("无法核实匹配位置，请重新搜索");
        return;
      }
      if (!active()) return;
      if (append) {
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
          revealLocation(grant, target);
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
            ? "部分结果 · 存在跳过项或达到 500 行、1500 处或 1 MiB 结果上限"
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
        if (projectFind(e.nativeEvent) && valid()) {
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
          e.shiftKey
        )
          return;
        if (e.ctrlKey) {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            if (selected) void open(selected, true);
          }
          return;
        }
        if (
          e.key === "Enter" &&
          !(
            e.target instanceof Element &&
            e.target.closest("button:not([role=option])")
          )
        ) {
          e.preventDefault();
          if (selected) void open(selected);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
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
        <PageFilterSearch
          label="搜索内容"
          className="min-w-0 flex-1"
          inputProps={{
            ref: input,
            "aria-controls": "text-results",
            "aria-activedescendant": selected ? "text-current" : undefined,
          }}
          value={query}
          onChange={(query) => change({ query })}
          placeholder={form.regex ? "输入单行正则表达式" : "输入搜索文本"}
        />
        <div className="flex shrink-0 items-center gap-0.5">
          {switches.map(([key, caption, label]) => (
            <ActionButton
              key={key}
              tone="menu"
              title={label}
              aria-label={label}
              aria-pressed={form[key]}
              className="font-mono aria-pressed:bg-(--color-selected) aria-pressed:text-ink"
              onClick={() => change({ [key]: !form[key] })}
            >
              {caption}
            </ActionButton>
          ))}
        </div>
        <PageFilterSearch
          label="文件类型"
          className="w-20 sm:w-32"
          placeholder="*.java, *.ts"
          value={form.extensions}
          onChange={(extensions) => change({ extensions })}
        />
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
        (form.folder ||
          form.exclude ||
          form.includeMask ||
          form.excludeMask) && (
          <div className="truncate border-b border-line px-3 py-1 text-ui-sm text-ink-subtle">
            {form.folder && "目录 " + form.folder}{" "}
            {form.exclude && "排除 " + form.exclude}{" "}
            {form.includeMask && "包含文件 " + form.includeMask}{" "}
            {form.excludeMask && "排除文件 " + form.excludeMask}
          </div>
        )}
      {expanded && (
        <div className="grid grid-cols-2 gap-2 border-b border-line px-3 py-2 sm:grid-cols-4">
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
          {selected && (
            <div className="truncate border-b border-line px-3 py-2 text-ui-sm text-ink-subtle">
              {relative(grant, selected.path)} · {selected.line}:
              {selected.column}
            </div>
          )}
          {selected && preview?.row === selected && preview.target ? (
            <SearchContext target={preview.target} />
          ) : (
            <p className="m-auto px-4 text-ui-sm text-ink-subtle">
              {!selected
                ? "选择匹配行查看上下文"
                : selected.dirty
                  ? "未保存内容仅显示匹配片段"
                  : preview?.row === selected
                    ? "无法安全预览该位置，请重新搜索"
                    : "正在读取上下文…"}
            </p>
          )}
        </div>
      </div>
      <footer className="flex min-h-8 shrink-0 items-center justify-between gap-2 border-t border-line px-3 text-ui-sm text-ink-subtle">
        <span role="status">
          {groups.size} 个文件 ·{" "}
          {
            new Set(rows.map((row) => JSON.stringify([row.path, row.line])))
              .size
          }{" "}
          行 · {rows.length} 处 {status}
        </span>
        {draft && selected && !selected.dirty && (
          <ActionButton
            tone="menu"
            disabled={opening}
            onClick={() => void open(selected, true)}
          >
            ＋ 加入当前会话 · Ctrl+Enter
          </ActionButton>
        )}
        <span className="hidden shrink-0 sm:inline">
          ↑ ↓ 选择 Enter 打开 Esc 关闭
        </span>
      </footer>
    </ModalShell>
  );
}
