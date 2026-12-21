import { useCallback, useEffect, useState } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import {
  inspectionKey,
  type InspectionAssistant,
  type InspectionBatch,
} from "../review/inspection.ts";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import {
  ActionButton,
  Badge,
  Checkbox,
  ProgressBar,
  Spinner,
} from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  BrainIcon,
  BotIcon,
  ChevronRightIcon,
  GitPullRequestIcon,
  GripVerticalIcon,
  SparklesIcon,
  XIcon,
} from "../../../shared/ui/icons.tsx";
import {
  githubRepoKey,
  isOpenForInspection,
  type GithubRepository,
  type GithubReviewTarget,
} from "../review/codehubReview.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";
import {
  emptyInbox,
  loadGithubInbox,
  reviewGroupNames,
  type LoadReviewInbox,
  type ReviewGroup,
  type ReviewItem,
} from "../review/reviewGroups.ts";
import { GithubReviewResource } from "./GithubReviewResource.tsx";
import { useReviewGroupOrder } from "./useReviewGroupOrder.ts";

export function GithubPullRequestList({
  accountId,
  assist,
  inbox,
  repository,
  selected,
  onSelect,
  review,
}: {
  accountId?: string;
  inbox?: LoadReviewInbox;
  repository?: GithubRepository;
  selected?: GithubReviewTarget;
  onSelect: (item: ReviewItem) => void;
  review?: GithubReviewWorkspace;
  assist?: InspectionAssistant;
}) {
  const status = useRegisteredSnapshot(review?.state, (state) => state);
  const login = status?.viewer;
  const [checked, setChecked] = useState<ReadonlySet<string>>();
  const batch = status?.batch;
  const isRunning = batch?.phase === "running";
  const [collapsed, setCollapsed] = useState<
    Partial<Record<ReviewGroup, boolean>>
  >({});
  const { list, order, drag, notice, hasSaveError, headerProps } =
    useReviewGroupOrder(accountId, review?.groupPreferences);
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (inbox) {
        if (!accountId) return emptyInbox;
        const groups = await inbox(accountId, signal);
        return {
          ...groups,
          inspection: groups.inspection.filter(isOpenForInspection),
        };
      }
      if (!review) throw new Error("请在 AAW 桌面版中打开 CodeHub 代码审查。");
      await review.connect();
      const { viewer, teams } = review.state.getState();
      return loadGithubInbox(
        repository,
        viewer ?? "",
        teams,
        review.read,
        signal,
      );
    },
    [inbox, accountId, review, repository],
  );
  return (
    <div
      aria-label="审查分组"
      role="navigation"
      ref={list}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <span className="sr-only" role="status">
        {notice}
      </span>
      {hasSaveError && (
        <p role="alert" className="px-2 text-ui-sm text-warn-ink">
          无法保存顺序，本次调整仅在当前页面生效。
        </p>
      )}
      <GithubReviewResource load={load} loadingLabel="正在读取 CodeHub 待办…">
        {(groups) => (
          <>
            {groups.warning && (
              <p role="alert" className="px-2 text-ui-sm text-warn-ink">
                {groups.warning}
              </p>
            )}
            {order.map((group, index) => {
              const label = reviewGroupNames[group];
              const items = groups[group];
              if (!items) return null;
              const canInspect =
                group === "inspection" &&
                !!assist &&
                !!review?.isAiInspectionEnabled &&
                !!login &&
                items.length > 0;
              const isChoosing = canInspect && !!checked && !isRunning;
              const isCollapsed = !!collapsed[group];
              const isDragged = drag?.group === group;
              const isTarget = drag?.to === index && !isDragged;
              return (
                <section
                  key={group}
                  aria-label={label}
                  className={
                    "relative mb-3 last:mb-0" + (isDragged ? " opacity-50" : "")
                  }
                >
                  {isTarget && (
                    <div
                      aria-hidden="true"
                      className={
                        "pointer-events-none absolute inset-x-2 h-0.5 rounded-pill bg-ink-mute " +
                        (order.indexOf(drag.group) < index
                          ? "-bottom-1"
                          : "-top-1")
                      }
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-y-1">
                    <NavigationRow
                      data-review-header=""
                      aria-expanded={!isCollapsed}
                      aria-label={label}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      data-hint="点击展开或收起，拖动或按上下方向键排序"
                      className="group flex-1 cursor-grab touch-none select-none text-ink-mute hover:text-ink active:cursor-grabbing"
                      {...headerProps(group, () =>
                        setCollapsed((prev) => ({
                          ...prev,
                          [group]: !prev[group],
                        })),
                      )}
                    >
                      <span className="inline-flex items-center gap-1 text-ui-base font-medium">
                        {label}
                        <ChevronRightIcon
                          aria-hidden="true"
                          className={
                            "ui-icon-14 transition-all " +
                            (isCollapsed
                              ? ""
                              : "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100")
                          }
                        />
                      </span>
                      <GripVerticalIcon
                        aria-hidden="true"
                        className="ui-icon-14 ml-auto text-ink-faint opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                      />
                    </NavigationRow>
                    {canInspect && review && assist && (
                      <InspectionActions
                        review={review}
                        assist={assist}
                        batch={batch ?? null}
                        items={items}
                        checked={checked}
                        setChecked={setChecked}
                        isCollapsed={isCollapsed}
                        expand={() =>
                          setCollapsed((prev) => ({
                            ...prev,
                            inspection: false,
                          }))
                        }
                      />
                    )}
                  </div>
                  {!isCollapsed && (
                    <>
                      {items.length === 0 && (
                        <p className="px-2 py-1 text-ui-base text-ink-faint">
                          暂无开启中的请求
                        </p>
                      )}
                      {items.map((item) => {
                        const repo = githubRepoKey(item.repository);
                        const key = inspectionKey(item);
                        const result = canInspect
                          ? batch?.results[key]
                          : undefined;
                        const revision =
                          item.revision ??
                          (result?.state === "done"
                            ? result.revision
                            : undefined);
                        const scope =
                          login && revision
                            ? {
                                repository: item.repository,
                                number: item.number,
                                viewer: login,
                                revision,
                              }
                            : undefined;
                        const pending =
                          scope && review
                            ? review
                                .readDrafts(scope)
                                .filter((draft) => draft.state === "pending")
                                .length
                            : 0;
                        return (
                          <div className="flex min-w-0 items-center" key={key}>
                            {isChoosing && checked && (
                              <Checkbox
                                accessibleName={
                                  "选择 " +
                                  item.repository.host +
                                  " " +
                                  item.repository.name +
                                  " #" +
                                  item.number +
                                  " " +
                                  item.title
                                }
                                label={null}
                                className="inline-flex shrink-0 items-center p-2"
                                checked={checked.has(key)}
                                onChange={(value) => {
                                  const next = new Set(checked);
                                  if (value) next.add(key);
                                  else next.delete(key);
                                  setChecked(next);
                                }}
                              />
                            )}
                            <NavigationRow
                              className="min-w-0 flex-1"
                              aria-current={
                                selected?.number === item.number &&
                                githubRepoKey(selected.repository) === repo
                                  ? "true"
                                  : undefined
                              }
                              data-hint={[
                                item.repository.host,
                                item.repository.owner +
                                  "/" +
                                  item.repository.name,
                                item.title,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                              onClick={() => onSelect(item)}
                            >
                              {result?.state === "running" ? (
                                <Spinner />
                              ) : (
                                !isChoosing && (
                                  <GitPullRequestIcon className="ui-icon-14 shrink-0 text-ink-mute" />
                                )
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-ink">
                                  {item.title}
                                </span>
                                <span className="block truncate text-ui-caption text-ink-mute">
                                  {item.repository.host
                                    ? item.repository.host + " · "
                                    : ""}
                                  {item.repository.name} #{item.number}
                                  {item.author ? " · " + item.author : ""}
                                  {pending > 0 && result?.state !== "done"
                                    ? " · " + pending + " 条本地建议"
                                    : ""}
                                </span>
                                {result?.state === "failed" ? (
                                  <span className="block text-ui-caption wrap-anywhere text-warn-ink">
                                    检视失败 · {result.message}
                                  </span>
                                ) : (
                                  result?.state === "done" && (
                                    <span className="block truncate text-ui-caption text-ink-mute">
                                      {result.generated
                                        ? "新增 " + result.generated + " 条建议"
                                        : "无新增建议"}
                                      {result.skipped > 0
                                        ? " · 跳过 " +
                                          result.skipped +
                                          " 个文件"
                                        : ""}
                                    </span>
                                  )
                                )}
                              </span>
                              {item.draft && (
                                <Badge tone="neutral" compact>
                                  草稿
                                </Badge>
                              )}
                            </NavigationRow>
                          </div>
                        );
                      })}
                    </>
                  )}
                </section>
              );
            })}
          </>
        )}
      </GithubReviewResource>
    </div>
  );
}

function InspectionActions({
  review,
  assist,
  batch,
  items,
  checked,
  setChecked,
  isCollapsed,
  expand,
}: {
  review: GithubReviewWorkspace;
  assist: InspectionAssistant;
  batch: InspectionBatch | null;
  items: readonly ReviewItem[];
  checked?: ReadonlySet<string>;
  setChecked: (next: ReadonlySet<string> | undefined) => void;
  isCollapsed: boolean;
  expand: () => void;
}) {
  // 开发模式下组件可能先于常驻的 Git 服务更新，旧版服务不能启动检视。
  if (typeof review.cancelInspection !== "function")
    return (
      <p role="alert" className="w-full px-2 text-ui-caption text-warn-ink">
        检视服务仍是旧版，请重新加载客户端。
      </p>
    );
  const isRunning = batch?.phase === "running";
  const isChoosing = !!checked && !isRunning;
  const results = Object.values(batch?.results ?? {});
  const completed = results.filter((r) => r.state === "done").length;
  const failed = results.filter((r) => r.state === "failed").length;
  const retries = items.filter(
    (item) => batch?.results[inspectionKey(item)]?.state === "failed",
  );
  const targets = isChoosing
    ? items.filter((item) => checked.has(inspectionKey(item)))
    : items;
  return (
    <>
      {isRunning ? (
        <>
          <span
            role="status"
            className="inline-flex items-center gap-1 text-ui-sm text-ink-mute"
          >
            <Spinner />
            AI 检视 {Object.keys(batch.results).length}/{batch.total}
          </span>
          <ActionButton
            size="compact"
            tone="ghost"
            onClick={review.cancelInspection}
          >
            停止
          </ActionButton>
          {batch.current && <InspectionStatus current={batch.current} />}
          {batch.total > 1 && (
            <div className="flex w-full px-2 pb-1">
              <ProgressBar
                label="已处理的检视请求"
                value={completed + failed}
                max={batch.total}
                className="h-1 w-full"
              />
            </div>
          )}
        </>
      ) : (
        <>
          <ActionButton
            tone="secondary"
            size="compact"
            leadingIcon={
              <SparklesIcon
                aria-hidden="true"
                className="ui-icon-14 text-accent-ink"
              />
            }
            data-hint="使用当前 Agent 检视差异，仅生成本地建议"
            disabled={isChoosing && !targets.length}
            onClick={() => {
              expand();
              setChecked(undefined);
              void review.run(targets, assist);
            }}
          >
            {isChoosing ? "检视所选 (" + targets.length + ")" : "AI 检视全部"}
          </ActionButton>
          <ActionButton
            tone="ghost"
            size="compact"
            onClick={() => {
              expand();
              setChecked(isChoosing ? undefined : new Set());
            }}
          >
            {isChoosing ? "取消" : "选择"}
          </ActionButton>
        </>
      )}
      {isChoosing && !isCollapsed ? (
        <div className="flex w-full items-center justify-between gap-1 px-2 py-1">
          <Checkbox
            label="全选"
            checked={targets.length === items.length}
            mixed={targets.length > 0 && targets.length < items.length}
            onChange={(value) =>
              setChecked(new Set(value ? items.map(inspectionKey) : []))
            }
          />
          <span className="text-ui-caption text-ink-mute">仅生成本地建议</span>
        </div>
      ) : batch && !isRunning && !isCollapsed ? (
        <div className="flex w-full items-center gap-1 px-2 text-ui-caption text-ink-mute">
          <span role="status" className="min-w-0 flex-1">
            {batch.phase === "stopped" ? "检视已停止" : "检视完成"} ·{" "}
            {completed} 项成功
            {failed > 0 ? " · " + failed + " 项失败" : ""}
          </span>
          {retries.length > 0 && (
            <ActionButton
              size="compact"
              tone="ghost"
              onClick={() => void review.run(retries, assist)}
            >
              重试失败项
            </ActionButton>
          )}
          <IconButton
            aria-label="收起检视结果"
            data-hint="收起检视结果"
            iconSize="compact"
            onClick={review.resetInspection}
          >
            <XIcon className="ui-icon-14" />
          </IconButton>
        </div>
      ) : null}
    </>
  );
}

const inspectionLabels = {
  reading: "读取变更",
  starting: "启动 Agent",
  waiting: "等待 Agent 响应",
  thinking: "Agent 分析中",
  writing: "生成检视结果",
  checking: "核对提交版本",
};

function InspectionStatus({
  current,
}: {
  current: NonNullable<InspectionBatch["current"]>;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const { item, startedAt, updatedAt, phase, part, parts, files } = current;
  const elapsed = Math.max(0, Math.floor((now - startedAt) / 1000));
  const idle = Math.floor((now - updatedAt) / 1000);
  const isSilent =
    (phase === "thinking" || phase === "writing" || phase === "waiting") &&
    idle >= 15;
  const Icon = phase === "thinking" ? BrainIcon : BotIcon;
  return (
    <div className="w-full min-w-0 px-2 pb-1 text-ui-caption text-ink-mute">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate" data-hint={item.title}>
          {item.repository.name} #{item.number}
        </span>
        {part && (
          <span>
            第 {part}/{parts} 批 · {files} 个文件
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-1">
        <span
          role="status"
          className="turn-process-row inline-flex items-center gap-1"
        >
          <Icon className="ui-icon-14" />
          <span className={isSilent ? "" : "turn-status-shimmer"}>
            {isSilent ? "等待响应" : inspectionLabels[phase]}
          </span>
        </span>
        <span className="tabular-nums">
          {isSilent && (
            <span className="text-warn-ink">{idle} 秒无新进度 · </span>
          )}
          已用 {Math.floor(elapsed / 60)}:
          {String(elapsed % 60).padStart(2, "0")}
        </span>
      </div>
    </div>
  );
}
