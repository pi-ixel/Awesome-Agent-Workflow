import { GitFileGrouping } from "./GitFileGrouping.tsx";
import { GitDrawer } from "./GitDrawer.tsx";
import {PatchBody} from "./GitOutput.tsx";
import { ArrowLeftIcon } from "../../../shared/ui/icons.tsx";
import { GitListProvider } from "./GitList.tsx";
import type { ReviewSelection } from "./useReviewCommit.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import type { GitDirectories } from "./GitToolbar.tsx";
import { useNarrowPanel } from "./useNarrowPanel.ts";
import { WorktreePicker } from "./WorktreePicker.tsx";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { ProjectService } from "../../project/service.ts";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import {
  usePanelLocation,
  usePanelScroll,
} from "../../../shared/ui/panelLocation.ts";
import type { HistoryCommand } from "../types.ts";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { GitHistory } from "./GitHistory.tsx";
import { PickFiles, type ReviewControls } from "./GitWorkspace.tsx";
import { GitActions, type GitAssist } from "./GitActions.tsx";
import {
  isRemoteProjectPath,
  normalizePath,
  projectFolderPath,
  insidePath,
} from "../../../shared/panelPaths.ts";
import { BranchPanel } from "./BranchPanel.tsx";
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
  Maximize2Icon,
  XIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "../../../shared/ui/icons.tsx";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { reviewRailWidths } from "../config.ts";
import { GitImageDiff, GitReviewDiff } from "./GitReviewDiff.tsx";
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
  visible=true,
  directories,
  projectSelector,
  annotations,
  assist,
  busy,
  notify,
  sessions,
  viewChanges,
}: {
  viewChanges?: (path:string)=>void;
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
  visible?: boolean;
  directories?: GitDirectories;
  projectSelector?: ReactNode;
  annotations?: { project: string; editor: ProjectAnnotationEditor };
}) {
  const [treeVersion, refreshTrees] = useState(0);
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
  const location = usePanelLocation();
  const [section, setSection] = useState<Section>(() => {
    const saved = location?.read("section/" + project);
    if (
      !revealRequest &&
      (saved === "history" ||
        saved === "branches" ||
        saved === "stash" ||
        saved === "trees" ||
        saved === "remote")
    )
      return saved;
    return initial(revealRequest);
  });
  useEffect(() => {
    location?.save("section/" + project, section);
  }, [location, project, section]);
  const [current, requestBranch] = useState(revealRequest);
  const [seen, setSeen] = useState(revealRequest);
  if (seen !== revealRequest) {
    requestBranch(revealRequest);
    setSeen(revealRequest);
    setSection(initial(revealRequest));
  }
  const result = useProjectGit(project, git.query, watchActivity);
  const query = result.query;
  useEffect(() => {
    if (location?.read("change/" + project) && query.getSnapshot().data)
      void query.refresh();
  }, [location, project, query]);
  const root = result.data?.repoRoot;
  const sessionCatalog = useRegisteredSnapshot(
    section === "trees" ? sessions?.catalog : undefined,
    (state) => state,
  );
  const catalog = sessionCatalog?.sessionsByPath;
  const archived = useRegisteredSnapshot(
    section === "trees" ? sessions?.archive : undefined,
    (state) => state?.archivedSessions,
  );
  const full = !!(
    root &&
    query.execute &&
    (!isRemoteProjectPath(project) || query.history)
  );
  const workspace = full && section === "changes";
  const reviewProps = {
    project,
    git,
    revealCursor: reveal ?? localReveal,
    reveal: current?.source === "changes" || current?.source === "untracked" ? current : undefined,
    onRefresh: result.refresh,
    annotations,
  };
  const tab = useCallback((next: Section) => {
    requestBranch(undefined);
    setSection(next);
  }, []);

  const folder = normalizePath(projectFolderPath(project));
  const relative =
    root && insidePath(root, folder)
      ? folder
          .slice(normalizePath(root).replace(/\/+$/, "").length)
          .replace(/^\/+|\/+$/g, "")
      : "";
  const historyFile = current?.source === "history" && current.file
    ? [relative, normalizePath(current.file)].filter(Boolean).join("/")
    : undefined;
  const [main, rememberMain] = useState<"changes" | "history">("changes");
  if ((section === "changes" || section === "history") && main !== section) rememberMain(section);
  const navigation = query.branches && (
    <SegmentedControl
      groupLabel="Git 工作区"
      appearance="sliding-underline"
      value={full ? main : section}
      onChange={tab}
      options={[
        { value: "changes", label: "变更" },
        ...(query.history
          ? [{ value: "history" as const, label: "提交历史" }]
          : []),
        ...(!full ? [{ value: "branches" as const, label: "分支" }] : []),
      ]}
    />
  );
  const secondary = {
    branches: "分支", trees: "工作树", remote: "远程仓库", stash: "临时保存",
  };
  return (
    <GitListProvider project={project}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {!full && (projectSelector || (query.branches && result.data?.repoRoot)) && (
          <div className="flex shrink-0 items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-line px-2 [&>*]:shrink-0 @max-[450px]:[&>[role=group]]:gap-2 @max-[365px]:[&>[role=group]]:gap-0 @max-[365px]:px-0">
            {navigation}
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
              onTreeCreated={()=>refreshTrees(n=>n+1)}
              openTree={sessions ? path=>void sessions.startNewSession(path) : undefined}
              assist={assist}
              section={full ? section : undefined}
              navigate={tab}
              navigation={full ? navigation : undefined}
              contextBar={full && section !== "changes" && section !== "history" && (
                <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1 text-ui-sm">
                  <ActionButton size="compact" tone="ghost" leadingIcon={<ArrowLeftIcon className="ui-icon-14" />} aria-label={main==="changes"?"返回变更":"返回提交历史页"} onClick={()=>tab(main)}>返回</ActionButton>
                  <strong>{secondary[section]}</strong>
                </div>
              )}
              directories={directories}
              workspace={
                workspace
                  ? {
                      render: (controls) => (
                        <GitReview
                          {...reviewProps}
                          controls={controls}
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
              visible={visible}
              request={current}
              busy={busy}
              notify={notify}
            />
          )}
        {full && section === "trees" ? (
          <WorktreePicker
            key={JSON.stringify([project,treeVersion])}
            embedded
            query={() => query}
            remote={isRemoteProjectPath(project)}
            viewChanges={viewChanges ? path=>{tab("changes");viewChanges(path)} : undefined}
            current={isRemoteProjectPath(project) ? project : root || project}
            resume={sessions ? (path, id) => {
              // 和项目树共用历史会话入口。指定通知归属会限制为只能聚焦仍在运行的会话。
              void sessions.openSessionFromEntry(path, id)
                .catch((e:unknown) => notify?.(String(e), true));
            } : undefined}
            archived={archived}
            agentKey={sessionCatalog?.agentKey}
            sessions={catalog}
            busy={(path) =>
              !path ||
              !busy ||
              busy(path) ||
              Object.keys(catalog ?? {}).some(
                (p) =>
                  pathKey(projectFolderPath(p)) === pathKey(path) && busy(p),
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
            resume={!current}
            inline={full}
            onCommand={query.execute ? send : undefined}
            key={JSON.stringify([project, current?.revision])}
            initialBranch={current?.historyBranch}
            file={historyFile}
            blame={current?.blame}
            commit={current?.hash}
            query={query}
            revision={result.data}
          />
        ) : section === "branches" &&
          query.branches &&
          result.data?.repoRoot ? (
          <BranchPanel
            notify={notify}
            key={project}
            remote={isRemoteProjectPath(project)}
            openTree={sessions ? async (path) => { await sessions.startNewSession(path); } : undefined}
            history={query.history ? (historyBranch) => {
              requestBranch({ revision: 0, source: "history", historyBranch });
              setSection("history");
            } : undefined}
            query={query}
            revision={result.data}
            onBranch={
              query.execute && (!isRemoteProjectPath(project) || query.history)
                ? (intent) =>
                    requestBranch({
                      revision: 0,
                      source: "branch",
                      intent,
                    })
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
      </div>
      {(full || !!result.log?.length) && (
        <div className="shrink-0 border-t border-line bg-base px-2 py-1">
          <Disclosure summary="操作日志">
            <div className="max-h-32 overflow-auto p-2 text-ui-sm">
              {!result.log?.length && (
                <p className="text-ink-faint">暂无操作记录</p>
              )}
              {result.log?.map((item, i) => (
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
        </div>
      )}
    </GitListProvider>
  );
}

// 箭头和复选框随界面字号缩放，文字起点始终给两个图标及点击间距留位。
const treeTextInset = "pl-[calc(var(--ui-icon-unit)*26+10px)]!";

function GitReview({
  controls,
  project,
  data,
  git,
  revealCursor,
  reveal,
  onRefresh,
  annotations,
}: {
  project: string;
  controls?: ReviewControls;
  data: GitSnapshot;
  git: GitService;
  revealCursor: GitRevealCursor;
  reveal?: GitReviewReveal;
  onRefresh: () => Promise<void>;
  annotations?: { project: string; editor: ProjectAnnotationEditor };
}) {
  const location = usePanelLocation();
  const slot = "change/" + project;
  const [restored] = useState(() =>
    reveal ? undefined : location?.read(slot),
  );
  const [seenReveal, setSeenReveal] = useState(reveal);
  const [groups, setGroups] = useState({
    staged: true,
    changes: true,
    untracked:
      reveal?.source === "untracked" || !!restored?.startsWith("untracked:"),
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
    new Set(restored ? [restored] : []),
  );
  const treeRef = useRef<HTMLElement>(null);
  const { ref: railLayout, narrow: measured } = useNarrowPanel(680);
  const [grouped, setGrouped] = useState(true);
  const [openTree, showTree] = useState(false);
  const narrow = controls?.narrow ?? measured,
    drawer = controls?.drawer ?? openTree,
    toggle = controls?.toggle ?? showTree;
  const showRail = controls || narrow ? drawer : true;
  const selection = controls?.selection;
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
  const [expandedKey, setExpanded] = useState<string | null>(restored || null);
  useEffect(() => {
    location?.save(slot, expandedKey ?? "");
  }, [location, slot, expandedKey]);
  const [, setNavigation] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const tracked = useMemo(() => reviewChanges(data, "changes"), [data]);
  const untracked = useMemo(() => reviewChanges(data, "untracked"), [data]);
  // 目录折叠只影响导航；正文保留当前阅读位置，未跟踪文件点击后才加入。
  const changes = useMemo(
    () => [
      ...tracked,
      ...untracked.filter((change) => openedUntracked.has(changeKey(change))),
    ],
    [tracked, untracked, openedUntracked],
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
  usePanelScroll(
    scrollRef,
    slot + "/scroll",
    !expandedKey || !!entries[expandedKey]?.model,
  );
  useEffect(() => cache.retain(), [cache]);
  useEffect(() => {
    const selected =
      expandedKey &&
      changes.find((change) => changeKey(change) === expandedKey);
    cache.request(selected ? [selected] : []);
  }, [cache, changes, expandedKey]);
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
        <div
          className={`sticky top-0 z-10 flex items-center gap-1 px-2 ${isOpen ? "bg-surface-hover" : "bg-base"}`}
        >
          {selection && (
            <PickFiles
              inline
              selection={selection}
              files={[change]}
              name={"选择差异 " + key}
            />
          )}
          <NavigationRow
            layout="compound"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? "收起" : "展开"} ${change.path}`}
            data-hint={`${change.oldPath ? `${change.oldPath} → ` : ""}${change.path} · ${change.status}`}
            className={`min-h-8 min-w-0 flex-1 items-center gap-2 rounded-flat! px-1 text-ui-base hover:bg-surface-hover ${isOpen ? "bg-surface-hover" : "bg-base"}`}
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
                {selection && change.source === "staged" ? " · 已暂存" : ""}
                {change.source === "conflict" ? " · 冲突" : ""}
              </span>
              <span className="ml-2 text-ink-subtlest">{directory}</span>
            </span>
            {lineStats && <GitLineStats changes={[lineStats]} />}
            <ChevronDownIcon
              className={`ui-icon-16 shrink-0 text-ink-soft transition-transform ${isOpen ? "rotate-180" : ""}`}
            />
          </NavigationRow>
        </div>
        {isOpen && (
          <div className="border-b border-line">
            {selection?.block(change) && (
              <p className="bg-surface px-3 py-1 text-ui-sm text-ink-mute">
                {selection.block(change)}
              </p>
            )}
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
                  <ActionButton size="compact"
                    tone="secondary"
                    onClick={() => cache.page(change, 0)}
                  >
                    重新读取首块
                  </ActionButton>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionButton size="compact"
                      tone="ghost"
                      disabled={entry.loading || entry.offsets.length === 1}
                      onClick={() => cache.page(change, -1)}
                    >
                      上一块
                    </ActionButton>
                    <span>第 {entry.offsets.length} 块</span>
                    <ActionButton size="compact"
                      tone="ghost"
                      disabled={entry.loading || !entry.data.next}
                      onClick={() => cache.page(change, 1)}
                    >
                      下一块
                    </ActionButton>
                  </div>
                )}
                <PatchBody fragment patch={entry.data.patch}/>
              </div>
            )}
            {entry?.data &&
            (entry.data.beforeImage || entry.data.afterImage) ? (
              <GitImageDiff before={entry.data.beforeImage} after={entry.data.afterImage} />
            ) : (
              entry?.model && (
                <GitReviewDiff
                  responsive
                  key={key}
                  model={entry.model}
                  pick={
                    selection &&
                    !selection.block(change) &&
                    change.source !== "untracked" &&
                    entry.data &&
                    !entry.data.notice
                      ? {
                          file: change,
                          selection,
                          patch: entry.data.patch,
                          // 缓存保留上一版差异时也保留勾选栏，等新内容验证后再允许选择。
                          stale: entry.loading || !!entry.error,
                        }
                      : undefined
                  }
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
      {!controls && narrow && (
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
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
        style={
          { "--git-review-rail-w": `${git.reviewRailWidth}px` } as CSSProperties
        }
      >
        <div
          ref={scrollRef}
          className="min-h-0 min-w-0 flex-1 overflow-auto [scrollbar-gutter:stable]"
          aria-label="Git 变更文件列表"
        >
          {expandedKey &&
            !changes.some((item) => changeKey(item) === expandedKey) && (
              <div role="alert" className="p-3 text-ink-soft">
                原差异已不存在（{expandedKey}）
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() => void onRefresh().catch(() => {})}
                >
                  重试
                </ActionButton>
                <ActionButton
                  tone="ghost"
                  size="compact"
                  onClick={() => setExpanded(null)}
                >
                  关闭
                </ActionButton>
              </div>
            )}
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
        {!narrow && showRail && (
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
        {controls && narrow && drawer && (
          <div
            className="absolute inset-0 z-10 bg-scrim"
            onClick={() => toggle(false)}
          />
        )}
        <GitDrawer
          open={showRail}
          overlay={narrow}
          drawerRef={treeRef}
          label="Git 文件导航"
          width={narrow ? "min(95%, 340px)" : "min(48%, var(--git-review-rail-w, 300px))"}
        >
            <div
              className="flex min-h-0 flex-1 flex-col p-2"
              aria-label={selection ? "变更与提交" : undefined}
            >
              <div className="mb-1 flex items-center justify-between">
                <span className="text-ink-faint">工作区更改</span>
                <div className="flex items-center gap-0.5">
                  <GitFileGrouping grouped={grouped} toggle={() => setGrouped(!grouped)} />
                  {controls?.zoom && (
                    <IconButton
                      appearance="toolbar"
                      iconSize="compact"
                      aria-label="放大变更"
                      onClick={controls.zoom}
                    >
                      <Maximize2Icon className="ui-icon-14" />
                    </IconButton>
                  )}
                  {controls && narrow && (
                    <IconButton
                      appearance="toolbar"
                      iconSize="compact"
                      aria-label="关闭文件树"
                      onClick={() => toggle(false)}
                    >
                      <XIcon className="ui-icon-14" />
                    </IconButton>
                  )}
                  {!controls && <RefreshButton key={project} onRefresh={onRefresh} />}
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {(["staged", "changes", "untracked"] as const).map((group) => {
                  const all =
                    group === "untracked"
                      ? untracked
                      : tracked.filter((c) =>
                          group === "staged"
                            ? c.source === "staged"
                            : c.source !== "staged",
                        );
                  if (!all.length && (group === "staged" || controls))
                    return null;
                  const isOpen = groups[group];
                  const label =
                    group === "staged"
                      ? "Staged"
                      : group === "changes"
                        ? "Changes"
                        : "Unversioned Files";
                  return (
                    <section
                      key={group}
                      data-git-group={group}
                      className="mb-1"
                    >
                      <div className="relative flex items-center">
                        {selection && (
                          <PickFiles
                            selection={selection}
                            files={all}
                            name={"选择 " + label}
                          />
                        )}
                        <NavigationRow
                          layout="tree"
                          aria-label={label}
                          aria-expanded={isOpen}
                          className={[
                            "relative flex-wrap",
                            selection && treeTextInset,
                            group === "untracked" && "text-danger-ink",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          onClick={() =>
                            setGroups((old) => ({
                              ...old,
                              [group]: !old[group],
                            }))
                          }
                        >
                          <ChevronRightIcon
                            aria-hidden="true"
                            className={`ui-icon-12 ${treeChevronClass} ${selection ? "absolute left-0 text-ink-faint" : ""} ${isOpen ? "rotate-90" : ""}`}
                          />
                          <span>{label}</span>
                          <span>
                            ({new Set(all.map((change) => change.path)).size})
                          </span>
                          {group !== "untracked" && (
                            <span className="ml-auto">
                              <GitLineStats changes={all} />
                            </span>
                          )}
                        </NavigationRow>
                      </div>
                      <TreeBranch open={isOpen}>
                        <GitFileTree
                          flat={!grouped}
                          key={`${group}-${grouped}-${group === revealedGroup ? revealWave : 0}`}
                          initiallyExpanded={
                            !!controls ||
                            (group === revealedGroup && revealWave > 0)
                          }
                          selection={selection}
                          changes={all}
                          selectedPath={
                            all.find(
                              (change) => changeKey(change) === expandedKey,
                            )?.path
                          }
                          isUntracked={group === "untracked"}
                          onSelect={(path) => {
                            const change = all.find(
                              (item) => item.path === path,
                            );
                            if (!change) return;
                            const key = changeKey(change);
                            if (group === "untracked")
                              setOpenedUntracked(
                                (old) => new Set([...old, key]),
                              );
                            if (narrow) toggle(false);
                            setExpanded(key);
                            pendingLocation.current = key;
                            setNavigation((old) => old + 1);
                          }}
                        />
                      </TreeBranch>
                    </section>
                  );
                })}
              </div>
            </div>
            {controls?.composer}
        </GitDrawer>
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
  selection,
  changes,
  selectedPath,
  onSelect,
  isUntracked,
  flat = false,
  prefix = "",
  initiallyExpanded = false,
}: {
  selection?: ReviewSelection;
  changes: GitChange[];
  selectedPath?: string;
  onSelect: (path: string) => void;
  isUntracked: boolean;
  flat?: boolean;
  prefix?: string;
  /** 挂载即全量展开（悬浮卡点击波次的重挂载；逐层下传）。 */
  initiallyExpanded?: boolean;
}) {
  const folders = new Map<string, string[]>();
  const files: string[] = [];
  const [limit, showMore] = useState(80);
  const byPath = new Map<string, GitChange[]>();
  for (const change of changes) {
    const entries = byPath.get(change.path);
    if (entries) entries.push(change);
    else byPath.set(change.path, [change]);
  }
  for (const path of byPath.keys()) {
    const tail = path.slice(prefix.length),
      slash = tail.indexOf("/");
    if (flat || slash < 0) files.push(path);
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
    <div
      className={selection ? "ml-2 border-l border-line pl-1.5" : "space-y-1"}
    >
      {[...folders].map(([name]) => {
        const isOpen = expanded.has(`${prefix}${name}`);
        return (
          <div key={name}>
            <div className="relative flex items-center">
              {selection && (
                <PickFiles
                  selection={selection}
                  files={changes.filter((c) =>
                    c.path.startsWith(prefix + name + "/"),
                  )}
                  name={
                    "选择" +
                    (changes[0]?.source === "staged" ? "已暂存 " : " ") +
                    prefix +
                    name +
                    "/"
                  }
                />
              )}
              <NavigationRow
                layout="tree"
                aria-expanded={isOpen}
                className={selection ? "relative " + treeTextInset : undefined}
                data-hint={`${prefix}${name}`}
                onClick={() =>
                  toggleFolder(expanded, setExpanded, `${prefix}${name}`)
                }
              >
                {selection && (
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={`absolute left-0 ui-icon-12 text-ink-faint ${treeChevronClass} ${isOpen ? "rotate-90" : ""}`}
                  />
                )}
                <FileEntryLabel
                  name={name}
                  folder={isOpen ? "open" : "closed"}
                />
              </NavigationRow>
            </div>
            <TreeBranch open={isOpen}>
              <div
                className={
                  selection ? undefined : "ml-2 border-l border-line pl-1"
                }
              >
                <GitFileTree
                  selection={selection}
                  changes={changes.filter((change) =>
                    change.path.startsWith(prefix + name + "/"),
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
          <div key={path} className="relative flex items-center">
            {selection && (
              <PickFiles
                selection={selection}
                files={byPath.get(path)!}
                name={
                  "选择" +
                  (changes[0]?.source === "staged" ? "已暂存 " : " ") +
                  path
                }
              />
            )}
            <NavigationRow
              layout="tree"
              data-hint={path}
              aria-label={`定位 ${path}`}
              aria-current={selectedPath === path ? "true" : undefined}
              className={[
                selection && treeTextInset,
                isUntracked ||
                byPath.get(path)!.some((c) => c.source === "conflict")
                  ? "text-danger-ink"
                  : undefined,
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => onSelect(path)}
            >
              <FileEntryLabel name={path.slice(prefix.length)} />
              {!isUntracked && (
                <GitLineStats
                  changes={byPath.get(path)!}
                />
              )}
            </NavigationRow>
          </div>
        ))}
      {files.length > limit && (
        <NavigationRow onClick={() => showMore(limit + 80)}>
          显示更多文件（剩余 {files.length - limit}）
        </NavigationRow>
      )}
    </div>
  );
}
