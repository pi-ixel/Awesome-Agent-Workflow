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
import {
  GitBranchIcon,
  CloudIcon,
  CheckIcon,
  ClockIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  ArrowDownToLineIcon,
  PlusIcon,
  ForkArrowIcon,
} from "../../../shared/ui/icons.tsx";
import { useBranches } from "./useBranches.ts";
import type { BranchIntent, GitOperation, ProjectGitQuery } from "../types.ts";
import type { GitBranch } from "../../host/types.ts";

export function BranchList({
  query,
  revision,
  choose,
}: {
  choose: (name: string, source: "local" | "remote") => void;
  query: ProjectGitQuery;
  revision?: unknown;
}) {
  const [keyword, setKeyword] = useState("");
  const { rows, error } = useBranches(query, revision);
  const [limit, setLimit] = useState(100);
  const match = keyword.trim().toLowerCase();
  const matches = rows?.filter((row) => row.name.toLowerCase().includes(match));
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
                key={(row.remote ? "remote:" : "local:") + row.name}
                className={
                  "flex min-w-0 items-center gap-1 rounded-control px-2 py-1 hover:bg-surface-hover " +
                  (row.current ? "bg-surface-hover font-medium" : "")
                }
              >
                {row.remote ? (
                  <CloudIcon className="ui-icon-14 shrink-0" />
                ) : (
                  <GitBranchIcon className="ui-icon-14 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <NavigationRow
                    data-hint={row.name}
                    className="min-w-0 px-0!"
                    onClick={() =>
                      choose(row.name, row.remote ? "remote" : "local")
                    }
                  >
                    <span className="truncate">{row.name}</span>
                  </NavigationRow>
                  {row.upstream && (
                    <div className="truncate text-ui-sm text-ink-faint">
                      上游 · {row.upstream}
                    </div>
                  )}
                </div>
                {row.current && (
                  <CheckIcon
                    className="ui-icon-14 shrink-0 text-ok-ink"
                    aria-label="当前"
                  />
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
      const card =
        trigger.closest('[aria-label="会话状态"]')?.getBoundingClientRect() ??
        r;
      const side = card.left >= width + 16;
      node.style.left =
        Math.max(
          8,
          side
            ? card.left - width - 8
            : Math.min(r.left, window.innerWidth - width - 8),
        ) + "px";
      const above = !side && card.top > window.innerHeight - card.bottom;
      const available = side
        ? window.innerHeight
        : above
          ? card.top
          : window.innerHeight - card.bottom;
      node.style.maxHeight = Math.max(0, available - 16) + "px";
      node.style.top =
        Math.max(
          8,
          side
            ? Math.min(r.top, window.innerHeight - node.offsetHeight - 8)
            : above
              ? card.top - node.offsetHeight - 8
              : card.bottom + 8,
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
            className="fixed z-[60] flex w-72 overflow-y-auto max-w-[calc(100vw-1rem)] flex-col rounded-popover border border-border bg-menu p-1 text-ink shadow-floating"
          >
            {snapshot?.repoRoot && (
              <div className="mb-1 flex items-center gap-2 border-b border-line px-2 py-2 text-ui-sm">
                <GitBranchIcon className="ui-icon-14 shrink-0" />
                <span
                  className="min-w-0 flex-1 truncate font-medium"
                  data-hint={snapshot.repoRoot}
                >
                  {snapshot.repoRoot.split(/[\\/]/).at(-1)}
                </span>
                <span
                  className="max-w-[48%] truncate text-ink-mute"
                  data-hint={snapshot.branch}
                >
                  {snapshot.branch}
                </span>
              </div>
            )}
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
            {query.execute &&
              operate &&
              (
                [
                  ["commit", "提交", CheckIcon],
                  ["push", "推送", ArrowUpIcon],
                  ["pull", "拉取", ArrowDownIcon],
                  ["fetch", "获取远程更新", ArrowDownToLineIcon],
                ] as const
              ).map(([op, label, Icon]) => (
                <NavigationRow
                  key={op}
                  onClick={() => {
                    setVisible(false);
                    operate(op);
                  }}
                >
                  <Icon className="ui-icon-14" />
                  {label}
                </NavigationRow>
              ))}
            {operate && (
              <div className="my-1 border-y border-line py-1">
                {query.history && (
                  <NavigationRow
                    onClick={() => {
                      close();
                      operate("history");
                    }}
                  >
                    <ClockIcon className="ui-icon-14" />
                    提交历史
                  </NavigationRow>
                )}
                {query.execute && (
                  <NavigationRow
                    onClick={() => {
                      close();
                      operate("branch", { mode: "create", branch: "" });
                    }}
                  >
                    <PlusIcon className="ui-icon-14" />
                    新建分支
                  </NavigationRow>
                )}
                {query.execute && query.treeSettings && (
                  <NavigationRow
                    onClick={() => {
                      close();
                      operate("branch", { mode: "worktree", branch: "" });
                    }}
                  >
                    <ForkArrowIcon className="ui-icon-14" />
                    创建工作树
                  </NavigationRow>
                )}
              </div>
            )}
            <NavigationRow
              onClick={() => {
                close();
                openBranches();
              }}
            >
              <GitBranchIcon className="ui-icon-14" />
              查看全部分支
            </NavigationRow>
            {query.execute && operate && (
              <NavigationRow
                onClick={() => {
                  close();
                  operate("remote");
                }}
              >
                <CloudIcon className="ui-icon-14" />
                远程仓库
              </NavigationRow>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
