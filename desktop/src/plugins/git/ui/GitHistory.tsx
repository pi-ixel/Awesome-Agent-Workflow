import { branchRef } from "./useBranches.ts";
import { blameRows } from "../repository/blame.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  EllipsisIcon,
  CloudIcon,
  GitBranchIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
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
import type { HistoryCommand, ProjectGitQuery } from "../types.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";

import { diffAppearance } from "../../../shared/ui/diffStyles.ts";
import {
  commitDetail,
  commitTime,
  decorations,
  type HistoryRow,
} from "../review/historyPresentation.ts";

const colors = [
  "text-accent-ink-strong",
  "text-code-title",
  "text-code-name",
  "text-code-builtin",
  "text-code-keyword",
  "text-code-constant",
];
export function GitHistory({
  query,
  revision,
  file,
  initialBranch,
  blame,
  commit,
  onCommand,
}: {
  file?: string;
  initialBranch?: string;
  blame?: boolean;
  commit?: string;
  onCommand?: (command: HistoryCommand) => void;
  query: ProjectGitQuery;
  revision: unknown;
}) {
  const [height, resize] = useState(760);
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(48);
  const [advanced, toggle] = useState(false);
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
            Math.round((parseFloat(getComputedStyle(el).fontSize) * 48) / 14),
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
    file
      ? { path: file, branch: blame ? "HEAD" : "" }
      : initialBranch
        ? { branch: initialBranch }
        : {},
  );
  const [filters, filter] = useState<GitHistoryQuery>(
    file
      ? { path: file, branch: blame ? "HEAD" : "" }
      : initialBranch
        ? { branch: initialBranch }
        : {},
  );
  const [chosen, setHash] = useState(commit);
  const [branches, setBranches] = useState(false);
  const sideBySide = width >= 760;
  const hash = chosen ?? (sideBySide ? page?.rows[0]?.hash : undefined);
  const [fileLimit, setFileLimit] = useState(100);
  const [base, setBase] = useState("");
  const [request, setRequest] = useState<GitInspect | undefined>(
    commit ? { kind: "detail", hash: commit } : undefined,
  );
  const current = useMemo<GitInspect | undefined>(
    () => request ?? (hash ? { kind: "detail", hash } : undefined),
    [request, hash],
  );
  function inspect(next?: GitInspect) {
    setBranches(false);
    setFileLimit(100);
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
    loaded.current = 0;
    scroll(0);
    setBase("");
    setHash(undefined);
    inspect(undefined);
    fail("");
    if (list.current) list.current.scrollTop = 0;
  }
  const [result, show] = useState<{ request: GitInspect; text: string }>();
  const detail = result && result.request === current ? result.text : "";
  const parsed = useMemo(
    () => (current?.kind === "detail" ? commitDetail(detail) : undefined),
    [current, detail],
  );
  const [error, fail] = useState("");
  const [offset, advance] = useState(0);
  const [top, scroll] = useState(0);

  const list = useRef<HTMLDivElement>(null);
  const loaded = useRef(0);
  const publishedRevision = useRef(revision);
  const [seenRevision, setSeenRevision] = useState(revision);
  if (seenRevision !== revision) {
    setSeenRevision(revision);
    advance(0);
  }
  const continuation = useRef<GitHistoryPage["lanes"]>(undefined);
  const [historyError, setHistoryError] = useState("");
  useEffect(() => {
    let live = true;
    const history = query.history;
    if (!history) return;
    const read = async () => {
      // Keep the visible generation mounted. Rebuild pages with fresh topology
      // continuations and publish together so old and new lanes never mix.
      const count = offset ? 0 : loaded.current;
      let lanes = offset ? continuation.current : undefined;
      const rows: GitHistoryPage["rows"] = [];
      let more = false;
      do {
        const p = await history({
          ...filters,
          offset: offset + rows.length,
          ...(lanes ? { lanes } : {}),
        });
        if (!live) return;
        rows.push(...p.rows);
        lanes = p.lanes;
        more = p.more;
        if (!p.rows.length) break;
      } while (more && rows.length < count);
      if (initialBlame.current && file && rows[0]) {
        initialBlame.current = false;
        setHash(rows[0].hash);
        setRequest({ kind: "blame", path: file, hash: rows[0].hash });
      }
      loaded.current = offset + rows.length;
      publishedRevision.current = revision;
      setHistoryError("");
      setPage((prev) => ({
        rows: offset && prev ? prev.rows.slice(0, offset).concat(rows) : rows,
        more,
        lanes,
      }));
    };
    void read().catch((e: unknown) => {
      if (live && !(e instanceof DOMException && e.name === "AbortError"))
        setHistoryError(String(e));
    });
    return () => {
      live = false;
    };
  }, [query, revision, offset, filters, file]);
  useEffect(() => {
    let live = true;
    if (current)
      void query.inspect?.(current).then(
        (v) => {
          if (live) show({ request: current, text: v });
        },
        (e) => {
          if (live) fail(String(e));
        },
      );
    return () => {
      live = false;
    };
  }, [query, current]);
  function showMenu(e: React.MouseEvent<HTMLElement>, value: string) {
    e.preventDefault();
    if (value !== hash || branches) select(value);
    open(
      value,
      "提交操作",
      [
        {
          id: "copy",
          label: "复制 Hash",
          onSelect: () =>
            void navigator.clipboard
              .writeText(value)
              .catch((e) => fail(String(e))),
        },
        {
          id: "base",
          label: "设为比较起点",
          onSelect: () => setBase(value),
        },
        {
          id: "diff",
          label: "与工作区比较",
          onSelect: () =>
            inspect({
              kind: "compare",
              base: value,
              target: null,
              path: filters.path ?? "",
            }),
        },
        ...(onCommand
          ? [
              ...(
                [
                  ["branch", "新建分支…"],
                  ["tag", "创建标签…"],
                  ["worktree", "创建工作树…"],
                ] as const
              ).map(([mode, label]) => ({
                id: mode,
                label,
                onSelect: () => onCommand({ mode, target: value }),
              })),
              { type: "separator" as const },
            ]
          : []),
        ...(onCommand
          ? (
              [
                ["detach", "检出提交（分离 HEAD）…"],
                ["rebase", "变基到此提交…"],
                ["cherry-pick", "拣选到当前分支"],
                ["revert", "撤销此提交"],
                ["reset", "回退到此提交…"],
              ] as const
            ).map(([mode, label]) => ({
              id: mode,
              label,
              onSelect: () => onCommand({ mode, target: value }),
            }))
          : []),
      ],
      { trigger: e.currentTarget },
    );
  }

  const graphWidth = useMemo(
    () =>
      page?.rows.reduce((n, row) => Math.max(n, row.graph?.width ?? 1), 1) ?? 1,
    [page],
  );
  // One scale for every row, including virtualized and paginated lanes.
  // Leave room for the widest resizable sidebar and the row menu.
  const available = width - (sideBySide && (branches || hash) ? 384 : 0) - 48;
  const step = Math.min(
    23,
    Math.max(1, available * 0.32 - 24) / Math.max(1, graphWidth - 1),
  );
  const x = (i: number) => 12 + i * step;
  const graphSize = x(graphWidth - 1) + 12;
  const origin = page?.rows[0]?.graph?.color ?? 0;
  const tint = (color: number) =>
    colors[(color - origin + colors.length) % colors.length];
  const selected = useMemo(
    () => page?.rows.find((row) => row.hash === hash),
    [page, hash],
  );
  const mid = size / 2;
  const first = Math.max(0, Math.floor(top / size) - 6);
  const count = Math.ceil(height / size) + 14;
  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col text-ui-base">
      {menu && <ContextMenu {...menu} onDismiss={dismiss} />}
      <div
        className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1.5"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.nativeEvent.isComposing &&
            e.target instanceof HTMLInputElement
          )
            search(draft);
        }}
      >
        {(
          [
            ["search", "提交信息"],
            ["path", "文件路径"],
            ["author", "作者"],
            ["since", "起始日期"],
            ["branch", "分支或提交 Hash"],
          ] as const
        )
          .filter(([k]) => advanced || k === "search")
          .map(([k, label]) => (
            <PageFilterSearch
              compact
              className="min-w-0 flex-1 basis-32 max-w-72"
              key={k}
              label={label}
              placeholder={label}
              value={draft[k] ?? ""}
              onChange={(v) => setDraft({ ...draft, [k]: v })}
            />
          ))}
        <ActionButton
          size="compact"
          tone="ghost"
          aria-expanded={advanced}
          onClick={() => toggle(!advanced)}
        >
          {advanced ? "收起筛选" : "高级筛选"}
          {!advanced &&
          Object.entries(filters).some(([key, v]) => key !== "search" && v)
            ? " · 已应用"
            : ""}
        </ActionButton>
        <ActionButton size="compact" tone="ghost" onClick={() => search(draft)}>
          查询
        </ActionButton>
        <ActionButton size="compact" tone="ghost" onClick={() => search({})}>
          清除
        </ActionButton>
        {query.branches && (
          <ActionButton
            size="compact"
            tone="ghost"
            className="ml-auto max-w-44"
            labelOverflow="truncate"
            leadingIcon={
              filters.branch?.startsWith("refs/remotes/") ? (
                <CloudIcon className="ui-icon-14" />
              ) : (
                <GitBranchIcon className="ui-icon-14" />
              )
            }
            aria-label="筛选分支"
            aria-expanded={branches}
            onClick={() => setBranches(!branches)}
          >
            {filters.branch?.replace(/^refs\/(heads|remotes)\//, "") ||
              "全部分支"}
          </ActionButton>
        )}
      </div>
      {(error || historyError) && <p role="alert">{error || historyError}</p>}
      {page && !page.rows.length && !error && !historyError && (
        <p className="p-3 text-ink-faint">没有匹配的提交</p>
      )}
      <div className={"flex min-h-0 flex-1 " + (sideBySide ? "" : "flex-col")}>
        <div
          ref={list}
          className="@container/history min-h-0 min-w-0 flex-1 overflow-auto"
          aria-label="提交记录列表"
          onScroll={(e) => {
            const el = e.currentTarget;
            scroll(el.scrollTop);
            resize(el.clientHeight);
            if (
              publishedRevision.current === revision &&
              page?.more &&
              el.scrollTop + el.clientHeight >= el.scrollHeight - 120
            ) {
              continuation.current = page.lanes;
              advance(page.rows.length);
            }
          }}
        >
          <div
            className="relative"
            style={{ height: (page?.rows.length ?? 0) * size }}
          >
            {page?.rows.slice(first, first + count).map((row, i) => {
              const index = first + i;
              const node = row.graph ?? {
                edges: [],
                width: 1,
                col: 0,
                color: 0,
              };
              const previous = page.rows[index - 1]?.graph;
              const incoming = previous?.edges.some(
                ([, to]) => to === node.col,
              );
              const active = !branches && hash === row.hash;
              const refs = decorations(row.refs);
              return (
                <div
                  key={row.hash}
                  data-commit={row.hash}
                  className={
                    "absolute flex w-full items-center " +
                    (active ? "bg-info-bg" : "hover:bg-surface-hover")
                  }
                  style={{ top: index * size, height: size }}
                >
                  <NavigationRow
                    layout="compound"
                    aria-current={active}
                    className="h-full items-center gap-2 rounded-flat! pl-2 text-ui-caption"
                    onContextMenu={(e) => showMenu(e, row.hash)}
                    onClick={() => select(row.hash)}
                  >
                    <span
                      className="flex h-full shrink-0 items-center overflow-hidden"
                      style={{ width: graphSize, maxWidth: "32%" }}
                    >
                      <svg
                        className="shrink-0"
                        viewBox={`0 0 ${graphSize} ${size}`}
                        preserveAspectRatio="none"
                        width={graphSize}
                        height={size}
                        aria-label={
                          row.parents.length > 1 ? "合并提交" : "提交节点"
                        }
                      >
                        {incoming && (
                          <path
                            d={`M${x(node.col)} 0V${mid}`}
                            stroke="currentColor"
                            strokeWidth={1.8}
                            className={tint(node.color)}
                          />
                        )}
                        {node.edges.map(([from, to, color], k) => (
                          <path
                            key={k}
                            d={`M${x(from)} ${from === node.col ? mid : 0}V${mid} C${x(from)} ${mid * 1.5} ${x(to)} ${mid * 1.5} ${x(to)} ${size}`}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.8}
                            className={tint(
                              from === node.col && to < from
                                ? node.color
                                : color,
                            )}
                          />
                        ))}
                        <circle
                          className={tint(node.color)}
                          cx={x(node.col)}
                          cy={mid}
                          r={row.parents.length > 1 ? 5.5 : 4}
                          stroke="var(--color-base)"
                          strokeWidth={1.25}
                          fill="currentColor"
                        />
                      </svg>
                    </span>
                    <span className="flex h-full min-w-0 flex-1 items-center gap-2 border-b border-line/60">
                      {refs.length > 0 && (
                        <span
                          className="flex min-w-0 max-w-[35%] shrink-0 items-center gap-1"
                          data-hint={row.refs}
                        >
                          {refs.slice(0, 2).map(({ name, label, tag }, k) => (
                            <span
                              key={label}
                              data-ref={label}
                              className={
                                "truncate rounded-control px-1.5 py-0.5 text-ui-sm " +
                                (k ? "hidden @[640px]/history:inline " : "") +
                                (tag || node.color === origin
                                  ? "text-accent-ink " +
                                    (active ? "bg-base" : "bg-info-bg")
                                  : "bg-code-title/10 text-code-title")
                              }
                            >
                              {name}
                            </span>
                          ))}
                        </span>
                      )}
                      <span
                        className={
                          "min-w-0 flex-1 truncate " +
                          (active ? "font-medium text-accent-ink" : "")
                        }
                        data-hint={row.subject}
                        data-subject=""
                      >
                        {row.subject}
                      </span>
                      <span
                        className="hidden w-24 shrink-0 truncate text-right text-ui-sm text-ink-mute @[490px]/history:block"
                        data-hint={row.author}
                        data-author=""
                      >
                        {row.author}
                      </span>
                      <time
                        className="hidden w-14 shrink-0 text-right text-ui-sm text-ink-mute tabular-nums @[350px]/history:block"
                        data-hint={new Date(row.time * 1000).toLocaleString()}
                      >
                        {commitTime(row.time)}
                      </time>
                      <code
                        className="shrink-0 text-ui-sm text-ink-mute"
                        data-hint={row.hash}
                      >
                        {row.hash.slice(0, 7)}
                      </code>
                    </span>
                  </NavigationRow>
                  <div className="flex h-full items-center border-b border-line/60 px-1">
                    <IconButton
                      aria-label="更多提交操作"
                      onClick={(e) => showMenu(e, row.hash)}
                    >
                      <EllipsisIcon className="ui-icon-16" />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {sideBySide && (branches || hash) && (
          <ColumnResizer
            key={branches ? "branch-resizer" : "detail-resizer"}
            label={branches ? "调整历史分支栏" : "调整历史详情栏"}
            rootRef={root}
            cssVarName={
              branches ? "--git-history-branches" : "--git-history-right"
            }
            minPx={210}
            maxPx={380}
            defaultWidthPx={260}
            growDirection="start"
          />
        )}
        {(branches || hash) && (
          <aside
            key={branches ? "branches" : hash}
            aria-label={branches ? "历史分支导航" : "提交详情"}
            style={
              sideBySide
                ? {
                    width: branches
                      ? "var(--git-history-branches,260px)"
                      : "var(--git-history-right,260px)",
                  }
                : undefined
            }
            className={
              "overflow-auto border-line text-ui-sm " +
              (sideBySide ? "shrink-0 border-l" : "max-h-[45%] border-t")
            }
          >
            {branches ? (
              <div className="p-2">
                <div className="flex items-center">
                  <NavigationRow
                    onClick={() => search({ ...draft, branch: "" })}
                  >
                    全部分支
                  </NavigationRow>
                  <IconButton
                    aria-label="关闭分支筛选"
                    onClick={() => setBranches(false)}
                  >
                    <XIcon className="ui-icon-14" />
                  </IconButton>
                </div>
                <BranchList
                  query={query}
                  revision={revision}
                  choose={(name, source) =>
                    search({
                      ...draft,
                      branch: branchRef({ name, remote: source === "remote" }),
                    })
                  }
                />
              </div>
            ) : (
              hash && (
                <div className="px-4 py-3">
                  <div className="mb-2 flex items-center gap-2 text-ui-sm text-ink-mute">
                    {current?.kind === "detail" ? (
                      "提交详情"
                    ) : (
                      <ActionButton
                        size="compact"
                        tone="ghost"
                        onClick={() => select(hash)}
                      >
                        详情
                      </ActionButton>
                    )}
                    <span>/</span>
                    <code data-hint={hash}>{hash.slice(0, 7)}</code>
                    <IconButton
                      className="ml-auto"
                      aria-label="关闭提交详情"
                      onClick={() => {
                        setHash("");
                        inspect(undefined);
                      }}
                    >
                      <XIcon className="ui-icon-14" />
                    </IconButton>
                  </div>
                  {current?.kind === "detail" && (
                    <CommitSummary
                      row={selected}
                      parsed={parsed}
                      detail={detail}
                      limit={fileLimit}
                      more={() => setFileLimit(fileLimit + 100)}
                    />
                  )}
                  {current?.kind === "blame" &&
                    blameRows(detail).map(({ id, author, text }, i) => (
                      <NavigationRow key={i} onClick={() => select(id)}>
                        <code>
                          {i + 1} {id.slice(0, 8)} {author}
                        </code>
                        <span className="truncate">{text}</span>
                      </NavigationRow>
                    ))}
                  {current?.kind === "compare" && (
                    <pre className="whitespace-pre-wrap break-all">
                      {detail}
                    </pre>
                  )}
                  <div className="mt-5 flex flex-wrap items-center gap-1">
                    <ActionButton
                      size="compact"
                      tone="ghost"
                      className="bg-surface-hover"
                      leadingIcon={<EllipsisIcon className="ui-icon-14" />}
                      onClick={(e) => showMenu(e, hash)}
                    >
                      提交操作
                    </ActionButton>
                    {filters.path && (
                      <ActionButton
                        size="compact"
                        tone="ghost"
                        onClick={() =>
                          inspect({ kind: "blame", hash, path: filters.path! })
                        }
                      >
                        逐行追溯
                      </ActionButton>
                    )}
                    {base && base !== hash && (
                      <>
                        <code>
                          {base.slice(0, 7)} → {hash.slice(0, 7)}
                        </code>
                        <ActionButton
                          size="compact"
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
                  </div>
                </div>
              )
            )}
          </aside>
        )}
      </div>
    </div>
  );
}

function CommitSummary({
  row,
  parsed,
  detail,
  limit,
  more,
}: {
  row?: HistoryRow;
  parsed: ReturnType<typeof commitDetail>;
  detail: string;
  limit: number;
  more: () => void;
}) {
  const info = parsed ?? row;
  return (
    <>
      {info && (
        <div className="flex flex-col gap-3 border-b border-line pb-3">
          <h3 className="text-ui-lg font-semibold leading-snug wrap-anywhere">
            {info.subject}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-ui-sm">
            <span className="wrap-anywhere">{info.author}</span>
            <time
              data-hint={new Date(info.time * 1000).toLocaleString()}
              className="text-ink-mute"
            >
              {commitTime(info.time)}
            </time>
          </div>
          {!!parsed?.message && (
            <p className="whitespace-pre-wrap wrap-anywhere text-ink-mute">
              {parsed.message}
            </p>
          )}
          {info.parents.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-ui-sm text-ink-mute">
              父提交
              {info.parents.map((p) => (
                <code key={p} data-hint={p}>
                  {p.slice(0, 7)}
                </code>
              ))}
            </div>
          )}
        </div>
      )}
      {parsed ? (
        <>
          <h4 className="mt-4 mb-2 font-medium">变更文件</h4>
          {!parsed.files.length && <p className="text-ink-mute">无文件变更</p>}
          <ul>
            {parsed.files
              .slice(0, limit)
              .map(({ path, status, added, removed, binary }) => (
                <li
                  key={path}
                  data-hint={path}
                  className="flex min-h-8 items-center gap-2 text-ui-sm"
                >
                  <span
                    className={
                      "w-3 shrink-0 font-semibold " +
                      (status === "A"
                        ? diffAppearance.add.ink
                        : status === "D"
                          ? diffAppearance.del.ink
                          : "text-accent-ink")
                    }
                  >
                    {status}
                  </span>
                  <span className="flex min-w-0 flex-1">
                    <span className="truncate text-ink-mute">
                      {path.slice(0, path.lastIndexOf("/") + 1)}
                    </span>
                    <span className="max-w-full shrink-0 truncate">
                      {path.slice(path.lastIndexOf("/") + 1)}
                    </span>
                  </span>
                  {binary ? (
                    <span className="text-ink-mute">二进制</span>
                  ) : (
                    added !== undefined &&
                    removed !== undefined && (
                      <span className="flex shrink-0 gap-2 tabular-nums">
                        <span className={diffAppearance.add.ink}>+{added}</span>
                        <span className={diffAppearance.del.ink}>
                          −{removed}
                        </span>
                      </span>
                    )
                  )}
                </li>
              ))}
          </ul>
          {limit < parsed.files.length && (
            <ActionButton tone="ghost" size="compact" onClick={more}>
              显示更多文件
            </ActionButton>
          )}
        </>
      ) : (
        detail && (
          <pre className="mt-2 whitespace-pre-wrap break-all">
            {detail.replaceAll("\0", "\n")}
          </pre>
        )
      )}
    </>
  );
}
