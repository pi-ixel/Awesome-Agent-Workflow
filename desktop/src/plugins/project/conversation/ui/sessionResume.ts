import type { RefObject } from "react";

/** 项目页借出前台时只留一处阅读位置，不保留消息、DOM 或订阅。空值表示跟随底部。 */
export interface ProjectResume {
  readonly scope: string;
  readonly windowStart: number;
  readonly scrollTop: number;
  readonly queryId?: string;
  readonly offset: number;
}

export type ProjectResumeRef = RefObject<ProjectResume | null>;

/** 复用提问刻度已经测量的位置，在工作台隐藏滚动区之前记住最后一次可见的布局。 */
export function rememberReadingPosition(
  target: ProjectResumeRef,
  scope: string,
  scroll: HTMLElement,
  windowStart: number,
  isFollowing: boolean,
  positions: readonly { id: string; top: number }[],
) {
  if (isFollowing) {
    target.current = null;
    return;
  }
  if (!scroll.clientHeight) return;
  const scrollTop = scroll.scrollTop;
  let query;
  for (const entry of positions) {
    if (entry.top > scrollTop + 24) break;
    query = entry;
  }
  target.current = {
    scope,
    windowStart,
    scrollTop,
    queryId: query?.id,
    offset: scrollTop - (query?.top ?? 0),
  };
}

export function resumeScrollTop(scroll: HTMLElement, saved: ProjectResume) {
  const query = saved.queryId
    ? Array.from(scroll.querySelectorAll<HTMLElement>("[data-query-id]")).find(
        (node) => node.dataset.queryId === saved.queryId,
      )
    : undefined;
  return query ? query.offsetTop + saved.offset : saved.scrollTop;
}
