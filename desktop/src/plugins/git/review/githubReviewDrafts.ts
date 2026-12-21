import type { HostStorage } from "../../host/types.ts";
import {
  githubRepoKey,
  type GithubRepository,
  type GithubReviewComment,
} from "./codehubReview.ts";

export interface GithubReviewAnchor {
  readonly path: string;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
}

export interface GithubReviewText {
  readonly title: string;
  readonly body: string;
}

export interface GithubDraft extends GithubReviewAnchor, GithubReviewText {
  readonly id: string;
  readonly source?: "ai";
  readonly state: "pending" | "skipped" | "published";
}

export interface GithubDraftScope {
  readonly viewer: string;
  readonly repository: GithubRepository;
  readonly number: number;
  readonly revision: string;
}

export function visibleReviewDrafts(
  drafts: readonly GithubDraft[],
  isAiInspectionEnabled = false,
) {
  return isAiInspectionEnabled
    ? drafts
    : drafts.filter((draft) => draft.source !== "ai");
}

export const emptyDrafts: readonly GithubDraft[] = Object.freeze([]);
export const reviewBodyLimit = 8_000;
export const reviewTitleLimit = 160;

export function githubDraftKey(scope: GithubDraftScope) {
  return [
    scope.viewer.toLowerCase(),
    githubRepoKey(scope.repository),
    scope.number,
    scope.revision,
  ].join("/");
}

export function reviewMarker(id: string) {
  return "<!-- aaw-review:" + id + " -->";
}

export function githubCommentBody(draft: GithubDraft) {
  const heading = draft.title ? draft.title + "\n\n" : "";
  return heading + draft.body.trim() + "\n\n" + reviewMarker(draft.id);
}

export function displayReviewBody(comment: GithubReviewComment) {
  return comment.body.replace(
    /\r?\n\r?\n<!-- aaw-review:[a-f\d-]+ -->\s*$/i,
    "",
  );
}

export function isReviewText(value: unknown): value is GithubReviewText {
  return (
    typeof value === "object" &&
    value !== null &&
    "title" in value &&
    typeof value.title === "string" &&
    "body" in value &&
    typeof value.body === "string"
  );
}

export function isReviewAnchor(value: object): value is GithubReviewAnchor {
  return (
    "path" in value &&
    typeof value.path === "string" &&
    !!value.path &&
    "line" in value &&
    typeof value.line === "number" &&
    Number.isSafeInteger(value.line) &&
    value.line > 0 &&
    "side" in value &&
    (value.side === "LEFT" || value.side === "RIGHT")
  );
}

function isDraft(value: unknown): value is GithubDraft {
  return (
    isReviewText(value) &&
    isReviewAnchor(value) &&
    "id" in value &&
    typeof value.id === "string" &&
    /^[a-f\d-]{36}$/i.test(value.id) &&
    "state" in value &&
    (value.state === "pending" ||
      value.state === "skipped" ||
      value.state === "published")
  );
}

export function createGithubDraftStorage(
  storage: Pick<HostStorage, "getItem" | "setItem">,
) {
  const key = (scope: GithubDraftScope) =>
    "aaw-desktop/github-review-drafts/v1/" + githubDraftKey(scope);
  return {
    read(scope: GithubDraftScope): readonly GithubDraft[] {
      try {
        const parsed: unknown = JSON.parse(
          storage.getItem(key(scope)) ?? "null",
        );
        return Array.isArray(parsed) ? parsed.filter(isDraft) : emptyDrafts;
      } catch {
        return emptyDrafts;
      }
    },
    save(scope: GithubDraftScope, drafts: readonly GithubDraft[]) {
      storage.setItem(key(scope), JSON.stringify(drafts));
    },
  };
}
