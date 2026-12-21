import { branchRef, useBranches } from "./useBranches.ts";
import { useState } from "react";
import { describeUnknownError } from "../../../shared/errors.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { ModalShell } from "../../../shared/ui/ModalShell.tsx";
import type { ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import {
  ClockIcon,
  CopyIcon,
  FileDiffIcon,
  PencilIcon,
  TrashIcon,
  ForkArrowIcon,
  WorkflowIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ChevronRightIcon,
  CloudIcon,
  GitBranchIcon,
  StarFilledIcon,
  StarOutlineIcon,
} from "../../../shared/ui/icons.tsx";
import type { GitBranch } from "../../host/types.ts";
import type { BranchIntent, ProjectGitQuery } from "../types.ts";
import { GitListActions, GitListHeader } from "./GitList.tsx";
import { GitRowMenu } from "./GitRowMenu.tsx";
import { useGitFilters } from "./useGitFilters.ts";

const columns =
  "grid grid-cols-[minmax(0,41%)_minmax(0,1fr)_6rem] items-center gap-x-2 px-1";
type Props = {
  query: ProjectGitQuery;
  revision: unknown;
  remote: boolean;
  notify?: (message: string, error: boolean) => void;
  openTree?: (path: string) => Promise<void> | void;
  history?: (ref: string) => void;
  onBranch?: (intent: BranchIntent) => void;
};

function trackingHint(row: GitBranch) {
  const [ahead, behind] = row.tracking ?? [];
  if (!row.tracking) return "";
  return (
    [
      ahead && "领先 " + ahead + " 个提交",
      behind && "落后 " + behind + " 个提交",
    ]
      .filter(Boolean)
      .join("，") || "与上游一致"
  );
}

function Tracking({ row }: { row: GitBranch }) {
  const [ahead, behind] = row.tracking ?? [];
  if (!ahead && !behind) return null;
  return (
    <span
      className="flex shrink-0 items-center gap-1 tabular-nums"
      aria-label={trackingHint(row)}
      data-hint={trackingHint(row)}
    >
      {!!ahead && (
        <span className="flex items-center text-ok-ink">
          <ArrowUpIcon className="ui-icon-14" />
          {ahead}
        </span>
      )}
      {!!behind && (
        <span className="flex items-center text-accent-ink">
          <ArrowDownIcon className="ui-icon-14" />
          {behind}
        </span>
      )}
    </span>
  );
}

export function BranchPanel({
  query,
  revision,
  remote,
  history,
  notify,
  openTree,
  onBranch,
}: Props) {
  const filter = useGitFilters("branches");
  const { rows, error: readError } = useBranches(query, revision);
  const [actionError, report] = useState("");
  const error = readError || actionError;
  const [pending, busy] = useState(false);
  const [onlyStars, starsOnly] = useState(false);
  const [collapsed, collapse] = useState([false, false]);
  const [limit, more] = useState(100);
  const [details, show] = useState<GitBranch>();
  const [, update] = useState(0);

  async function run(task: () => Promise<void>) {
    busy(true);
    report("");
    try {
      await task();
    } catch (e) {
      report(describeUnknownError(e));
    } finally {
      busy(false);
    }
  }

  const { favorites = [], recent = [] } = query.branchGroups?.() ?? {};
  const starred = new Set(favorites);
  const visited = new Map(recent.map((s, i) => [s, i]));
  const rank = (b: GitBranch) =>
    b.current
      ? -2
      : starred.has(b.name)
        ? -1
        : (visited.get(b.name) ?? recent.length);
  const sorted = [...(rows ?? [])].sort((a, b) => rank(a) - rank(b));
  const current = sorted.find((b) => b.current)?.name ?? "当前分支";
  // 远程引用可被多个本地分支跟踪，筛选与详情保留全部关联。
  const linked = new Map<string, GitBranch[]>();
  for (const b of sorted) {
    if (!b.remote && b.upstream) {
      const group = linked.get(b.upstream) ?? [];
      group.push(b);
      linked.set(b.upstream, group);
    }
  }
  const related = (b: GitBranch) =>
    b.remote ? (linked.get(b.name) ?? []) : [b];
  const association = (b: GitBranch) =>
    b.remote
      ? related(b)
          .map((local) => local.name)
          .join("、")
      : (b.upstream ?? "");
  const visible = sorted.filter(
    (b) =>
      (!onlyStars || starred.has(b.name)) &&
      filter.matches(b.name, association(b) || "未关联"),
  );
  const detail =
    details &&
    rows?.find((b) => b.name === details.name && b.remote === details.remote);

  function renderRow(row: GitBranch) {
    const { name } = row;
    const source = row.remote ? "remote" : "local";
    const ref = branchRef(row);
    const linkedRows = related(row);
    const here = linkedRows.some((b) => b.current);
    // 多个关联中只有唯一目标才能直接打开目录。
    const tree = linkedRows.length === 1 ? linkedRows[0]?.worktree : null;
    const occupied = linkedRows.length === 1 && linkedRows[0]?.occupied;
    const text = association(row);
    const Icon = row.remote ? CloudIcon : GitBranchIcon;
    const Peer = row.remote ? GitBranchIcon : CloudIcon;
    const favorite = starred.has(name);
    const Star = favorite ? StarFilledIcon : StarOutlineIcon;
    const toggle = () => {
      query.favoriteBranch?.(name, !favorite);
      if (favorite && starred.size === 1) starsOnly(false);
      update((n) => n + 1);
    };
    const act = (mode: BranchIntent["mode"]) => {
      query.visitBranch?.(name);
      onBranch?.({ mode, branch: name, source });
    };
    const view = () => history?.(ref);
    const open = () =>
      void run(async () => {
        if (!tree || !openTree) return;
        if (!remote) await openTree(tree);
        else if (query.execute)
          await openTree(
            (await query.execute({ kind: "worktreeOpen", path: tree })).text,
          );
      });
    const entries: ContextMenuEntry[] = [
      {
        id: "info",
        icon: <Icon className="ui-icon-16" />,
        label: "分支详情",
        onSelect: () => show(row),
      },
      {
        id: "favorite",
        icon: <Star className="ui-icon-16" />,
        label: favorite ? "取消收藏" : "收藏分支",
        disabled: !query.favoriteBranch,
        onSelect: toggle,
      },
      {
        id: "copy",
        icon: <CopyIcon className="ui-icon-16" />,
        label: "复制分支名",
        onSelect: () =>
          void run(async () => {
            await navigator.clipboard.writeText(name);
            notify?.("分支名已复制", false);
          }),
      },
      {
        id: "history",
        icon: <ClockIcon className="ui-icon-16" />,
        label: "提交历史",
        disabled: !history,
        onSelect: view,
      },
    ];
    if (onBranch) {
      entries.push(
        { type: "separator" },
        {
          id: "switch",
          icon: <GitBranchIcon className="ui-icon-16" />,
          label: "切换",
          disabled: here || occupied,
          onSelect: () => act("switch"),
        },
        {
          id: "compare",
          icon: <FileDiffIcon className="ui-icon-16" />,
          label: "比较",
          onSelect: () => act("compare"),
        },
        {
          id: "merge",
          icon: <WorkflowIcon className="ui-icon-16" />,
          label: "将 " + name + " 合并到 " + current,
          disabled: row.current,
          onSelect: () => act("merge"),
        },
        {
          id: "rebase",
          icon: <ForkArrowIcon className="ui-icon-16" />,
          label: "将 " + current + " 变基到 " + name,
          disabled: row.current,
          onSelect: () => act("rebase"),
        },
      );
      if (!row.remote)
        entries.push(
          { type: "separator" },
          {
            id: "rename",
            icon: <PencilIcon className="ui-icon-16" />,
            label: "重命名",
            disabled: row.occupied,
            onSelect: () => act("rename"),
          },
          {
            id: "upstream",
            icon: <CloudIcon className="ui-icon-16" />,
            label: "设置上游",
            onSelect: () => act("upstream"),
          },
          {
            id: "delete",
            icon: <TrashIcon className="ui-icon-16" />,
            label: "删除",
            danger: true,
            disabled: row.current || row.occupied,
            onSelect: () => act("delete"),
          },
        );
    }
    const primary = here ? "历史" : occupied ? "打开" : "切换";
    return (
      <div
        key={source + ":" + name}
        className={
          columns +
          " group min-h-[2.375rem] border-b border-line py-1 @max-[475px]:grid-cols-[minmax(0,1fr)_6rem] " +
          (row.current ? "bg-accent-ink/10" : "hover:bg-hover")
        }
      >
        <div className="flex min-w-0 items-center">
          <NavigationRow
            layout="compound"
            className="items-center gap-1.5 py-0.5"
            data-hint={name}
            onClick={() => show(row)}
          >
            <Icon
              className={
                "ui-icon-16 shrink-0 " +
                (row.current ? "text-accent-ink" : "text-ink-mute")
              }
            />
            <span
              className={"truncate " + (row.current ? "font-semibold" : "")}
            >
              {name}
            </span>
            {row.current && (
              <span className="shrink-0 rounded-control bg-accent-ink/10 px-1 text-ui-xs text-accent-ink">
                当前
              </span>
            )}
          </NavigationRow>
          {query.favoriteBranch && (
            <IconButton
              iconSize="compact"
              aria-label={(favorite ? "取消收藏 " : "收藏 ") + name}
              data-hint={favorite ? "取消收藏" : "收藏分支"}
              onClick={toggle}
              className={
                favorite
                  ? "text-warn-ink"
                  : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
              }
            >
              <Star className="ui-icon-16" />
            </IconButton>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-ink-soft @max-[475px]:row-start-2">
          {text && <Peer className="ui-icon-16 shrink-0 text-ink-mute" />}
          <span className="truncate" data-hint={text || undefined}>
            {text || "—"}
          </span>
          {!row.remote && <Tracking row={row} />}
        </div>
        <div className="flex items-center justify-end gap-1 @max-[475px]:col-start-2 @max-[475px]:row-span-2 @max-[475px]:row-start-1">
          <ActionButton
            tone="secondary"
            size="compact"
            className="min-w-13"
            data-hint={
              occupied && !here
                ? (tree ?? "该分支已在其他工作树打开")
                : undefined
            }
            disabled={
              here
                ? !history
                : occupied
                  ? !tree || !openTree || pending
                  : !onBranch
            }
            onClick={here ? view : occupied ? open : () => act("switch")}
          >
            {primary}
          </ActionButton>
          <GitRowMenu label={"分支操作 " + name} entries={entries} />
        </div>
      </div>
    );
  }

  const Star = onlyStars ? StarFilledIcon : StarOutlineIcon;
  return (
    <>
      <GitListActions
        label="新建分支"
        disabled={pending}
        refresh={() =>
          void run(async () => {
            await query.refresh();
          })
        }
        add={
          onBranch ? () => onBranch({ mode: "create", branch: "" }) : undefined
        }
      />
      <section
        aria-label="分支列表"
        className="min-h-0 flex-1 overflow-auto px-2.5 text-ui-sm"
      >
        <GitListHeader
          columns={columns}
          labels={["分支", "关联分支"]}
          count={visible.length}
          total={sorted.length}
          filter={{ ...filter, active: filter.active || onlyStars }}
          values={(i) =>
            sorted.map((b) => (i ? association(b) || "未关联" : b.name))
          }
        />
        {error && (
          <p role="alert" className="break-all py-2 text-danger-ink">
            {error}
          </p>
        )}
        {!rows && !error && <p className="py-2 text-ink-mute">正在读取分支…</p>}
        {rows &&
          ["本地分支", "远程分支"].map((title, i) => {
            const group = visible.filter((b) => b.remote === !!i);
            return (
              <div key={title}>
                <div className="flex h-8 items-center border-b border-line text-ink-mute">
                  <NavigationRow
                    layout="compound"
                    aria-expanded={!collapsed[i]}
                    className="items-center gap-1 px-1"
                    onClick={() =>
                      collapse((state) =>
                        state.map((c, j) => (i === j ? !c : c)),
                      )
                    }
                  >
                    <ChevronRightIcon
                      className={
                        "ui-icon-14 transition-transform motion-reduce:transition-none " +
                        (collapsed[i] ? "" : "rotate-90")
                      }
                    />
                    {title} <span className="tabular-nums">{group.length}</span>
                  </NavigationRow>
                  {!i && query.favoriteBranch && (
                    <ActionButton
                      size="compact"
                      tone="ghost"
                      aria-pressed={onlyStars}
                      leadingIcon={
                        <Star
                          className={
                            "ui-icon-16 " + (onlyStars ? "text-warn-ink" : "")
                          }
                        />
                      }
                      onClick={() => starsOnly(!onlyStars)}
                    >
                      只看收藏
                    </ActionButton>
                  )}
                </div>
                {!collapsed[i] && group.slice(0, limit).map(renderRow)}
                {!collapsed[i] && group.length > limit && (
                  <ActionButton
                    size="compact"
                    tone="ghost"
                    onClick={() => more(limit + 100)}
                  >
                    显示更多{title}
                  </ActionButton>
                )}
              </div>
            );
          })}
        {rows && !visible.length && (
          <div className="flex items-center gap-2 py-3 text-ink-mute">
            {rows.length ? "未找到匹配的分支" : "暂无分支"}
            {(onlyStars || filter.active) && (
              <ActionButton
                size="compact"
                tone="ghost"
                onClick={() => {
                  filter.clear();
                  starsOnly(false);
                }}
              >
                清除筛选
              </ActionButton>
            )}
          </div>
        )}
      </section>
      {detail && (
        <ModalShell label="分支详情" onDismiss={() => show(undefined)}>
          <div className="space-y-3 break-all p-5 text-ui-sm">
            <h2 className="text-ui-lg font-semibold">分支详情</h2>
            <p>
              {detail.remote ? "远程分支" : "本地分支"} · {detail.name}
            </p>
            <p>关联分支 · {association(detail) || "—"}</p>
            {trackingHint(detail) && <p>{trackingHint(detail)}</p>}
            {related(detail).map(
              (b) => b.worktree && <p key={b.name}>工作树 · {b.worktree}</p>,
            )}
            <div className="flex justify-end">
              <ActionButton
                tone="secondary"
                size="dialog"
                onClick={() => show(undefined)}
              >
                关闭
              </ActionButton>
            </div>
          </div>
        </ModalShell>
      )}
    </>
  );
}
