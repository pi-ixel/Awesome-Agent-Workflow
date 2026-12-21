import { useEffect } from "react";
import { useStore, type StoreApi } from "zustand";
import type { WorkbenchService } from "../../workbench/service.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import type { ToolProjectSource } from "../../../shared/ui/ToolProjectSelector.tsx";
import { Spinner } from "../../../shared/ui/controls.tsx";
import { CodehubProblem } from "./GithubReviewResource.tsx";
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
  const inbox = useRegisteredSnapshot(
    git.githubReview?.state,
    (value) => value?.inbox,
  );
  if (inbox?.kind !== "ready") return null;
  return (
    <div className="flex h-full min-h-0 flex-col px-2 py-2 text-ink">
      <GithubPullRequestList
        key={accountId}
        accountId={accountId}
        groups={inbox.groups}
        refreshing={inbox.refreshing}
        retry={() =>
          void git.githubReview?.openInbox(
            accountId ?? "codehub",
            git.reviewInbox,
            true,
          )
        }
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
  binding,
}: ReviewViewProps & {
  workbench: Pick<WorkbenchService, "openExternal" | "showToast">;
}) {
  const target = useStore(selection, (value) => value);
  const accountId =
    useRegisteredSnapshot(binding, (value) => value?.accountId) ?? "codehub";
  const review = git.githubReview;
  const inbox = useRegisteredSnapshot(review?.state, (value) => value?.inbox);
  useEffect(() => {
    void review?.openInbox(accountId, git.reviewInbox);
  }, [review, accountId, git.reviewInbox]);
  if (!review)
    return (
      <EmptyState
        title="无法使用代码审查"
        description="请在 AAW 桌面版中打开 CodeHub 代码审查。"
      />
    );
  if (inbox?.kind === "error")
    return (
      <div className="grid min-h-full place-items-center p-4">
        <CodehubProblem
          error={inbox.error}
          retry={() => void review.openInbox(accountId, git.reviewInbox, true)}
        />
      </div>
    );
  if (inbox?.kind !== "ready")
    return (
      <div
        className="flex h-full items-center justify-center gap-2 text-ui-sm text-ink-mute"
        role="status"
      >
        <Spinner />
        正在读取 CodeHub 待办…
      </div>
    );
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
