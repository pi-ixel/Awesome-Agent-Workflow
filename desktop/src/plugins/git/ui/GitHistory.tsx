import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { EllipsisIcon } from "../../../shared/ui/icons.tsx";
import { useState, useEffect, useRef, useMemo } from "react";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { BranchList } from "./GitEntry.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type {
  GitHistoryQuery,
  GitInspect,
  GitHistoryPage,
} from "../../host/types.ts";
import type { ProjectGitQuery } from "../types.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";

type Row = GitHistoryPage["rows"][number];
function graph(rows: Row[]) {
  const visible = new Set(rows.map((r) => r.hash));
  const lanes: string[] = [];
  return rows.map((row) => {
    let col = lanes.indexOf(row.hash);
    if (col < 0) {
      col = lanes.length;
      lanes.push(row.hash);
    }
    const before = lanes.slice();
    lanes.splice(col, 1);
    const parents = row.parents.filter((p) => visible.has(p));
    const destinations: number[] = [];
    for (const parent of parents) {
      if (!lanes.includes(parent))
        lanes.splice(col + destinations.length, 0, parent);
      destinations.push(lanes.indexOf(parent));
    }
    const edges = before.flatMap((h, i) =>
      i === col
        ? parents.map((p) => [i, lanes.indexOf(p)] as const)
        : [[i, lanes.indexOf(h)] as const],
    );
    return { col, edges, width: Math.max(before.length, lanes.length) };
  });
}
const x = (i: number) => 8 + i * 12;
function blameRows(raw: string) {
  const rows: { id: string; author: string; text: string }[] = [];
  let id = "",
    author = "";
  for (const line of raw.split("\n")) {
    if (/^[a-f0-9]{40,64} \d+ \d+/.test(line)) id = line.split(" ")[0]!;
    else if (line.startsWith("author ")) author = line.slice(7);
    else if (line.startsWith("\t"))
      rows.push({ id, author, text: line.slice(1) });
  }
  return rows;
}
export function GitHistory({
  query,
  revision,
  file,
  blame,
}: {
  file?: string;
  blame?: boolean;
  query: ProjectGitQuery;
  revision: unknown;
}) {
  const [height, resize] = useState(760);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(48);
  const [width, setWidth] = useState(0);
  const { menu, open, dismiss } = useMenuController();
  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setWidth(entry.contentRect.width);
        setSize(
          Math.max(
            44,
            Math.ceil(parseFloat(getComputedStyle(el).fontSize) * 3.5),
          ),
        );
        resize(entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const initialBlame = useRef(blame);
  const [page, setPage] = useState<GitHistoryPage>();
  const [draft, setDraft] = useState<GitHistoryQuery>(
    file ? { path: file, branch: blame ? "HEAD" : "" } : {},
  );
  const [filters, filter] = useState<GitHistoryQuery>(
    file ? { path: file, branch: blame ? "HEAD" : "" } : {},
  );
  const [hash, setHash] = useState("");
  const [base, setBase] = useState("");
  const [request, setRequest] = useState<GitInspect>();
  function inspect(next?: GitInspect) {
    show("");
    fail("");
    setRequest(next);
  }
  function select(value: string) {
    setHash(value);
    inspect({ kind: "detail", hash: value });
  }
  function search(next: GitHistoryQuery) {
    initialBlame.current = false;
    setDraft(next);
    filter({ ...next });
    advance(0);
    setPage(undefined);
    scroll(0);
    setBase("");
    setHash("");
    inspect(undefined);
    fail("");
    if (list.current) list.current.scrollTop = 0;
  }
  const [detail, show] = useState("");
  const [error, fail] = useState("");
  const [offset, advance] = useState(0);
  const [top, scroll] = useState(0);

  const list = useRef<HTMLDivElement>(null);
  const [seenRevision, setSeenRevision] = useState(revision);
  if (seenRevision !== revision) {
    setSeenRevision(revision);
    setPage(undefined);
    advance(0);
    scroll(0);
  }
  const layout = useMemo(() => graph(page?.rows ?? []), [page]);
  useEffect(() => {
    let live = true;
    void query.history?.({ ...filters, offset }).then(
      (p) => {
        if (live && initialBlame.current && file && p.rows[0]) {
          initialBlame.current = false;
          setHash(p.rows[0].hash);
          setRequest({ kind: "blame", path: file, hash: p.rows[0].hash });
        }
        if (live)
          setPage((prev) =>
            offset && prev
              ? {
                  rows: prev.rows.slice(0, offset).concat(p.rows),
                  more: p.more,
                }
              : p,
          );
      },
      (e) => {
        if (live) fail(String(e));
      },
    );
    return () => {
      live = false;
    };
  }, [query, revision, offset, filters, file]);
  useEffect(() => {
    let live = true;
    if (request)
      void query.inspect?.(request).then(
        (v) => {
          if (live) show(v);
        },
        (e) => {
          if (live) fail(String(e));
        },
      );
    return () => {
      live = false;
    };
  }, [query, request]);
  const first = Math.max(0, Math.floor(top / size) - 6);
  const count = Math.ceil(height / size) + 14;
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col">
      {menu && <ContextMenu {...menu} onDismiss={dismiss} />}
      <div className="flex flex-wrap items-center gap-1 border-b border-line p-2">
        {(
          [
            ["search", "提交信息"],
            ["path", "文件路径"],
            ["author", "作者"],
            ["since", "起始日期"],
            ["branch", "分支或提交 Hash"],
          ] as const
        ).map(([k, label]) => (
          <PageFilterSearch
            className="min-w-0 flex-1 basis-32"
            key={k}
            label={label}
            placeholder={label}
            value={draft[k] ?? ""}
            onChange={(v) => setDraft({ ...draft, [k]: v })}
          />
        ))}
        <ActionButton tone="secondary" onClick={() => search(draft)}>
          查询
        </ActionButton>
        <ActionButton tone="ghost" onClick={() => search({})}>
          清除
        </ActionButton>
      </div>
      {error && <p role="alert">{error}</p>}
      {page && !page.rows.length && !error && (
        <p className="p-3 text-ink-faint">没有匹配的提交</p>
      )}
      <div className={"flex min-h-0 flex-1 " + (width < 680 ? "flex-col" : "")}>
        {width >= 960 && (
          <>
            <aside
              aria-label="历史分支导航"
              style={{ width: "var(--git-history-left,200px)" }}
              className="shrink-0 overflow-auto border-r border-line p-2"
            >
              <NavigationRow onClick={() => search({ ...draft, branch: "" })}>
                全部分支
              </NavigationRow>
              <BranchList
                query={query}
                choose={(branch) => search({ ...draft, branch })}
              />
            </aside>
            <ColumnResizer
              label="调整历史分支栏"
              rootRef={root}
              cssVarName="--git-history-left"
              minPx={145}
              maxPx={280}
              defaultWidthPx={200}
              growDirection="end"
            />
          </>
        )}
        <div
          ref={list}
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          aria-label="提交记录列表"
          onScroll={(e) => {
            const el = e.currentTarget;
            scroll(el.scrollTop);
            resize(el.clientHeight);
            if (
              page?.more &&
              el.scrollTop + el.clientHeight >= el.scrollHeight - 120
            )
              advance(page.rows.length);
          }}
        >
          <div
            className="relative"
            style={{ height: (page?.rows.length ?? 0) * size }}
          >
            {page?.rows.slice(first, first + count).map((row, i) => {
              const node = layout[first + i]!;
              const showMenu = (e: React.MouseEvent<HTMLElement>) => {
                e.preventDefault();
                select(row.hash);
                open(
                  row.hash,
                  "提交操作",
                  [
                    {
                      id: "copy",
                      label: "复制 Hash",
                      onSelect: () =>
                        void navigator.clipboard
                          .writeText(row.hash)
                          .catch((e) => fail(String(e))),
                    },
                    {
                      id: "base",
                      label: "设为比较起点",
                      onSelect: () => setBase(row.hash),
                    },
                    {
                      id: "diff",
                      label: "与工作区比较",
                      onSelect: () =>
                        inspect({
                          kind: "compare",
                          base: row.hash,
                          target: null,
                          path: filters.path ?? "",
                        }),
                    },
                  ],
                  { trigger: e.currentTarget },
                );
              };
              return (
                <div
                  key={row.hash}
                  className="absolute flex w-full items-center"
                  style={{ top: (first + i) * size }}
                >
                  <NavigationRow
                    aria-current={hash === row.hash}
                    className="flex-1"
                    style={{
                      minHeight: size,
                      paddingBlock: 0,
                    }}
                    onContextMenu={showMenu}
                    onClick={() => select(row.hash)}
                  >
                    <svg
                      className="shrink-0 text-info-ink"
                      viewBox={`0 0 ${x(node.width)} 40`}
                      preserveAspectRatio="none"
                      width={x(node.width)}
                      height={size}
                      aria-label={
                        row.parents.length > 1 ? "合并提交" : "提交节点"
                      }
                    >
                      {node.edges.map(([from, to], k) => (
                        <path
                          key={k}
                          d={`M${x(from)} 0V20 Q${x(from)} 30 ${x(to)} 40`}
                          fill="none"
                          stroke="currentColor"
                          className={from % 2 ? "text-accent-ink" : ""}
                        />
                      ))}
                      <circle
                        cx={x(node.col)}
                        cy="20"
                        r={row.parents.length > 1 ? 5 : 3}
                        fill="currentColor"
                      />
                    </svg>
                    <span className="min-w-0 flex-1 truncate">
                      <span>{row.subject}</span>
                      <span className="block truncate text-ink-faint">
                        {row.refs} {row.author} ·{" "}
                        {new Date(row.time * 1000).toLocaleDateString()}
                      </span>
                    </span>
                    <code>{row.hash.slice(0, 8)}</code>
                  </NavigationRow>
                  <IconButton aria-label="更多提交操作" onClick={showMenu}>
                    <EllipsisIcon className="ui-icon-16" />
                  </IconButton>
                </div>
              );
            })}
          </div>
        </div>
        {width >= 680 && hash && (
          <ColumnResizer
            label="调整历史详情栏"
            rootRef={root}
            cssVarName="--git-history-right"
            minPx={210}
            maxPx={380}
            defaultWidthPx={290}
            growDirection="start"
          />
        )}
        {hash && (
          <aside
            aria-label="提交详情"
            style={
              width >= 680
                ? { width: "var(--git-history-right,290px)" }
                : undefined
            }
            className={
              "overflow-auto border-line p-3 " +
              (width < 680 ? "max-h-[45%] border-t" : "shrink-0 border-l")
            }
          >
            <div className="flex flex-wrap items-center gap-1">
              <code>{hash.slice(0, 8)}</code>
              <ActionButton tone="ghost" onClick={() => select(hash)}>
                详情
              </ActionButton>
              {filters.path && (
                <ActionButton
                  tone="ghost"
                  onClick={() =>
                    inspect({ kind: "blame", hash, path: filters.path! })
                  }
                >
                  逐行追溯
                </ActionButton>
              )}
              <ActionButton tone="ghost" onClick={() => setBase(hash)}>
                设为比较起点
              </ActionButton>
              {base && base !== hash && (
                <>
                  <code>
                    {base.slice(0, 8)} → {hash.slice(0, 8)}
                  </code>
                  <ActionButton
                    tone="secondary"
                    onClick={() =>
                      inspect({
                        kind: "compare",
                        base,
                        target: hash,
                        path: filters.path ?? "",
                      })
                    }
                  >
                    比较到此提交
                  </ActionButton>
                </>
              )}
              <ActionButton
                tone="ghost"
                onClick={() =>
                  inspect({
                    kind: "compare",
                    base: hash,
                    target: null,
                    path: filters.path ?? "",
                  })
                }
              >
                与工作区比较
              </ActionButton>
            </div>
            {request?.kind === "blame" ? (
              blameRows(detail).map(({ id, author, text }, i) => (
                <NavigationRow key={i} onClick={() => select(id)}>
                  <code>
                    {i + 1} {id.slice(0, 8)} {author}
                  </code>
                  <span className="truncate">{text}</span>
                </NavigationRow>
              ))
            ) : (
              <pre className="whitespace-pre-wrap break-all">{detail}</pre>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
