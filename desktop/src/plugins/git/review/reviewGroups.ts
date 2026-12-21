import type { HostStorage } from "../../host/types.ts";
import {
  loadCodehubPersonalInbox,
  type GithubRepository,
  type GithubRead,
} from "./codehubReview.ts";
export const reviewGroupOrder = ["merge", "inspection", "created"] as const;
export type ReviewGroup = (typeof reviewGroupOrder)[number];

export const reviewGroupNames: Record<ReviewGroup, string> = {
  merge: "待合并",
  inspection: "待检视",
  created: "已创建",
};

export function moveReviewGroup(
  order: readonly ReviewGroup[],
  group: ReviewGroup,
  to: number,
): readonly ReviewGroup[] {
  const from = order.indexOf(group);
  if (from < 0 || from === to || to < 0 || to >= order.length) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, group);
  return next;
}

export function createReviewGroupPreferences(storage: HostStorage) {
  const key = (accountId: string) =>
    "aaw-desktop/layout/review-group-order/v1/" + encodeURIComponent(accountId);
  return {
    read(accountId: string): readonly ReviewGroup[] {
      try {
        const saved: unknown = JSON.parse(
          storage.getItem(key(accountId)) ?? "null",
        );
        if (Array.isArray(saved)) return normalizeGroupOrder(saved);
      } catch {
        // 本地偏好损坏或不可用时，仍可查看所有分组。
      }
      return reviewGroupOrder;
    },
    save(accountId: string, order: readonly ReviewGroup[]) {
      storage.setItem(key(accountId), JSON.stringify(order));
    },
  };
}

export interface ReviewItem {
  readonly repository: GithubRepository;
  readonly number: number;
  readonly title: string;
  readonly author?: string;
  readonly revision?: string;
  readonly draft?: boolean;
  readonly state?: string;
  readonly targetBranch?: string;
  readonly sourceBranch?: string;
  readonly pipelineStatus?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly notesCount?: number;
  readonly approvedCount?: number;
  readonly addedLines?: number;
  readonly removedLines?: number;
}

export type ReviewInbox = Record<ReviewGroup, readonly ReviewItem[]> & {
  warning?: string;
};

export type LoadReviewInbox = (
  accountId: string,
  signal: AbortSignal,
) => Promise<ReviewInbox>;

export const emptyInbox: ReviewInbox = {
  merge: [],
  inspection: [],
  created: [],
};

export function normalizeGroupOrder(
  saved: readonly unknown[],
): readonly ReviewGroup[] {
  const valid = saved.filter((group): group is ReviewGroup =>
    reviewGroupOrder.some((key) => key === group),
  );
  return [...new Set([...valid, ...reviewGroupOrder])];
}

export async function loadGithubInbox(
  _repository: GithubRepository | undefined,
  _viewer: string,
  _teams: ReadonlySet<number> | null,
  _read: GithubRead,
  signal: AbortSignal,
): Promise<ReviewInbox> {
  return loadCodehubPersonalInbox(signal);
}
