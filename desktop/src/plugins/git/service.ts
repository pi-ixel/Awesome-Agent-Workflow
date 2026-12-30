import type { CodehubReviewService } from "./codehub/service.ts";
import type { GitHost } from "../host/types.ts";
import type { GithubReviewWorkspace } from "./review/githubReviewWorkspace.ts";
import type { LoadReviewInbox } from "./review/reviewGroups.ts";
import type { GithubRepository } from "./review/codehubReview.ts";
import type { GitReviewNavigation, ProjectGitQuery } from "./types.ts";

import type {} from "cordis";

declare module "cordis" {
  interface Context {
    git: GitService;
    gitUi: GitReviewNavigation;
  }
}

export interface GitService extends Pick<GitHost, "status" | "diff"> {
  readonly cloneLocations?:GitReviewNavigation["cloneLocations"];
  readonly cloneRepository?: GitReviewNavigation["cloneRepository"];
  readonly reviewRailWidth: number;
  readonly codehub?: CodehubReviewService;
  readonly githubReview?: GithubReviewWorkspace;
  readonly reviewInbox?: LoadReviewInbox;
  readonly githubOrigin?: (
    path: string,
  ) => Promise<GithubRepository | undefined>;
  setReviewRailWidth(this: void, width: number): void;
  query(this: void, project: string): ProjectGitQuery;
}

export { GitEntry } from "./ui/GitEntry.tsx";
export { useProjectGit } from "./ui/useProjectGit.ts";
export { gitPanelCompatibility } from "./config.ts";

export { WorktreePicker } from "./ui/WorktreePicker.tsx";
