import { RefreshButton } from "../../../shared/ui/controls/RefreshButton.tsx";
import { ListContext } from "./useGitFilters.ts";
import { GitListSlot } from "./GitList.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { useState, useEffect, useContext } from "react";
import type { ProjectGitQuery, GitOperation, BranchIntent } from "../types.ts";
import type { GitBranch, GitSnapshot } from "../../host/types.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import {
  ContextMenu,
  type ContextMenuEntry,
} from "../../../shared/ui/ContextMenu.tsx";
import {
  GitBranchIcon,
  ChevronDownIcon,
  FolderGlyph,
  EllipsisIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowDownToLineIcon,
  PlusIcon,
  ForkArrowIcon,
  CloudIcon,
  CheckIcon,
  RefreshIcon,
  PanelRightOpenIcon,
  PanelRightCloseIcon,
  WorkflowIcon,
  ArchiveRestoreIcon,
} from "../../../shared/ui/icons.tsx";
import { pathName, projectFolderPath } from "../../../shared/panelPaths.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import { GitBatch } from "./GitBatch.tsx";

export type GitDirectories = {
  paths: readonly string[];
  select: (path: string) => void;
  query: (path: string) => ProjectGitQuery;
};
type Props = {
  navigate?: (page: "branches" | "trees" | "remote" | "stash") => void;
  directories?: GitDirectories;
  project: string;
  data: GitSnapshot;
  query: ProjectGitQuery;
  pending: boolean;
  busy?: (p: string) => boolean;

  start: (op: GitOperation, intent?: BranchIntent) => void;
  drawer?: boolean;
  toggle: () => void;
};
export function GitToolbar(props: Props) {
  const d = props.directories;
  return d && d.paths.length > 1 ? (
    <GitBatch
      paths={d.paths}
      query={d.query}
      busy={props.busy}
      trigger={(open) => <Toolbar {...props} batch={open} />}
    />
  ) : (
    <Toolbar {...props} />
  );
}
function Toolbar({
  navigate,
  directories,
  project,
  data,
  query,
  pending,
  start,

  drawer,
  toggle,
  batch,
}: Props & { batch?: () => void }) {
  const { extra, compact } = useContext(ListContext) ?? {};
  const [menu, set] = useState<{
    kind: "dir" | "refs" | "more";
    anchor: HTMLElement;
  }>();
  const [refs, save] = useState<readonly GitBranch[]>();
  const [error, fail] = useState("");
  const dismiss = () => set(undefined);
  function open(kind: NonNullable<typeof menu>["kind"], anchor: HTMLElement) {
    if (menu?.kind === kind) return dismiss();
    if (kind === "refs") {
      save(undefined);
      fail("");
    }
    set({ kind, anchor });
  }
  useEffect(() => {
    if (menu?.kind !== "refs" || !query.branches) return;
    let live = true;
    void query.branches().then(
      (r) => {
        if (live) save(r);
      },
      (e) => {
        if (live) fail(describeUnknownError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [menu, query]);
  const projectPaths = directories?.paths.length
    ? directories.paths
    : [project];
  const folder = (p: string) =>
    pathName(projectFolderPath(p)) || projectFolderPath(p);
  const entries: ContextMenuEntry[] = [];

  const sep = () => entries.push({ type: "separator" });
  const icon = "ui-icon-16";
  if (menu?.kind === "dir") {
    for (const path of projectPaths)
      entries.push({
        id: path,
        label: folder(path),
        description: projectFolderPath(path),
        radio: true,
        selected: path === project,
        onSelect: () => directories?.select(path),
      });
    if (navigate) {
      sep();
      entries.push({
        id: "trees",
        label: "查看全部工作树",
        icon: <ForkArrowIcon className={icon} />,
        onSelect: () => navigate("trees"),
      });
      if (query.treeSettings)
        entries.push({
          id: "tree",
          label: "创建工作树",
          icon: <PlusIcon className={icon} />,
          onSelect: () => start("branch", { mode: "worktree", branch: "" }),
        });
      entries.push({
        id: "remote",
        label: "远程仓库",
        icon: <CloudIcon className={icon} />,
        onSelect: () => navigate("remote"),
      });
    }
  } else if (menu?.kind === "refs") {
    const branches = refs ?? [];
    const locals = new Set(
      branches.filter((r) => !r.remote).map((r) => r.name),
    );
    const duplicate = new Set(
      branches.filter((r) => r.remote && locals.has(r.name)).map((r) => r.name),
    );
    const quick = new Set([
      data.branch,
      ...(query.branchGroups?.().recent ?? []),
    ]);
    const ranks = new Map([...quick].map((name, index) => [name, index]));
    const rank = (r: GitBranch) => ranks.get(r.name) ?? quick.size;
    for (const r of [...branches].sort((a, b) => rank(a) - rank(b))) {
      const { name } = r;
      const source = r.remote ? "remote" : "local";
      if (r.current && navigate) continue;
      entries.push({
        id: source + ":" + name,
        icon: r.remote ? (
          <CloudIcon className={icon} />
        ) : (
          <GitBranchIcon className={icon} />
        ),
        label: duplicate.has(name)
          ? name + (r.remote ? " · 远程" : " · 本地")
          : name,
        isLabelSingleLine: true,
        selected: r.current,
        disabled: !!r.occupied && !r.current,
        description: r.current
          ? "当前分支"
          : r.occupied
            ? "工作树占用"
            : undefined,
        onSelect: () => {
          if (!r.current) {
            query.visitBranch?.(name);
            start("branch", { mode: "switch", branch: name, source });
          }
        },
      });
    }
  } else if (menu) {
    if (extra?.length) entries.push(...extra, { type: "separator" });
    const op = (id: GitOperation, label: string, Icon: typeof ArrowUpIcon) =>
      entries.push({
        id,
        label,
        icon: <Icon className={icon} />,
        onSelect: () => start(id),
      });
    if (data.operation) op("resume", "恢复操作", ArchiveRestoreIcon);
    if (data.changes.some((c) => c.source === "conflict"))
      op("conflicts", "解决冲突", WorkflowIcon);
    if (entries.length) sep();
    op("push", "推送", ArrowUpIcon);
    op("pull", "拉取", ArrowDownIcon);
    op("fetch", "获取远程更新", ArrowDownToLineIcon);
    sep();
    entries.push({
      id: "new",
      label: "新建分支",
      icon: <PlusIcon className={icon} />,
      onSelect: () => start("branch", { mode: "create", branch: "" }),
    });
    if (query.treeSettings)
      entries.push({
        id: "tree",
        label: "创建工作树",
        icon: <ForkArrowIcon className={icon} />,
        onSelect: () => start("branch", { mode: "worktree", branch: "" }),
      });
    sep();
    if (batch)
      entries.push({
        id: "batch",
        label: "批量操作",
        icon: <WorkflowIcon className={icon} />,
        onSelect: batch,
      });
    if (navigate)
      entries.push({
        id: "stash",
        label: "临时保存",
        icon: <ArchiveRestoreIcon className={icon} />,
        onSelect: () => navigate("stash"),
      });
    op("remote", "远程仓库", CloudIcon);
    sep();
    op("reset", "回退", ArchiveRestoreIcon);
    entries.push({
      id: "refresh",
      label: "刷新",
      icon: <RefreshIcon className={icon} />,
      onSelect: () => void query.refresh(),
    });
  }
  const r = menu?.anchor.getBoundingClientRect();
  return (
    <div className="flex flex-1 min-w-0 items-center gap-1 text-ui-sm @max-[380px]:gap-0">
      {compact ? (
        <>
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            aria-label={"目录 " + folder(project)}
            data-hint={projectFolderPath(project)}
            aria-expanded={menu?.kind === "dir"}
            disabled={pending}
            onClick={(e) => open("dir", e.currentTarget)}
          >
            <FolderGlyph className="ui-icon-16" />
          </IconButton>
          <IconButton
            appearance="toolbar"
            iconSize="compact"
            aria-label={"选择分支 " + data.branch}
            data-hint={data.branch || "分离 HEAD"}
            aria-expanded={menu?.kind === "refs"}
            disabled={pending}
            onClick={(e) => open("refs", e.currentTarget)}
          >
            <GitBranchIcon className="ui-icon-16" />
          </IconButton>
          <span className="flex-1" />
        </>
      ) : (
        <>
          <ActionButton
            tone="ghost"
            size="compact"
            labelOverflow="truncate"
            className="min-w-0 max-w-[43%] shrink!"
            data-hint={projectFolderPath(project)}
            aria-label={"目录 " + folder(project)}
            aria-expanded={menu?.kind === "dir"}
            disabled={pending}
            leadingIcon={<FolderGlyph className="ui-icon-16" />}
            trailingIcon={<ChevronDownIcon className="ui-icon-12" />}
            onClick={(e) => open("dir", e.currentTarget)}
          >
            {folder(project)}
          </ActionButton>
          <span className="h-4 w-px shrink-0 bg-line" />
          <ActionButton
            tone="ghost"
            size="compact"
            labelOverflow="truncate"
            className="mr-auto min-w-0 shrink!"
            data-hint={[data.branch, data.upstream].filter(Boolean).join(" → ")}
            aria-label={"选择分支 " + data.branch}
            aria-expanded={menu?.kind === "refs"}
            disabled={pending}
            leadingIcon={<GitBranchIcon className="ui-icon-14" />}
            trailingIcon={<ChevronDownIcon className="ui-icon-12" />}
            onClick={(e) => open("refs", e.currentTarget)}
          >
            {data.branch || "分离 HEAD"}
          </ActionButton>
        </>
      )}
      <GitListSlot />
      {drawer !== undefined && (
        <RefreshButton
          iconSize="compact"
          key={project}
          disabled={pending}
          onRefresh={() => query.refresh()}
        />
      )}
      {drawer !== undefined && (
        <IconButton
          appearance="toolbar"
          iconSize="compact"
          aria-label="文件与提交"
          aria-expanded={drawer}
          onClick={toggle}
        >
          {drawer ? (
            <PanelRightCloseIcon className="ui-icon-16" />
          ) : (
            <PanelRightOpenIcon className="ui-icon-16" />
          )}
        </IconButton>
      )}
      <IconButton
        appearance="toolbar"
        iconSize="compact"
        aria-label="更多"
        aria-expanded={menu?.kind === "more"}
        data-hint="更多"
        disabled={pending}
        onClick={(e) => open("more", e.currentTarget)}
      >
        <EllipsisIcon className="ui-icon-16" />
      </IconButton>
      {menu && r && (
        <ContextMenu
          label={
            menu.kind === "refs"
              ? "切换分支"
              : menu.kind === "dir"
                ? "选择目录"
                : "更多 Git 操作"
          }
          variant={menu.kind === "refs" && navigate ? "grouped" : "menu"}
          entries={entries}
          closing={false}
          trigger={menu.anchor}
          placement={{
            x: menu.kind === "more" ? r.right : r.left,
            y: r.bottom + 4,
            side: "bottom",
            align: menu.kind === "more" ? "end" : "start",
          }}
          onDismiss={dismiss}
          header={
            menu.kind === "refs" && navigate ? (
              <div className="flex flex-col text-ui-sm">
                <ActionButton
                  align="start"
                  tone="menu"
                  size="compact"
                  leadingIcon={<PlusIcon className={icon} />}
                  onClick={() => {
                    dismiss();
                    start("branch", { mode: "create", branch: "" });
                  }}
                >
                  新建分支
                </ActionButton>
                <ActionButton
                  align="start"
                  leadingIcon={<GitBranchIcon className={icon} />}
                  tone="menu"
                  size="compact"
                  onClick={() => {
                    dismiss();
                    navigate("branches");
                  }}
                >
                  查看全部分支
                </ActionButton>
                <div className="mt-1 border-t border-border px-2 pt-2 pb-1 text-ink-mute">
                  当前分支
                </div>
                <div className="flex min-h-8 items-center gap-2 px-2 text-ui-base/relaxed">
                  <CheckIcon className="ui-icon-16 shrink-0 text-ink-mute" />
                  <span className="truncate" data-hint={data.branch}>
                    {data.branch || "分离 HEAD"}
                  </span>
                </div>
                <div className="px-2 py-1 text-ink-mute">其他分支</div>
              </div>
            ) : undefined
          }
          search={
            menu.kind === "refs"
              ? {
                  label: "搜索分支",
                  loading: !refs && !error,
                  emptyLabel: error || (refs ? "暂无分支" : "正在读取分支…"),
                  noMatchesLabel: "没有匹配的分支",
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
