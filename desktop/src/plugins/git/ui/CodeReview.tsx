import { useStore, type StoreApi } from "zustand";
import type { WorkbenchService } from "../../workbench/service.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import type { ToolProjectSource } from "../../../shared/ui/ToolProjectSelector.tsx";
import { EmptyState } from "../../../shared/ui/EmptyState.tsx";
import { FileSearchIcon } from "../../../shared/ui/icons.tsx";
import type {
  ProjectAnnotationEditor,
  ProjectWorkspace,
} from "../../project/service.ts";
import type { InspectionAssistant } from "../review/inspection.ts";
import type { GitService } from "../service.ts";
import {
  githubRepoKey,
  type GithubRepository,
} from "../review/codehubReview.ts";
import { GithubPullRequestList } from "./GithubPullRequestList.tsx";
import { GithubPullRequestReview } from "./GithubPullRequestReview.tsx";

export interface CodeReviewProjectBinding {
  readonly accountId?: string;
  readonly watch?: ProjectWorkspace["subscribeWorkspaceActivity"];
  readonly scope?: ToolProjectSource;
  readonly annotationEditor?: ProjectAnnotationEditor;
  readonly assist?: InspectionAssistant;
}

export type CodeReviewSelection =
  | { readonly kind: "idle" }
  | {
      readonly kind: "github";
      readonly repository: GithubRepository;
      readonly number: number;
      readonly project: string | null;
    };

interface ReviewViewProps {
  project: string | null;
  selection: StoreApi<CodeReviewSelection>;
  git: GitService;
  binding: ReadonlySnapshot<CodeReviewProjectBinding>;
}

export function CodeReviewSidebar({
  project,
  selection,
  git,
  binding,
}: ReviewViewProps) {
  const target = useStore(selection, (value) => value);
  const activity = useRegisteredSnapshot(binding, (value) => value);
  const accountId =
    activity?.accountId ?? (git.codehub ? "codehub" : undefined);
  return (
    <div className="flex h-full min-h-0 flex-col px-2 py-2 text-ink">
      <GithubPullRequestList
        key={accountId}
        accountId={accountId}
        inbox={git.reviewInbox}
        assist={activity?.assist}
        review={git.githubReview}
        selected={
          target.kind === "github" && project === target.project
            ? target
            : undefined
        }
        onSelect={({ repository, number }) =>
          selection.setState(
            {
              kind: "github",
              repository,
              number,
              project,
            },
            true,
          )
        }
      />
    </div>
  );
}

export function CodeReviewWorkArea({
  project,
  git,
  workbench,
  selection,
}: ReviewViewProps & {
  workbench: Pick<WorkbenchService, "openExternal" | "showToast">;
}) {
  const target = useStore(selection, (value) => value);
  if (target.kind === "github" && target.project === project) {
    return (
      <GithubPullRequestReview
        key={[githubRepoKey(target.repository), target.number].join("/")}
        repository={target.repository}
        number={target.number}
        workbench={workbench}
        review={git.githubReview}
      />
    );
  }
  return (
    <div className="grid h-full min-h-0 place-items-center">
      <EmptyState
        icon={<FileSearchIcon />}
        title="选择一个审查请求"
        description="从左侧选择，查看更改和批注。"
      />
    </div>
  );
}
