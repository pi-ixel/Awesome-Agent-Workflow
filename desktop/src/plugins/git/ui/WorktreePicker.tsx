import { sessionArchiveKey } from "../../project/service.ts";
import { pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { PageFilterSearch } from "../../../shared/ui/PageFilterControls.tsx";
import { ConfirmationDialog } from "../../../shared/ui/ConfirmationDialog.tsx";
import { WorktreeDialog } from "./WorktreeDialog.tsx";
import { GitRowMenu } from "./GitRowMenu.tsx";
import { useEffect, useState, useEffectEvent, useMemo, useRef } from "react";
import type { ProjectGitQuery } from "../types.ts";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ForkArrowIcon,
  GitBranchIcon,
  PlusIcon,
  RefreshIcon,
} from "../../../shared/ui/icons.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";

export function WorktreePicker({
  query,
  embedded = false,
  remote = false,
  open,
  busy,
  sessions,
  archived,
  agentKey,
  current,
  resume,
  viewChanges,
}: {
  viewChanges?: (path: string) => void;
  current?: string;
  archived?: ReadonlySet<string>;
  agentKey?: string | null;
  resume?: (project: string, id: string) => void;
  embedded?: boolean;
  remote?: boolean;
  busy?: (path: string) => boolean;
  sessions?: Readonly<
    Record<
      string,
      readonly {
        id: string;
        title: string;
        updatedAt: string | null;
        pendingFork?: { sessionId?: string };
      }[]
    >
  >;
  query: () => ProjectGitQuery;
  open: (path: string) => void;
}) {
  async function openTree(path: string, navigate = open) {
    if (!remote) {
      navigate(path);
      return;
    }
    if (!active?.execute) return;
    setPending(true);
    try {
      const r = await active.execute({ kind: "worktreeOpen", path });
      navigate(r.text);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const [active, setActive] = useState<ProjectGitQuery>();
  useEffect(() => active?.subscribe(() => {}), [active]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [details, update] = useState<Record<string, string>>({});
  const [confirm, ask] = useState("");
  async function inspect(path: string, size: boolean) {
    if (!active?.execute) return;
    setPending(true);
    setError("");
    try {
      const r = await active.execute({ kind: "worktreeInfo", path, size });
      update((old) => ({ ...old, [path]: r.text }));
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  async function remove(path: string) {
    ask("");
    if (!active?.execute || !busy || busy(treeProject(path))) {
      setError("会话运行中或状态不可用，不能移除");
      return;
    }
    setPending(true);
    setError("");
    try {
      await active.execute({ kind: "worktreeRemove", path });
      await load(active);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }
  const [projects, setProjects] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const treeProject = (path: string) =>
    remote ? (projects[path] ?? "") : path;
  const [trees, setTrees] = useState<string[]>([]);
  const loading = useRef<ProjectGitQuery | null>(null);
  async function load(q: ProjectGitQuery) {
    // The embedded view can mount its effect twice before the first read settles.
    if (loading.current === q) return;
    loading.current = q;
    if (!active) {
      setTrees([]);
      ask("");
      update({});
    }
    setActive(q);
    setPending(true);
    setError("");
    try {
      if (!q.execute) throw new Error("当前项目不支持工作树");
      const reply = await q.execute({ kind: "worktrees" });
      if (loading.current !== q) return;
      setProjects(reply.treeProjects ?? {});
      setTrees(reply.text.split("\0\0").filter(Boolean));
    } catch (e) {
      if (loading.current === q) setError(String(e));
    } finally {
      if (loading.current === q) {
        loading.current = null;
        setPending(false);
      }
    }
  }
  const [creating, createForm] = useState(false);
  const initialLoad = useEffectEvent(() => void load(query()));
  useEffect(() => {
    if (embedded) initialLoad();
  }, [embedded]);
  const [filter, search] = useState("");
  const [expanded, expand] = useState("");
  const expandedPicker = !!active;
  const related = useMemo(() => {
    const byPath = new Map<
      string,
      { project: string; id: string; title: string; updatedAt: string | null }[]
    >();
    if (!expandedPicker) return byPath;
    for (const [project, rows] of Object.entries(sessions ?? {})) {
      const key = pathKey(projectFolderPath(project));
      const items = byPath.get(key) ?? [];
      for (const row of rows)
        if (
          !row.pendingFork &&
          !archived?.has(sessionArchiveKey(project, row.id, agentKey))
        )
          items.push({ ...row, project });
      byPath.set(key, items);
    }
    for (const items of byPath.values())
      items.sort((a, b) =>
        (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
      );
    return byPath;
  }, [expandedPicker, sessions, archived, agentKey]);
  const rows = trees
    .map((record, index) => {
      const fields = record.split("\0");
      const path = fields[0]!.slice(9);
      const branch =
        fields.find((s) => s.startsWith("branch refs/heads/"))?.slice(18) ||
        "分离 HEAD";
      const key = pathKey(treeProject(path));
      return {
        path,
        branch,
        main: index === 0,
        here: !!current && pathKey(projectFolderPath(current)) === key,
        locked: fields.some((v) => v.startsWith("locked")),
        missing: fields.some((v) => v.startsWith("prunable")),
        items: related.get(key) ?? [],
      };
    })
    .filter((row) =>
      (row.branch + " " + row.path)
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    )
    .sort((a, b) => Number(b.here) - Number(a.here));
  const add = (
    <ActionButton
      size="compact"
      tone={embedded ? "secondary" : "ghost"}
      disabled={pending}
      onClick={() => {
        setError("");
        createForm(true);
      }}
      leadingIcon={<PlusIcon className="ui-icon-16" />}
    >
      创建工作树
    </ActionButton>
  );
  const columns =
    "grid grid-cols-[minmax(0,36%)_minmax(0,1fr)_8rem] @2xl:grid-cols-[minmax(0,35%)_minmax(0,1fr)_13rem] items-center gap-2 px-1 @2xl:px-2";
  return (
    <div
      className={
        embedded
          ? "min-h-0 flex-1 overflow-auto px-3 text-ui-sm @container"
          : "pl-8 text-ui-sm"
      }
    >
      {embedded ? (
        <div className="flex items-center gap-2 py-3">
          <h2 className="text-ui-base font-semibold">工作树</h2>
          <span className="mr-auto text-ink-mute">{trees.length}</span>
          <IconButton
            aria-label="刷新"
            data-hint="刷新"
            disabled={pending}
            onClick={() => active && void load(active)}
          >
            <RefreshIcon className="ui-icon-16" />
          </IconButton>
          {active?.execute && add}
        </div>
      ) : (
        <IconButton
          aria-label="工作树"
          data-hint="工作树"
          aria-expanded={!!active}
          className={
            "absolute right-2 top-2 focus-visible:opacity-100 group-hover/project:opacity-100 group-focus-within/project:opacity-100 [@media(hover:none)]:opacity-100 " +
            (active ? "" : "opacity-0")
          }
          disabled={pending}
          onClick={() => (active ? setActive(undefined) : void load(query()))}
        >
          <ForkArrowIcon className="ui-icon-16" />
        </IconButton>
      )}
      {active && (
        <div className="min-w-0">
          {embedded && (
            <>
              <PageFilterSearch
                compact
                className="mb-3 w-full"
                label="搜索分支或目录"
                placeholder="搜索分支或目录"
                value={filter}
                onChange={search}
              />
              <div
                className={
                  columns +
                  " hidden @min-[400px]:grid border-y border-line bg-surface-subtle h-8 text-ink-mute"
                }
              >
                <span>分支</span>
                <span>目录</span>
                <span className="text-right pr-2">状态与操作</span>
              </div>
            </>
          )}
          {!creating && error && (
            <p role="alert" className="break-all text-danger">
              {error}
            </p>
          )}
          {!trees.length && pending && (
            <span role="status">正在读取工作树…</span>
          )}
          {!rows.length && !pending && !error && (
            <p className="py-3 text-ink-mute">
              {filter ? "未找到匹配的工作树" : "暂无工作树"}
            </p>
          )}
          {rows.map(({ branch, path, here, main, locked, missing, items }) => {
            const project = treeProject(path);
            const running = !!project && busy?.(project);
            const recent = items[0];
            const canResume = embedded && recent && resume;
            const go = () =>
              canResume
                ? resume(recent.project, recent.id)
                : void openTree(path);
            const status = missing
              ? "目录失效"
              : locked
                ? "已锁定"
                : running
                  ? "会话运行中"
                  : "";
            const visible = expanded === path;
            return (
              <div className="border-b border-line" key={path}>
                <div
                  className={
                    "flex items-center hover:bg-hover pr-1 " +
                    (here ? "bg-accent-ink/10" : "")
                  }
                >
                  <NavigationRow
                    layout="compound"
                    className={
                      "min-h-11 py-2 items-center grid! gap-x-2 " +
                      (embedded
                        ? "grid-cols-[minmax(0,1fr)_auto] @min-[400px]:grid-cols-[minmax(0,37%)_minmax(0,1fr)_6rem] @2xl:grid-cols-[minmax(0,36%)_minmax(0,1fr)_11rem] px-1 @2xl:px-2"
                        : "grid-cols-[minmax(0,1fr)_auto] px-1")
                    }
                    disabled={pending || missing}
                    onClick={go}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <GitBranchIcon className="ui-icon-16 shrink-0 text-ink-mute" />
                      <span className="truncate font-medium" data-hint={branch}>
                        {branch}
                      </span>
                      {here && (
                        <span className="shrink-0 rounded-control bg-accent-ink/10 px-1 text-ui-xs text-accent-ink">
                          当前
                        </span>
                      )}
                      {main && (
                        <span
                          className={
                            "shrink-0 text-ink-mute " +
                            (embedded ? "hidden @2xl:inline" : "")
                          }
                        >
                          主工作树
                        </span>
                      )}
                    </span>
                    <span
                      className={
                        "truncate text-ink-mute " +
                        (embedded
                          ? "row-start-2 @min-[400px]:row-auto"
                          : "row-start-2")
                      }
                      data-hint={path}
                    >
                      {path}
                    </span>
                    <span
                      className={
                        "flex flex-wrap items-center justify-end gap-x-2 gap-y-1 col-start-2 row-start-1 row-span-2 " +
                        (embedded
                          ? "@min-[400px]:col-start-3 @min-[400px]:row-span-1"
                          : "")
                      }
                    >
                      {embedded && status && (
                        <span
                          className={
                            locked || missing ? "text-warn-ink" : "text-ok-ink"
                          }
                        >
                          ● {status}
                        </span>
                      )}
                      {!missing && (
                        <span className="rounded-control border border-line bg-surface px-2 py-1">
                          {canResume ? "继续会话" : "新建会话"}
                        </span>
                      )}
                    </span>
                  </NavigationRow>
                  <GitRowMenu
                    label={branch + " 更多操作"}
                    entries={[
                      {
                        id: "details",
                        label: visible ? "收起详情" : "查看详情",
                        disabled: pending,
                        onSelect: () => {
                          expand(visible ? "" : path);
                          if (!visible && !missing) void inspect(path, false);
                        },
                      },
                      {
                        id: "copy",
                        label: "复制目录路径",
                        onSelect: () =>
                          void navigator.clipboard
                            .writeText(path)
                            .catch(() => setError("复制目录路径失败")),
                      },
                      {
                        id: "open",
                        label: "新建会话",
                        disabled: pending || missing,
                        onSelect: () => void openTree(path),
                      },
                      ...(viewChanges
                        ? [
                            {
                              id: "changes",
                              label: "查看 Git 变更",
                              disabled: pending || missing,
                              onSelect: () => void openTree(path, viewChanges),
                            },
                          ]
                        : []),
                      ...(!main && !here && busy && !locked && !missing
                        ? [
                            {
                              id: "remove",
                              label: "移除工作树",
                              danger: true,
                              disabled: pending || running || !project,
                              onSelect: () => ask(path),
                            },
                          ]
                        : []),
                    ]}
                  />
                </div>
                {visible && (
                  <div className="space-y-1 break-all bg-surface-subtle p-3 text-ink-soft">
                    <p>{path}</p>
                    <p>
                      {items.length
                        ? "关联会话 · " + items.map((r) => r.title).join("、")
                        : "暂无关联会话"}
                      {recent?.updatedAt &&
                        " · 最近活动 " +
                          new Date(recent.updatedAt).toLocaleString()}
                    </p>
                    <p className="whitespace-pre-wrap">{details[path]}</p>
                    {!missing && (
                      <ActionButton
                        tone="secondary"
                        size="compact"
                        disabled={pending}
                        onClick={() => void inspect(path, true)}
                      >
                        统计大小
                      </ActionButton>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {!embedded && active.execute && add}
          {creating && (
            <WorktreeDialog
              active={active}
              remote={remote}
              open={open}
              close={(changed) => {
                createForm(false);
                if (changed && embedded) void load(active);
              }}
            />
          )}
          {confirm && (
            <ConfirmationDialog
              label="移除工作树"
              title="移除工作树？"
              confirmLabel="确认移除"
              onCancel={() => ask("")}
              onConfirm={() => void remove(confirm)}
            >
              <p className="break-all">
                将删除目录 {confirm}，保留分支和会话记录。
              </p>
            </ConfirmationDialog>
          )}
        </div>
      )}
    </div>
  );
}
