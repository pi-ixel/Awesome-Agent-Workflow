import { useNarrowPanel } from "./useNarrowPanel.ts";
import { WorktreePicker } from "./WorktreePicker.tsx";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { ProjectService } from "../../project/service.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { HistoryCommand } from "../types.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { GitHistory } from "./GitHistory.tsx";
import { GitActions, type GitAssist } from "./GitActions.tsx";
import {
  isRemoteProjectPath,
  normalizePath,
  projectFolderPath,
  insidePath,
} from "../../../shared/panelPaths.ts";
import { BranchList } from "./GitEntry.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import {
  TreeBranch,
  treeChevronClass,
} from "../../../shared/ui/TreeMotion.tsx";
import type { GitChange, GitSnapshot } from "../../host/types.ts";
import { useProjectGit } from "./useProjectGit.ts";
import type {
  ProjectAnnotationEditor,
  ProjectWorkspace,
} from "../../project/service.ts";
import type { GitReviewReveal } from "./reviewNavigation.ts";
import type { GitService } from "../service.ts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import { FileEntryLabel } from "../../../shared/ui/file-icons/FileEntryLabel.tsx";
import {
  changeKey,
  createGitRevealCursor,
  reviewChanges,
  type GitRevealCursor,
} from "../review/review.ts";
import { createGitDiffCache } from "../diff/diffCache.ts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
} from "../../../shared/ui/icons.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { reviewRailWidths } from "../config.ts";
import { GitReviewDiff } from "./GitReviewDiff.tsx";
import { RefreshButton } from "../../../shared/ui/controls/RefreshButton.tsx";
import { GitLineStats } from "./GitLineStats.tsx";
import { gitAnnotationRevision } from "../review/annotationRevision.ts";
export { GitDiffView } from "./GitDiffView.tsx";

export function GitPanel({
  project,
  git,
  reveal,
  watchActivity,
  revealRequest,
  projectSelector,
  annotations,
  assist,
  busy,
  notify,
  sessions,
}: {
  sessions?: ProjectService["sessions"];
  assist?: GitAssist;
  busy?: (path: string) => boolean;
  notify?: (
    message: string,
    error: boolean,
    recovery?: { label: string; run: () => void },
  ) => void;
  project: string;
  git: GitService;
  reveal?: GitRevealCursor;
  watchActivity?: ProjectWorkspace["subscribeWorkspaceActivity"];
  revealRequest?: GitReviewReveal;
  projectSelector?: ReactNode;
  annotations?: { project: string; editor: ProjectAnnotationEditor };
}) {
  const [command, send] = useState<HistoryCommand>();
  const [localReveal] = useState(() => createGitRevealCursor());
  type Section =
    "changes" | "history" | "branches" | "stash" | "trees" | "remote";
  const initial = (r?: GitReviewReveal): Section =>
    r?.source === "history" ||
    r?.source === "branches" ||
    r?.source === "remote" ||
    r?.source === "stash"
      ? r.source
      : "changes";
  const [section, setSection] = useState<Section>(initial(revealRequest));
  const [reviewing, review] = useState(false);
  const [branchRequest, requestBranch] = useState<GitReviewReveal>();
  const [seen, setSeen] = useState(revealRequest);
  if (seen !== revealRequest) {
    requestBranch(undefined);
    setSeen(revealRequest);
    review(false);
    setSection(initial(revealRequest));
  }
  const result = useProjectGit(project, git.query, watchActivity);
  const query = result.query;
  const root = result.data?.repoRoot;
  const catalog = useRegisteredSnapshot(
    section === "trees" ? sessions?.catalog : undefined,
    (state) => state?.sessionsByPath,
  );
  const full = !!(
    root &&
    query.execute &&
    (!isRemoteProjectPath(project) || query.history)
  );
  const workspace = full && section === "changes" && !reviewing;
  const reviewProps = {
    project,
    git,
    revealCursor: reveal ?? localReveal,
    reveal: revealRequest?.source === "branches" ? undefined : revealRequest,
    onRefresh: result.refresh,
    annotations,
  };
  const tab = useCallback((next: Section) => {
    requestBranch(undefined);
    review(false);
    setSection(next);
  }, []);

  const folder = normalizePath(projectFolderPath(project));
  const relative =
    root && insidePath(root, folder)
      ? folder
          .slice(normalizePath(root).replace(/\/+$/, "").length)
          .replace(/^\/+|\/+$/g, "")
      : "";
  const historyFile = revealRequest?.file
    ? [relative, normalizePath(revealRequest.file)].filter(Boolean).join("/")
    : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col text-ui-base">
      {(projectSelector || (query.branches && result.data?.repoRoot)) && (
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-line px-2 py-1 [&>*]:shrink-0">
          {query.branches && (
            <SegmentedControl
              groupLabel="Git 工作区"
              appearance="underline"
              value={section}
              onChange={tab}
              options={[
                { value: "changes", label: "变更" },
                ...(query.history
                  ? [{ value: "history" as const, label: "提交历史" }]
                  : []),
                { value: "branches", label: "分支" },
                ...(full
                  ? [
                      { value: "stash" as const, label: "搁置" },
                      { value: "trees" as const, label: "工作树" },
                      { value: "remote" as const, label: "远程" },
                    ]
                  : []),
              ]}
            />
          )}
          {full && section === "changes" && (
            <ActionButton
              size="compact"
              className="ml-auto"
              tone="ghost"
              onClick={() => review(!reviewing)}
            >
              {reviewing ? "返回提交" : "审查"}
            </ActionButton>
          )}
          {!full && projectSelector}
        </div>
      )}
      {result.error && (
        <p role="alert" className="p-3 text-danger-ink">
          {result.error}
        </p>
      )}
      {result.watchError && (
        <p className="p-2 text-warn-ink">{result.watchError}</p>
      )}
      {result.data?.statsWarning && (
        <p role="status" className="p-2 text-ui-sm text-warn-ink">
          {result.data.statsWarning}
        </p>
      )}
      {query.execute &&
        result.data &&
        (root || !isRemoteProjectPath(project) || query.history) && (
          <GitActions
            assist={assist}
            section={full ? section : undefined}
            navigate={tab}
            projectSelector={projectSelector}
            workspace={
              workspace
                ? {
                    refresh: result.refresh,
                    untracked: revealRequest?.source === "untracked",
                    render: (change) => (
                      <GitReview
                        {...reviewProps}
                        single={change}
                        data={result.data!}
                      />
                    ),
                  }
                : undefined
            }
            stashTab={section === "stash"}
            command={command}
            consumed={send}
            key={JSON.stringify([project, result.data.repoRoot])}
            query={query}
            project={project}
            data={result.data}
            request={branchRequest ?? revealRequest}
            busy={busy}
            notify={notify}
          />
        )}
      {full && section === "trees" ? (
        <WorktreePicker
          key={project}
          embedded
          query={() => query}
          remote={isRemoteProjectPath(project)}
          sessions={catalog}
          busy={(path) =>
            !path ||
            !busy ||
            busy(path) ||
            Object.keys(catalog ?? {}).some(
              (p) => pathKey(projectFolderPath(p)) === pathKey(path) && busy(p),
            )
          }
          open={(path) => void sessions?.startNewSession(path)}
        />
      ) : workspace ||
        (full &&
          (section === "stash" || section === "remote")) ? null : section ===
          "history" &&
        root &&
        query.history ? (
        <GitHistory
          onCommand={query.execute ? send : undefined}
          key={JSON.stringify([project, revealRequest?.revision])}
          file={historyFile}
          blame={revealRequest?.blame}
          commit={revealRequest?.hash}
          query={query}
          revision={result.data}
        />
      ) : section === "branches" && query.branches && result.data?.repoRoot ? (
        <BranchList
          key={project}
          query={query}
          revision={result.data}
          onBranch={
            query.execute && (!isRemoteProjectPath(project) || query.history)
              ? (intent) =>
                  requestBranch((prev) => ({
                    revision: (prev?.revision ?? 0) - 1,
                    source: "branch",
                    intent,
                  }))
              : undefined
          }
        />
      ) : result.data ? (
        <GitReview {...reviewProps} data={result.data} />
      ) : (
        <div className="p-3">
          <RefreshButton key={project} onRefresh={result.refresh} />
          {result.loading && !result.data && (
            <p className="py-2">正在读取 Git 状态…</p>
          )}
        </div>
      )}
      {!!result.log?.length && (
        <Disclosure summary="操作日志">
          <div className="max-h-32 overflow-auto p-2 text-ui-sm">
            {result.log.map((item, i) => (
              <p
                key={i}
                className={item.ok ? "text-ink-faint" : "text-danger-ink"}
              >
                {item.command} ·{" "}
                {item.ok
                  ? "成功"
                  : item.detail.includes("结果未知")
                    ? "待核对"
                    : "失败"}{" "}
                · {item.ms} ms · 退出码 {item.exitCode ?? "—"} · {item.detail}
              </p>
            ))}
          </div>
        </Disclosure>
      )}
    </div>
  );
}

function GitReview({
  single,
  project,
  data,
  git,
  revealCursor,
  reveal,
  onRefresh,
  annotations,
}: {
  project: string;
  single?: GitChange;
  data: GitSnapshot;
  git: GitService;
  revealCursor: GitRevealCursor;
  reveal?: GitReviewReveal;
  onRefresh: () => Promise<void>;
  annotations?: { project: string; editor: ProjectAnnotationEditor };
}) {
  const [seenReveal, setSeenReveal] = useState(reveal);
  const [groups, setGroups] = useState({
    changes: true,
    untracked: reveal?.source === "untracked",
  });
  // 每次审阅入口请求都会递增 revision 并展开对应组。该组的
  // 文件树按波次重挂载并全量展开。工作台注册持有游标，GitPanel 在
  // 点胶囊时才首次挂载，若只看「挂载后 reveal 是否变化」，首次点击会被
  // seenReveal 的初始化吞掉（点胶囊永远不展开树的根因）；游标跨挂载
  // 存续，切页签回来（revision 未变）则不会把整理好的树重新摊开。
  const [revealWave, setRevealWave] = useState(() =>
    reveal !== undefined && reveal.revision > revealCursor.read()
      ? reveal.revision
      : 0,
  );
  const [openedUntracked, setOpenedUntracked] = useState<Set<string>>(
    new Set(),
  );
  const treeRef = useRef<HTMLElement>(null);
  const { ref: railLayout, narrow } = useNarrowPanel(single ? 0 : 680);
  const [drawer, toggle] = useState(false);
  const pendingLocation = useRef<string | null>(null);
  if (seenReveal !== reveal) {
    setSeenReveal(reveal);
    if (reveal) {
      setGroups((old) => ({
        ...old,
        [reveal.source === "untracked" ? "untracked" : "changes"]: true,
      }));
      if (reveal.revision > revealCursor.read()) {
        setRevealWave(reveal.revision);
      }
    }
  }
  const revealedGroup = reveal
    ? reveal.source === "untracked"
      ? "untracked"
      : "changes"
    : null;
  useLayoutEffect(() => {
    if (reveal) {
      revealCursor.consume(reveal.revision);
      treeRef.current
        ?.querySelector(
          `[data-git-group="${reveal.source === "untracked" ? "untracked" : "changes"}"]`,
        )
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [reveal, revealCursor]);
  // diff 默认收起（模型反馈）：expandedKey 指向谁就展开谁，其余一律收起
  const [opened, setExpanded] = useState<string | null>(null);
  const expanded = single ? changeKey(single) : opened;
  const [, setNavigation] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tracked = useMemo(() => reviewChanges(data, "changes"), [data]);
  const untracked = useMemo(() => reviewChanges(data, "untracked"), [data]);
  // 目录折叠只影响导航；正文保留当前阅读位置，未跟踪文件点击后才加入。
  const changes = useMemo(
    () =>
      single
        ? [single]
        : [
            ...tracked,
            ...untracked.filter((change) =>
              openedUntracked.has(changeKey(change)),
            ),
          ],
    [tracked, untracked, openedUntracked, single],
  );
  const [cacheState, setCacheState] = useState(() => ({
    data,
    project,
    git,
    cache: createGitDiffCache((change) => git.diff(project, change)),
  }));
  let cache = cacheState.cache;
  if (
    cacheState.data !== data ||
    cacheState.project !== project ||
    cacheState.git !== git
  ) {
    const keys = new Set(
      [...data.changes, ...(data.branchChanges ?? [])].map(changeKey),
    );
    const previous =
      cacheState.project === project && cacheState.git === git
        ? Object.fromEntries(
            Object.entries(cacheState.cache.getSnapshot()).filter(([key]) =>
              keys.has(key),
            ),
          )
        : {};
    cache = createGitDiffCache((change) => git.diff(project, change), previous);
    setCacheState({ data, project, git, cache });
  }
  const entries = useSyncExternalStore(cache.subscribe, cache.getSnapshot);
  useEffect(() => cache.retain(), [cache]);
  useEffect(() => {
    const selected =
      expanded && changes.find((change) => changeKey(change) === expanded);
    cache.request(selected ? [selected] : []);
  }, [cache, changes, expanded]);
  const expandedKey = expanded;
  // TanStack Virtual 自行维护测量状态，此组件不依赖 React Compiler 自动记忆化。
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: changes.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 36,
    overscan: 14,
    getItemKey: (index) => (changes[index] ? changeKey(changes[index]) : index),
  });
  const virtual = changes.length > 100;
  useLayoutEffect(() => {
    const key = pendingLocation.current;
    if (!key) return;
    const index = changes.findIndex((change) => changeKey(change) === key);
    if (index < 0) return;
    if (virtual) virtualizer.scrollToIndex(index, { align: "start" });
    else
      scrollRef.current
        ?.querySelector(`[data-review-index="${index}"]`)
        ?.scrollIntoView?.({ block: "start" });
    pendingLocation.current = null;
  });
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [virtualizer, expandedKey]);
  const renderChange = (index: number) => {
    const change = changes[index];
    if (!change) return null;
    const key = changeKey(change),
      entry = entries[key],
      isOpen = expandedKey === key;
    const lineStats =
      change.source !== "untracked"
        ? change
        : entry?.data?.untrackedLines !== undefined
          ? { ...change, added: entry.data.untrackedLines, removed: 0 }
          : undefined;
    const name = change.path.split("/").at(-1) ?? change.path;
    const directory = change.path.includes("/")
      ? change.path.slice(0, change.path.lastIndexOf("/"))
      : "";
    return (
      <div data-review-index={index}>
        {single ? (
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-base px-3 py-2 text-ui-sm">
            <span
              className="min-w-0 flex-1 truncate font-medium"
              data-hint={single.path}
            >
              {single.path}
            </span>
            <GitLineStats changes={[single]} />
          </div>
        ) : (
          <NavigationRow
            layout="compound"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "收起" : "展开"} ${change.path}`}
            data-hint={`${change.oldPath ? `${change.oldPath} → ` : ""}${change.path} · ${change.status}`}
            className={`sticky top-0 z-10 min-h-8 w-full items-center gap-3 rounded-flat! px-3 text-ui-base hover:bg-surface-hover ${isOpen ? "bg-surface-hover" : "bg-base"}`}
            onClick={() => {
              setExpanded(isOpen ? null : key);
            }}
          >
            <span className="min-w-0 flex-1 truncate">
              <span
                className={
                  change.source === "untracked" || change.source === "conflict"
                    ? "text-danger-ink"
                    : ""
                }
              >
                {name}
                {change.source === "conflict" ? " · 冲突" : ""}
              </span>
              <span className="ml-2 text-ink-subtlest">{directory}</span>
            </span>
            {lineStats && <GitLineStats changes={[lineStats]} />}
            <ChevronDownIcon
              className={`ui-icon-16 shrink-0 text-ink-soft transition-transform ${isOpen ? "rotate-180" : ""}`}
            />
          </NavigationRow>
        )}
        {isOpen && (
          <div className="border-b border-line">
            {(!entry || (entry.loading && !entry.model)) && (
              <p className="p-3 text-ink-soft">正在读取差异…</p>
            )}
            {entry?.error && (
              <p role="alert" className="p-3 text-danger-ink">
                {entry.model
                  ? `刷新失败，暂时显示上次内容：${entry.error}`
                  : entry.error}
              </p>
            )}
            {entry?.data?.notice && (
              <p className="p-3 text-warn-ink">{entry.data.notice}</p>
            )}
            {entry?.offsets && entry.data && (
              <div className="min-w-0 p-2">
                {entry.error ? (
                  <ActionButton
                    tone="secondary"
                    onClick={() => cache.page(change, 0)}
                  >
                    重新读取首块
                  </ActionButton>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionButton
                      tone="ghost"
                      disabled={entry.loading || entry.offsets.length === 1}
                      onClick={() => cache.page(change, -1)}
                    >
                      上一块
                    </ActionButton>
                    <span>第 {entry.offsets.length} 块</span>
                    <ActionButton
                      tone="ghost"
                      disabled={entry.loading || !entry.data.next}
                      onClick={() => cache.page(change, 1)}
                    >
                      下一块
                    </ActionButton>
                  </div>
                )}
                <pre
                  key={entry.offsets.length}
                  className="max-h-96 overflow-auto font-mono"
                >
                  {entry.data.patch}
                </pre>
              </div>
            )}
            {entry?.data &&
            (entry.data.beforeImage || entry.data.afterImage) ? (
              <div className="grid grid-cols-2 gap-2 p-3">
                {[entry.data.beforeImage, entry.data.afterImage].map(
                  (src, i) => {
                    const label = i === 0 ? "修改前" : "修改后";
                    return (
                      <figure key={label} className="min-w-0 text-center">
                        <figcaption className="text-ink-faint">
                          {label}
                        </figcaption>
                        {src &&
                        /^data:image\/(png|gif|jpeg|webp);base64,/.test(src) ? (
                          <img
                            className="mx-auto max-h-80 max-w-full object-contain"
                            alt={label}
                            src={src}
                          />
                        ) : (
                          <span>无预览</span>
                        )}
                      </figure>
                    );
                  },
                )}
              </div>
            ) : (
              entry?.model && (
                <GitReviewDiff
                  responsive
                  key={key}
                  model={entry.model}
                  annotations={
                    annotations && data.repoRoot && entry.data
                      ? {
                          ...annotations,
                          origin: {
                            kind: "git",
                            root: data.repoRoot,
                            file: change.path,
                            change: key,
                            target: project,
                          },
                          oldPath: change.oldPath ?? undefined,
                          revision: () =>
                            gitAnnotationRevision(change, entry.data!),
                        }
                      : undefined
                  }
                />
              )
            )}
          </div>
        )}
      </div>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {narrow && (
        <div className="flex border-b border-line p-1">
          <ActionButton
            size="compact"
            tone="secondary"
            aria-expanded={drawer}
            onClick={() => toggle(!drawer)}
          >
            {drawer ? "收起文件树" : "文件树"}
          </ActionButton>
        </div>
      )}
      <div
        ref={railLayout}
        className="relative flex min-h-0 min-w-0 flex-1"
        style={
          { "--git-review-rail-w": `${git.reviewRailWidth}px` } as CSSProperties
        }
      >
        <div
          ref={scrollRef}
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          aria-label="Git 变更文件列表"
        >
          {!data.repoRoot ? (
            <p className="p-4 text-ink-faint">此项目不是 Git 仓库</p>
          ) : changes.length === 0 ? (
            <p className="p-4 text-ink-faint">
              暂无已打开的差异；可从右侧选择文件
            </p>
          ) : virtual ? (
            <div
              className="relative"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((row) => (
                <div
                  key={row.key}
                  data-index={row.index}
                  ref={virtualizer.measureElement}
                  className="absolute left-0 w-full"
                  style={{ top: row.start }}
                >
                  {renderChange(row.index)}
                </div>
              ))}
            </div>
          ) : (
            changes.map((change, index) => (
              <div key={changeKey(change)}>{renderChange(index)}</div>
            ))
          )}
        </div>
        {!single && !narrow && (
          <ColumnResizer
            cssVarName="--git-review-rail-w"
            rootRef={railLayout}
            onCommitWidth={git.setReviewRailWidth}
            defaultWidthPx={reviewRailWidths.initial}
            minPx={reviewRailWidths.min}
            maxPx={reviewRailWidths.max}
            growDirection="start"
            label="调整差异视图与工作区更改栏"
          />
        )}
        {!single && (!narrow || drawer) && (
          <aside
            ref={treeRef}
            aria-label="Git 文件导航"
            className={
              "max-w-full shrink-0 overflow-auto border-l border-line bg-base p-2 " +
              (narrow ? "absolute inset-y-0 right-0 z-20 shadow-floating" : "")
            }
            style={{ width: "var(--git-review-rail-w, 256px)" }}
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="text-ink-faint">工作区更改</span>
              <div className="flex items-center gap-0.5">
                <RefreshButton key={project} onRefresh={onRefresh} />
              </div>
            </div>
            {(["changes", "untracked"] as const).map((group) => {
              const all = group === "changes" ? tracked : untracked;
              const isOpen = groups[group];
              const label =
                group === "changes" ? "Changes" : "Unversioned Files";
              return (
                <section key={group} data-git-group={group} className="mb-3">
                  <NavigationRow
                    layout="tree"
                    aria-label={label}
                    aria-expanded={isOpen}
                    className={
                      group === "untracked"
                        ? "flex-wrap text-danger-ink"
                        : "flex-wrap"
                    }
                    onClick={() =>
                      setGroups((old) => ({ ...old, [group]: !old[group] }))
                    }
                  >
                    <ChevronRightIcon
                      aria-hidden="true"
                      className={`ui-icon-12 ${treeChevronClass} ${isOpen ? "rotate-90" : ""}`}
                    />
                    <span>{label}</span>
                    <span>
                      ({new Set(all.map((change) => change.path)).size})
                    </span>
                    {group === "changes" && (
                      <span className="ml-auto">
                        <GitLineStats changes={all} />
                      </span>
                    )}
                  </NavigationRow>
                  <TreeBranch open={isOpen}>
                    <GitFileTree
                      key={`${group}-${group === revealedGroup ? revealWave : 0}`}
                      initiallyExpanded={
                        group === revealedGroup && revealWave > 0
                      }
                      changes={all}
                      selectedPath={
                        changes.find(
                          (change) => changeKey(change) === expandedKey,
                        )?.path
                      }
                      isUntracked={group === "untracked"}
                      onSelect={(path) => {
                        const change = all.find((item) => item.path === path);
                        if (!change) return;
                        const key = changeKey(change);
                        if (group === "untracked")
                          setOpenedUntracked((old) => new Set([...old, key]));
                        toggle(false);
                        setExpanded(key);
                        pendingLocation.current = key;
                        setNavigation((old) => old + 1);
                      }}
                    />
                  </TreeBranch>
                </section>
              );
            })}
          </aside>
        )}
      </div>
    </div>
  );
}

function toggleFolder(
  expanded: ReadonlySet<string>,
  setExpanded: (next: ReadonlySet<string>) => void,
  key: string,
): void {
  const next = new Set(expanded);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  setExpanded(next);
}

function GitFileTree({
  changes,
  selectedPath,
  onSelect,
  isUntracked,
  prefix = "",
  initiallyExpanded = false,
}: {
  changes: GitChange[];
  selectedPath?: string;
  onSelect: (path: string) => void;
  isUntracked: boolean;
  prefix?: string;
  /** 挂载即全量展开（悬浮卡点击波次的重挂载；逐层下传）。 */
  initiallyExpanded?: boolean;
}) {
  const folders = new Map<string, string[]>();
  const files: string[] = [];
  const [limit, showMore] = useState(80);
  for (const path of new Set(changes.map((change) => change.path))) {
    const tail = path.slice(prefix.length),
      slash = tail.indexOf("/");
    if (slash < 0) files.push(path);
    else {
      const name = tail.slice(0, slash);
      folders.set(name, [...(folders.get(name) ?? []), path]);
    }
  }
  // 单链目录合并（信息密度）：无直属文件且仅一个子目录的文件夹，与子
  // 目录合并为复合名（a/b/c）。循环到不再可合并。
  let compressing = true;
  while (compressing) {
    compressing = false;
    for (const [name, children] of [...folders]) {
      const childPrefix = `${prefix}${name}/`;
      const tails = children.map((p) => p.slice(childPrefix.length));
      // 全部子项仍是目录（无直属文件）且只有一条子链才可合并
      if (tails.every((t) => t.includes("/"))) {
        const segs = new Set(tails.map((t) => t.slice(0, t.indexOf("/"))));
        if (segs.size === 1) {
          folders.delete(name);
          folders.set(`${name}/${[...segs][0]}`, children);
          compressing = true;
          break;
        }
      }
    }
  }
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() =>
    initiallyExpanded
      ? new Set([...folders.keys()].map((name) => `${prefix}${name}`))
      : new Set(),
  );
  // 跳转波次的时序兜底：波次到达时数据可能还没来（空树消费不掉展开集），
  // 数据到达（folders.size 变化）后补一次全量展开；用户手动折叠后
  // waveApplied 已置位，后续数据刷新不再反复摊开。
  const [waveApplied, setWaveApplied] = useState(false);
  // 波次是 props 驱动的本组件状态迁移，同步调整可避免 effect 的级联渲染。
  if (initiallyExpanded && !waveApplied && folders.size > 0) {
    setWaveApplied(true);
    setExpanded(new Set([...folders.keys()].map((name) => `${prefix}${name}`)));
  }
  return (
    <div className="space-y-1">
      {[...folders].map(([name, children]) => {
        const isOpen = expanded.has(`${prefix}${name}`);
        return (
          <div key={name}>
            <NavigationRow
              layout="tree"
              aria-expanded={isOpen}
              data-hint={`${prefix}${name}`}
              onClick={() =>
                toggleFolder(expanded, setExpanded, `${prefix}${name}`)
              }
            >
              <FileEntryLabel name={name} folder={isOpen ? "open" : "closed"} />
            </NavigationRow>
            <TreeBranch open={isOpen}>
              <div className="ml-3 border-l border-line pl-2">
                <GitFileTree
                  changes={changes.filter((change) =>
                    children.includes(change.path),
                  )}
                  selectedPath={selectedPath}
                  prefix={`${prefix}${name}/`}
                  isUntracked={isUntracked}
                  onSelect={onSelect}
                  initiallyExpanded={initiallyExpanded}
                />
              </div>
            </TreeBranch>
          </div>
        );
      })}
      {files
        .filter((path, index) => index < limit || path === selectedPath)
        .map((path) => (
          <NavigationRow
            layout="tree"
            key={path}
            data-hint={path}
            aria-label={`定位 ${path}`}
            aria-current={selectedPath === path ? "true" : undefined}
            className={
              isUntracked ||
              changes.some((c) => c.path === path && c.source === "conflict")
                ? "text-danger-ink"
                : undefined
            }
            onClick={() => onSelect(path)}
          >
            <FileEntryLabel name={path.slice(prefix.length)} />
            {!isUntracked && (
              <GitLineStats changes={changes.filter((c) => c.path === path)} />
            )}
          </NavigationRow>
        ))}
      {files.length > limit && (
        <NavigationRow onClick={() => showMore(limit + 80)}>
          显示更多文件（剩余 {files.length - limit}）
        </NavigationRow>
      )}
    </div>
  );
}
