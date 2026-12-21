import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import { branchRef, useBranches } from "./useBranches.ts";
import { blameRows } from "../repository/blame.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ChevronDownIcon,
  CopyIcon,
  ListFilterIcon,
  PanelRightOpenIcon,
  PanelRightCloseIcon,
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

import { HistoryFiles, HistoryPatch } from "./HistoryFiles.tsx";
import { Column, GitListActions } from "./GitList.tsx";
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
  inline = false,
  query,
  revision,
  file,
  initialBranch,
  blame,
  commit,
  onCommand,
}: {
  inline?: boolean;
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
  const [size, setSize] = useState(38);
  const header = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<string>();
  const [branchAnchor, setBranchAnchor] = useState<HTMLElement>();
  const [grouped, group] = useState(false);
  const [graph, setGraph] = useState(true);
  const [patch, openPatch] = useState<string>();
  const [refreshVersion, refresh] = useState(0);
  const [hidden, hide] = useState(false);
  const [criterion, chooseCriterion] = useState<"path" | "branch" | "author">();
  const extra = useMemo(
    () => [
      {
        id: "filter-path",
        label: "筛选文件路径…",
        icon: <ListFilterIcon className="ui-icon-16" />,
        onSelect: () => chooseCriterion("path"),
      },
      {
        id: "filter-author",
        label: "筛选作者…",
        onSelect: () => chooseCriterion("author"),
      },
      {
        id: "filter-ref",
        label: "筛选分支或提交哈希…",
        onSelect: () => chooseCriterion("branch"),
      },
      {
        id: "graph",
        label: graph ? "隐藏拓扑图" : "显示拓扑图",
        onSelect: () => setGraph((v) => !v),
      },
    ],
    [graph],
  );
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
            36,
            Math.round((parseFloat(getComputedStyle(el).fontSize) * 38) / 14),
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
  const [filters, filter] = useState<GitHistoryQuery>(
    file
      ? { path: file, branch: blame ? "HEAD" : "" }
      : initialBranch
        ? { branch: initialBranch }
        : {},
  );
  const [chosen, setHash] = useState(commit);
  const [branches, setBranches] = useState(false);
  const sideBySide = width >= 695;
  const hash = chosen ?? (sideBySide ? page?.rows[0]?.hash : undefined);
  const showDetail = !!hash && !hidden && !branches && (sideBySide || !patch);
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
    hide(false);
    openPatch(undefined);
    fail("");
    setRequest(next);
  }
  function select(value: string) {
    setHash(value);
    inspect({ kind: "detail", hash: value });
  }
  function search(next: GitHistoryQuery) {
    initialBlame.current = false;
    filter({ ...next });
    advance(0);
    setPage(undefined);
    loaded.current = 0;
    scroll(0);
    setBase("");
    setHash(undefined);
    inspect(undefined);
    hide(hidden);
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
  }, [query, revision, offset, filters, file, refreshVersion]);
  useEffect(() => {
    let live = true;
    if (current && !hidden)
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
  }, [query, current, hidden]);
  function showMenu(e: React.MouseEvent<HTMLElement>, value: string) {
    e.preventDefault();
    if (value !== hash || branches || hidden) select(value);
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
          id: "copy-message",
          label: "复制提交信息",
          onSelect: () =>
            void navigator.clipboard
              .writeText(
                page?.rows.find((row) => row.hash === value)?.subject ??
                  parsed?.subject ??
                  "",
              )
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
  const available =
    width - (sideBySide && (branches || showDetail) ? 384 : 0) - 48;
  const step = Math.min(
    23,
    Math.max(1, available * 0.32 - 24) / Math.max(1, graphWidth - 1),
  );
  const x = (i: number) => 12 + i * step;
  const graphSize = Math.max(38, x(graphWidth - 1) + 12);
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
  const closeDetail = () => {
    hide(true);
    setBranches(false);
  };
  const back = () => {
    openPatch(undefined);
    hide(false);
  };
  const hasFilters = Object.values(filters).some(Boolean);
  const isHash = /^[0-9a-f]{4,64}$/i.test(filters.branch ?? "");
  const authorClass = "hidden w-20 shrink-0 @[455px]/history:block";
  const timeClass = "w-16 shrink-0";
  const hashClass = "hidden w-20 shrink-0 @[620px]/history:block";
  const field = (
    key: "author" | "since" | "branch" | "search",
    label: string,
    cls: string,
  ) => (
    <div className={cls}>
      <Column
        deferred
        header={header}
        label={label}
        count={
          key === "search" && page
            ? String(page.rows.length) + (page.more ? "+" : "")
            : undefined
        }
        placeholder={
          key === "since"
            ? "起始日期 YYYY-MM-DD"
            : key === "branch"
              ? "提交哈希"
              : undefined
        }
        value={key === "branch" && !isHash ? "" : (filters[key] ?? "")}
        set={(value) => search({ ...filters, [key]: value })}
        open={opened === key}
        toggle={(on) => setOpened(on ? key : undefined)}
        values={
          opened === key && key === "author"
            ? (page?.rows.map((row) => row.author) ?? [])
            : []
        }
      />
    </div>
  );
  const fromBranch = (branch: string) => {
    setBranchAnchor(undefined);
    search({ ...filters, branch });
  };
  const branchLabel = isHash
    ? "提交 " + filters.branch?.slice(0, 7)
    : filters.branch?.replace(/^refs\/(heads|remotes)\//, "") || "全部分支";
  const detailTitle = (
    <div className="flex shrink-0 items-center gap-1 text-ui-sm text-ink-mute">
      {current?.kind === "detail" ? (
        <span>提交详情</span>
      ) : (
        <ActionButton
          size="compact"
          tone="ghost"
          onClick={() => hash && select(hash)}
        >
          详情
        </ActionButton>
      )}
      <code className="ml-auto" data-hint={hash}>
        {hash?.slice(0, 7)}
      </code>
      <IconButton
        iconSize="compact"
        aria-label="复制提交哈希"
        data-hint="复制提交哈希"
        onClick={() =>
          void navigator.clipboard
            .writeText(hash!)
            .catch((e) => fail(String(e)))
        }
      >
        <CopyIcon className="ui-icon-14" />
      </IconButton>
      <IconButton
        iconSize="compact"
        aria-label="提交操作"
        data-hint="提交操作"
        onClick={(e) => showMenu(e, hash!)}
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      {current?.kind !== "detail" && (
        <IconButton aria-label="关闭提交详情" onClick={closeDetail}>
          <XIcon className="ui-icon-14" />
        </IconButton>
      )}
    </div>
  );
  return (
    <div
      ref={root}
      className="relative flex min-h-0 flex-1 flex-col text-ui-base"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !menu && !opened && !branchAnchor) {
          if (patch) {
            e.stopPropagation();
            back();
          } else if (!sideBySide && (branches || showDetail)) {
            e.stopPropagation();
            setBranches(false);
            hide(true);
          }
        }
      }}
    >
      {menu && <ContextMenu {...menu} onDismiss={dismiss} />}
      <GitListActions
        inline={inline}
        extra={extra}
        label="提交历史"
        disabled={false}
        refresh={() => {
          advance(0);
          refresh((v) => v + 1);
        }}
        before={
          <>
            {hasFilters && (
              <IconButton
                iconSize="compact"
                aria-label="清除所有筛选"
                data-hint="清除所有筛选"
                onClick={() => search({})}
              >
                <XIcon className="ui-icon-14" />
              </IconButton>
            )}
            {query.branches && (
              <ActionButton
                size="compact"
                tone="ghost"
                className="min-w-0 max-w-[30%] shrink!"
                labelOverflow="truncate"
                leadingIcon={
                  filters.branch?.startsWith("refs/remotes/") ? (
                    <CloudIcon className="ui-icon-14" />
                  ) : (
                    <GitBranchIcon className="ui-icon-14" />
                  )
                }
                trailingIcon={<ChevronDownIcon className="ui-icon-12" />}
                aria-label="筛选分支"
                aria-expanded={!!branchAnchor || branches}
                data-hint={branchLabel}
                onClick={(e) =>
                  inline
                    ? setBranchAnchor(
                        branchAnchor ? undefined : e.currentTarget,
                      )
                    : setBranches(!branches)
                }
              >
                {branchLabel}
              </ActionButton>
            )}
          </>
        }
        after={
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            className={
              showDetail
                ? "flex shrink-0 items-center justify-center rounded-control bg-selected text-ink hover:bg-raised"
                : undefined
            }
            aria-label="切换提交详情"
            aria-expanded={showDetail}
            data-hint={showDetail ? "收起提交详情" : "展开提交详情"}
            disabled={!hash && !page?.rows.length}
            onClick={() => {
              if (showDetail) closeDetail();
              else if (hash) {
                setBranches(false);
                back();
              } else if (page?.rows[0]) select(page.rows[0].hash);
            }}
          >
            {showDetail ? (
              <PanelRightCloseIcon className="ui-icon-16" />
            ) : (
              <PanelRightOpenIcon className="ui-icon-16" />
            )}
          </IconButton>
        }
      />
      {branchAnchor && (
        <HistoryBranches
          anchor={branchAnchor}
          query={query}
          revision={revision}
          value={filters.branch}
          choose={fromBranch}
          dismiss={() => setBranchAnchor(undefined)}
          expand={() => {
            setBranchAnchor(undefined);
            setBranches(true);
          }}
        />
      )}
      {criterion && (
        <HistoryCriterion
          label={
            { path: "文件路径", branch: "分支或提交哈希", author: "作者" }[
              criterion
            ]
          }
          value={filters[criterion] ?? ""}
          apply={(value) => {
            search({ ...filters, [criterion]: value });
            chooseCriterion(undefined);
          }}
          close={() => chooseCriterion(undefined)}
        />
      )}
      {(error || historyError) && <p role="alert">{error || historyError}</p>}
      <div className="relative flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          <div
            inert={!!patch || (!sideBySide && (branches || showDetail))}
            ref={list}
            className="@container/history h-full min-w-0 overflow-auto"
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
              ref={header}
              aria-label="提交历史列头"
              className="sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-line bg-surface-subtle pr-9 pl-2 text-ui-sm text-ink-mute"
            >
              <div
                aria-hidden="true"
                className="shrink-0"
                style={{ width: graph ? graphSize : 24, maxWidth: "32%" }}
              />
              {field("search", "提交", "min-w-0 flex-1")}
              {field("author", "作者", authorClass)}
              {field("since", "时间", timeClass)}
              {field("branch", "哈希", hashClass)}
            </div>
            {page && !page.rows.length && !error && !historyError && (
              <div className="flex items-center justify-center gap-2 p-3 text-ui-sm text-ink-mute">
                <span>没有匹配的提交</span>
                {hasFilters && (
                  <ActionButton
                    size="compact"
                    tone="secondary"
                    onClick={() => search({})}
                  >
                    清除筛选
                  </ActionButton>
                )}
              </div>
            )}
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
                      (active
                        ? "bg-info-bg before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent-ink"
                        : "hover:bg-surface-hover")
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
                      {graph ? (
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
                              r={row.parents.length > 1 || active ? 5.5 : 4}
                              stroke="var(--color-base)"
                              strokeWidth={1.25}
                              fill="currentColor"
                            />
                            {row.parents.length > 1 && (
                              <circle
                                cx={x(node.col)}
                                cy={mid}
                                r={1.6}
                                fill="var(--color-base)"
                              />
                            )}
                          </svg>
                        </span>
                      ) : (
                        <span className="w-6 shrink-0" />
                      )}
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
                                  "flex min-w-0 items-center gap-1 rounded-control px-1 py-0.5 text-ui-sm " +
                                  (k ? "hidden @[640px]/history:flex " : "") +
                                  (tag || node.color === origin
                                    ? "text-accent-ink " +
                                      (active ? "bg-base" : "bg-info-bg")
                                    : "bg-code-title/10 text-code-title")
                                }
                              >
                                {!tag && (
                                  <GitBranchIcon className="hidden ui-icon-12 shrink-0 @[560px]/history:block" />
                                )}
                                <span className="truncate">{name}</span>
                              </span>
                            ))}
                          </span>
                        )}
                        <span
                          className={
                            "min-w-0 flex-1 truncate " +
                            (active ? "font-semibold text-ink" : "")
                          }
                          data-hint={row.subject}
                          data-subject=""
                        >
                          {row.subject}
                        </span>
                        <span
                          className={
                            authorClass + " truncate text-ui-sm text-ink-mute"
                          }
                          data-hint={row.author}
                          data-author=""
                        >
                          {row.author}
                        </span>
                        <time
                          className={
                            timeClass +
                            " truncate text-ui-sm text-ink-mute tabular-nums"
                          }
                          data-hint={new Date(row.time * 1000).toLocaleString()}
                        >
                          {commitTime(row.time)}
                        </time>
                        <code
                          className={hashClass + " text-ui-sm text-ink-mute"}
                          data-hint={row.hash}
                        >
                          {row.hash.slice(0, 7)}
                        </code>
                      </span>
                    </NavigationRow>
                    <div className="flex h-full w-9 shrink-0 items-center justify-center border-b border-line/60">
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
          {patch && hash && (
            <HistoryPatch
              key={JSON.stringify([hash, patch])}
              hash={hash}
              path={patch}
              file={parsed?.files.find(f => f.path === patch)}
              query={query}
              back={back}
            />
          )}
        </div>
        {!sideBySide && (branches || showDetail) && (
          <div
            className="absolute inset-0 z-20 bg-overlay-shade/20"
            onClick={() => {
              setBranches(false);
              hide(true);
            }}
          />
        )}
        {sideBySide && (branches || showDetail) && (
          <ColumnResizer
            key={branches ? "branch-resizer" : "detail-resizer"}
            label={branches ? "调整历史分支栏" : "调整历史详情栏"}
            rootRef={root}
            cssVarName={
              branches ? "--git-history-branches" : "--git-history-right"
            }
            minPx={210}
            maxPx={380}
            defaultWidthPx={
              branches ? 260 : Math.min(380, Math.max(236, width * 0.29))
            }
            growDirection="start"
          />
        )}
        {(branches || showDetail) && (
          <aside
            key={branches ? "branches" : hash}
            aria-label={branches ? "历史分支导航" : "提交详情"}
            style={
              sideBySide
                ? {
                    width: branches
                      ? "var(--git-history-branches,260px)"
                      : "var(--git-history-right,clamp(236px,29%,380px))",
                  }
                : undefined
            }
            className={
              "flex min-h-0 min-w-0 flex-col overflow-auto border-l border-line text-ui-sm " +
              (sideBySide
                ? "shrink-0"
                : "absolute inset-y-0 right-0 z-30 w-[min(95%,330px)] bg-base shadow-floating")
            }
          >
            {branches ? (
              <div className="p-2">
                <div className="flex items-center">
                  <NavigationRow
                    onClick={() => search({ ...filters, branch: "" })}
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
                      ...filters,
                      branch: branchRef({ name, remote: source === "remote" }),
                    })
                  }
                />
              </div>
            ) : (
              hash && (
                <>
                  {current?.kind === "detail" && (
                    <HistoryFiles
                      key={hash}
                      files={parsed?.files}
                      grouped={grouped}
                      toggle={() => group(!grouped)}
                      active={patch}
                      open={(path) => {
                        setHash(hash);
                        openPatch(path);
                      }}
                      close={closeDetail}
                    />
                  )}
                  <div
                    className={
                      current?.kind === "detail"
                        ? "max-h-[48%] shrink-0 overflow-auto border-t border-line px-3 py-2"
                        : "min-h-0 flex-1 overflow-auto px-3 py-2"
                    }
                  >
                    {detailTitle}
                    {current?.kind === "detail" && (
                      <CommitSummary
                        row={selected}
                        parsed={parsed}
                        detail={detail}
                        select={select}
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
                    <div className="flex flex-wrap items-center gap-1">
                      {filters.path && (
                        <ActionButton
                          size="compact"
                          tone="ghost"
                          onClick={() =>
                            inspect({
                              kind: "blame",
                              hash,
                              path: filters.path!,
                            })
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
                </>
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
  select,
}: {
  row?: HistoryRow;
  parsed: ReturnType<typeof commitDetail>;
  detail: string;
  select: (hash: string) => void;
}) {
  const info = parsed ?? row;
  const totals = useMemo(
    () =>
      parsed?.files.reduce(
        ([a, d], file) =>
          [a + (file.added ?? 0), d + (file.removed ?? 0)] as const,
        [0, 0] as readonly [number, number],
      ),
    [parsed],
  );
  return (
    <>
      {info && (
        <div className="mt-1 flex flex-col gap-1.5">
          <h3 className="text-ui-base font-semibold leading-snug wrap-anywhere">
            {info.subject}
          </h3>
          {parsed?.message && (
            <p className="whitespace-pre-wrap wrap-anywhere text-ink-mute">
              {parsed.message}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="wrap-anywhere">{info.author}</span>
            <time
              className="mr-auto text-ink-mute"
              data-hint={new Date(info.time * 1000).toLocaleString()}
            >
              {commitTime(info.time)}
            </time>
            {totals && (
              <>
                <span className={diffAppearance.add.ink}>+{totals[0]}</span>
                <span className={diffAppearance.del.ink}>−{totals[1]}</span>
              </>
            )}
          </div>
          {info.parents.length > 0 && (
            <div className="flex flex-wrap items-center text-ink-mute">
              父提交
              {info.parents.map((p) => (
                <ActionButton
                  key={p}
                  tone="ghost"
                  size="compact"
                  className="text-accent-ink hover:underline"
                  data-hint={p}
                  onClick={() => select(p)}
                >
                  {p.slice(0, 7)}
                </ActionButton>
              ))}
            </div>
          )}
        </div>
      )}
      {!parsed && detail && (
        <pre className="mt-2 whitespace-pre-wrap break-all">
          {detail.replaceAll("\0", "\n")}
        </pre>
      )}
    </>
  );
}

function HistoryBranches({
  anchor,
  query,
  revision,
  value,
  choose,
  dismiss,
  expand,
}: {
  anchor: HTMLElement;
  query: ProjectGitQuery;
  revision: unknown;
  value?: string;
  choose: (branch: string) => void;
  dismiss: () => void;
  expand: () => void;
}) {
  const { rows, error } = useBranches(query, revision);
  const rect = anchor.getBoundingClientRect();
  return (
    <ContextMenu
      label="历史分支筛选"
      trigger={anchor}
      closing={false}
      onDismiss={dismiss}
      placement={{
        x: rect.right,
        y: rect.bottom + 4,
        side: "bottom",
        align: "end",
      }}
      search={{
        label: "搜索分支",
        emptyLabel: "暂无分支",
        noMatchesLabel: "没有匹配的分支",
      }}
      entries={[
        {
          id: "all",
          label: "全部分支",
          selected: !value,
          radio: true,
          onSelect: () => choose(""),
        },
        { id: "nav", label: "展开分支导航", onSelect: expand },
        { type: "separator" },
        ...(rows ?? []).map((row) => ({
          id: branchRef(row),
          label: row.name,
          radio: true,
          selected: value === branchRef(row),
          isLabelSingleLine: true,
          icon: row.remote ? (
            <CloudIcon className="ui-icon-14" />
          ) : (
            <GitBranchIcon className="ui-icon-14" />
          ),
          onSelect: () => choose(branchRef(row)),
        })),
        ...(error
          ? [{ id: "error", label: error, disabled: true, onSelect: () => {} }]
          : []),
      ]}
    />
  );
}

function HistoryCriterion({
  label,
  value,
  apply,
  close,
}: {
  label: string;
  value: string;
  apply: (value: string) => void;
  close: () => void;
}) {
  const [text, edit] = useState(value);
  const submit = () => apply(text.trim());
  return (
    <ModalShell label={"筛选" + label} onDismiss={close}>
      <div
        className="space-y-3 p-4 text-ui-sm"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            !e.nativeEvent.isComposing &&
            e.target instanceof HTMLInputElement
          ) {
            e.preventDefault();
            submit();
          }
        }}
      >
        <h3 className="font-semibold">筛选{label}</h3>
        <PageFilterSearch
          className="w-full"
          label={label}
          placeholder={label}
          value={text}
          onChange={edit}
        />
        <div className="flex justify-end gap-2">
          <ActionButton tone="ghost" size="compact" onClick={close}>
            取消
          </ActionButton>
          <ActionButton size="compact" tone="secondary" onClick={submit}>
            应用
          </ActionButton>
        </div>
      </div>
    </ModalShell>
  );
}
