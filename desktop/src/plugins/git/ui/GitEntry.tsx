import {
  useCallback,
  useId,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { GitBranchIcon } from "../../../shared/ui/icons.tsx";
import { describeUnknownError } from "../../../shared/errors.ts";
import type { BranchIntent, GitOperation, ProjectGitQuery } from "../types.ts";
import type { GitBranch } from "../../host/types.ts";

export function BranchList({
  query,
  revision,
  choose,
  onBranch,
}: {
  onBranch?: (value: BranchIntent) => void;
  choose?: (name: string) => void;
  query: ProjectGitQuery;
  revision?: unknown;
}) {
  const [keyword, setKeyword] = useState("");
  const [rows, setRows] = useState<readonly GitBranch[]>();
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(100);
  useEffect(() => {
    let active = true;
    if (!query.branches) return;
    void query.branches().then(
      (list) => {
        if (active) {
          setRows(list);
          setError("");
        }
      },
      (reason) => {
        if (active) setError(describeUnknownError(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [query, revision]);
  const [active, select] = useState<GitBranch>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!active) return;
    const back = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        select(undefined);
        trigger.current?.focus();
      }
    };
    window.addEventListener("keydown", back, true);
    return () => window.removeEventListener("keydown", back, true);
  }, [active]);
  const match = keyword.trim().toLowerCase();
  const matches = rows?.filter((row) => row.name.toLowerCase().includes(match));
  const [, refresh] = useState(0);
  const { favorites, recent } = query.branchGroups?.() ?? {
    favorites: [],
    recent: [],
  };
  const groupFor = (b: GitBranch) =>
    favorites.includes(b.name)
      ? 0
      : recent.includes(b.name)
        ? 1
        : b.remote
          ? 3
          : 2;
  const shown = matches
    ?.sort(
      (a, b) =>
        groupFor(a) - groupFor(b) ||
        (groupFor(a) === 1
          ? recent.indexOf(a.name) - recent.indexOf(b.name)
          : 0),
    )
    .slice(0, limit);
  return (
    <div className="min-h-0 overflow-auto p-1 text-ui-sm">
      <PageFilterSearch
        compact
        className="mb-1"
        label="搜索分支"
        placeholder="搜索分支…"
        value={keyword}
        onChange={(value) => {
          setKeyword(value);
          setLimit(100);
        }}
      />
      {error ? (
        <p role="alert" className="p-2 text-danger-ink">
          {error}
        </p>
      ) : !matches ? (
        <p className="p-2 text-ink-faint">正在读取分支…</p>
      ) : !matches.length ? (
        <p className="p-2 text-ink-faint">
          {rows?.length ? "没有匹配的分支" : "暂无分支"}
        </p>
      ) : null}
      {["收藏分支", "最近使用", "本地分支", "远程分支"].map((title, index) => {
        const group = shown?.filter((row) => groupFor(row) === index);
        return group?.length ? (
          <section key={title}>
            <h3 className="px-2 py-1 text-ui-sm font-medium text-ink-faint">
              {title}
            </h3>
            {group.map((row) => (
              <div
                key={row.name}
                className="flex flex-wrap min-w-0 items-center gap-2 rounded-control px-2 py-1 hover:bg-surface-hover"
              >
                <GitBranchIcon className="ui-icon-14 shrink-0" />
                <div className="min-w-0 flex-1">
                  {choose ? (
                    <NavigationRow onClick={() => choose(row.name)}>
                      <span className="truncate">{row.name}</span>
                    </NavigationRow>
                  ) : (
                    <div className="truncate" data-hint={row.name}>
                      {row.name}
                    </div>
                  )}
                  {row.upstream && (
                    <div className="truncate text-ui-sm text-ink-faint">
                      上游 · {row.upstream}
                    </div>
                  )}
                </div>
                {row.occupied && (
                  <span className="text-ink-faint">工作树占用</span>
                )}
                {query.favoriteBranch && (
                  <NavigationRow
                    className="w-auto! shrink-0"
                    aria-label={
                      (favorites.includes(row.name) ? "取消收藏 " : "收藏 ") +
                      row.name
                    }
                    onClick={() => {
                      query.favoriteBranch?.(
                        row.name,
                        !favorites.includes(row.name),
                      );
                      refresh((v) => v + 1);
                    }}
                  >
                    {favorites.includes(row.name) ? "★" : "☆"}
                  </NavigationRow>
                )}
                {row.current && <span className="text-success-ink">当前</span>}
                {onBranch && (
                  <NavigationRow
                    className="w-auto! shrink-0"
                    aria-label={"分支操作 " + row.name}
                    aria-expanded={active === row}
                    onClick={(e) => {
                      trigger.current = e.currentTarget;
                      select(active === row ? undefined : row);
                    }}
                  >
                    ›
                  </NavigationRow>
                )}
                <CopyButton
                  iconOnly
                  label={"复制分支名称 " + row.name}
                  getText={() => row.name}
                />
                {active === row && (
                  <div className="w-full border-l border-line pl-2">
                    {(
                      [
                        ["switch", "切换"],
                        ["compare", "比较"],
                        ["merge", "合并"],
                        ["rebase", "变基"],
                        ["rename", "重命名"],
                        ["delete", "删除"],
                        ["upstream", "设置上游"],
                      ] as const
                    ).map(([mode, label]) =>
                      row.remote &&
                      ["rename", "delete", "upstream"].includes(mode) ? null : (
                        <NavigationRow
                          key={mode}
                          disabled={
                            (!!row.occupied &&
                              ["switch", "rename", "delete"].includes(mode)) ||
                            (row.current &&
                              ["switch", "delete", "merge", "rebase"].includes(
                                mode,
                              ))
                          }
                          onClick={() => {
                            query.visitBranch?.(row.name);
                            onBranch?.({ mode, branch: row.name });
                          }}
                        >
                          {label}
                        </NavigationRow>
                      ),
                    )}
                  </div>
                )}
              </div>
            ))}
          </section>
        ) : null;
      })}
      {matches && matches.length > limit && (
        <NavigationRow onClick={() => setLimit(limit + 100)}>
          显示更多分支
        </NavigationRow>
      )}
    </div>
  );
}

export function GitEntry({
  children,
  query,
  open,
  openBranches,
  operate,
}: {
  children: ReactNode;
  query?: ProjectGitQuery;
  open: () => void;
  openBranches: () => void;
  operate?: (op: GitOperation | "history", intent?: BranchIntent) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const snapshot =
    visible && query?.execute ? query.getSnapshot().data : undefined;
  const id = useId();
  const cancel = useCallback(() => clearTimeout(timer.current), []);
  const close = useCallback(() => {
    cancel();
    setVisible(false);
  }, [cancel]);
  const leave = () => {
    cancel();
    if (!visible) return;
    timer.current = setTimeout(() => {
      if (!panel.current?.contains(document.activeElement)) setVisible(false);
    }, 320);
  };
  const enter = () => {
    cancel();
    if (!visible) timer.current = setTimeout(() => setVisible(true), 180);
  };
  const keyboard = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (!visible || !anchor.current || !panel.current) return;
    const node = panel.current,
      trigger = anchor.current;
    const place = () => {
      const r = trigger.getBoundingClientRect();
      const width = node.offsetWidth;
      const side = r.left > width + 16;
      node.style.left =
        Math.max(
          8,
          side
            ? r.left - width - 6
            : Math.min(r.left, window.innerWidth - width - 8),
        ) + "px";
      const above = !side && r.top > window.innerHeight - r.bottom;
      const available = side
        ? window.innerHeight
        : above
          ? r.top
          : window.innerHeight - r.bottom;
      node.style.maxHeight = Math.max(0, available - 16) + "px";
      node.style.top =
        Math.max(
          8,
          side
            ? Math.min(r.top, window.innerHeight - node.offsetHeight - 8)
            : above
              ? r.top - node.offsetHeight - 6
              : r.bottom + 6,
        ) + "px";
    };
    place();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(place)
        : undefined;
    observer?.observe(node);
    if (keyboard.current) {
      node.querySelector("button")?.focus({ preventScroll: true });
      keyboard.current = false;
    }
    const outside = (event: Event) => {
      if (
        event.target instanceof Node &&
        !node.contains(event.target) &&
        !trigger.contains(event.target)
      )
        close();
    };
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && node.contains(event.target)) return;
      const rect = trigger.getBoundingClientRect();
      if (
        node.contains(document.activeElement) &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight
      )
        place();
      else outside(event);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
        trigger.focus();
      }
    };
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [visible, close]);
  return (
    <>
      <NavigationRow
        ref={anchor}
        className="session-git-entry tabular-nums"
        aria-controls={visible ? id : undefined}
        aria-expanded={query?.branches ? visible : undefined}
        onMouseEnter={query?.branches ? enter : undefined}
        onMouseLeave={leave}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && query?.branches) {
            e.preventDefault();
            cancel();
            keyboard.current = true;
            if (visible) {
              panel.current?.querySelector("button")?.focus();
              keyboard.current = false;
            } else setVisible(true);
          }
        }}
        onClick={() => {
          close();
          open();
        }}
      >
        {children}
      </NavigationRow>
      {visible &&
        query?.branches &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="region"
            aria-label="Git 操作"
            data-glass-layer="floating"
            onMouseEnter={cancel}
            onMouseLeave={leave}
            className="fixed z-[60] flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-popover border border-border bg-menu p-1 text-ink shadow-floating"
          >
            {operate && snapshot?.operation && (
              <NavigationRow
                onClick={() => {
                  close();
                  operate("resume");
                }}
              >
                {
                  {
                    merge: "恢复合并",
                    rebase: "恢复变基",
                    "cherry-pick": "恢复拣选",
                    revert: "恢复还原提交",
                  }[snapshot.operation]
                }
              </NavigationRow>
            )}
            {operate &&
              snapshot?.changes.some((c) => c.source === "conflict") && (
                <NavigationRow
                  onClick={() => {
                    close();
                    operate("conflicts");
                  }}
                >
                  解决冲突
                </NavigationRow>
              )}
            <NavigationRow
              onClick={() => {
                close();
                open();
              }}
            >
              查看变更
            </NavigationRow>
            <NavigationRow
              onClick={() => {
                close();
                openBranches();
              }}
            >
              分支列表
            </NavigationRow>
            {query.history && operate && (
              <NavigationRow
                onClick={() => {
                  setVisible(false);
                  operate("history");
                }}
              >
                历史
              </NavigationRow>
            )}
            {query.execute &&
              operate &&
              (
                [
                  ["commit", "提交"],
                  ["push", "推送"],
                  ["pull", "拉取"],
                  ["fetch", "获取远程更新"],
                  ["branch", "分支管理"],
                  ["remote", "远程仓库"],
                ] as const
              ).map(([op, label]) => (
                <NavigationRow
                  key={op}
                  onClick={() => {
                    setVisible(false);
                    operate(op);
                  }}
                >
                  {label}
                </NavigationRow>
              ))}
            {operate && query.execute && (
              <>
                <NavigationRow
                  onClick={() => {
                    close();
                    operate("branch", { mode: "create", branch: "" });
                  }}
                >
                  新建分支
                </NavigationRow>
                {query.treeSettings && (
                  <NavigationRow
                    onClick={() => {
                      close();
                      operate("branch", { mode: "worktree", branch: "" });
                    }}
                  >
                    创建工作树
                  </NavigationRow>
                )}
              </>
            )}
            <BranchList
              query={query}
              onBranch={(intent) => {
                close();
                operate?.("branch", intent);
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
