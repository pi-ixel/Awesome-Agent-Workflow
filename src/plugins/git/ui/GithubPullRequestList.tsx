import { useState } from "react";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { NavigationRow } from "../../../shared/ui/NavigationRow.tsx";
import {
  ChevronRightIcon,
  GitPullRequestIcon,
  GripVerticalIcon,
} from "../../../shared/ui/icons.tsx";
import {
  githubRepoKey,
  type GithubReviewTarget,
} from "../review/codehubReview.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";
import {
  reviewGroupNames,
  type ReviewInbox,
  type ReviewGroup,
  type ReviewItem,
} from "../review/reviewGroups.ts";
import { useReviewGroupOrder } from "./useReviewGroupOrder.ts";

export function GithubPullRequestList({
  accountId,
  groups,
  refreshing,
  retry,
  selected,
  onSelect,
  review,
}: {
  accountId?: string;
  groups: ReviewInbox;
  refreshing?: boolean;
  retry: () => void;
  selected?: GithubReviewTarget;
  onSelect: (item: ReviewItem) => void;
  review?: GithubReviewWorkspace;
}) {
  const [collapsed, setCollapsed] = useState<
    Partial<Record<ReviewGroup, boolean>>
  >({});
  const { list, order, drag, notice, hasSaveError, headerProps } =
    useReviewGroupOrder(accountId, review?.groupPreferences);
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
      {groups.warning && (
        <div
          className="space-y-1 px-2 py-2 text-ui-sm text-warn-ink"
          role="alert"
        >
          <p>{groups.warning}</p>
          <ActionButton
            size="compact"
            tone="secondary"
            onClick={retry}
            disabled={refreshing}
          >
            {refreshing ? "正在重试…" : "重试"}
          </ActionButton>
        </div>
      )}
      {order.map((group, index) => {
        const label = reviewGroupNames[group];
        const items = groups[group];
        if (!items) return null;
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
                  (order.indexOf(drag.group) < index ? "-bottom-1" : "-top-1")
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
                  return (
                    <NavigationRow
                      key={repo + "#" + item.number}
                      className="min-w-0 flex-1"
                      aria-current={
                        selected?.number === item.number &&
                        githubRepoKey(selected.repository) === repo
                          ? "true"
                          : undefined
                      }
                      data-hint={[
                        item.repository.host,
                        item.repository.owner + "/" + item.repository.name,
                        item.title,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      onClick={() => onSelect(item)}
                    >
                      <GitPullRequestIcon className="ui-icon-14 shrink-0 text-ink-mute" />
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
                        </span>
                      </span>
                      {item.draft && (
                        <Badge tone="neutral" compact>
                          草稿
                        </Badge>
                      )}
                    </NavigationRow>
                  );
                })}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
