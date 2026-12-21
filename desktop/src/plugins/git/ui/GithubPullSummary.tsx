import { Badge } from "../../../shared/ui/controls.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import type {
  GithubPullRequest,
  GithubRepository,
  GithubReviewComment,
} from "../review/codehubReview.ts";
import { displayReviewBody } from "../review/githubReviewDrafts.ts";

export function GithubPullSummary({
  repository,
  pr,
  openExternal,
  comments,
}: {
  repository: GithubRepository;
  pr: GithubPullRequest;
  openExternal: (url: string) => Promise<void>;
  comments: readonly GithubReviewComment[];
}) {
  return (
    <div className="mx-auto grid max-w-6xl content-start items-start gap-5 px-4 py-5 lg:grid-cols-[minmax(0,2fr)_minmax(13rem,1fr)]">
      <div className="min-w-0">
        <section className="space-y-3 border-b border-line pb-4">
          <PageHeader title="请求描述" size="section" />
          {pr.body?.trim() ? (
            <MarkdownView
              text={pr.body}
              canRenderMedia={false}
              onOpenExternal={openExternal}
            />
          ) : (
            <p className="text-ui-sm text-ink-mute">这个请求没有描述。</p>
          )}
        </section>
        <section className="space-y-3 pt-4">
          <PageHeader title="讨论" size="section" />
          <ol className="space-y-2">
            {comments.map((comment) => (
              <li
                key={comment.id}
                className="rounded-control border border-line bg-surface px-3 py-2"
              >
                <p className="mb-1 text-ui-sm text-ink-mute">
                  {comment.user?.login ?? "CodeHub 用户"}
                  {comment.resolved ? " · 已解决" : ""}
                </p>
                <MarkdownView
                  text={displayReviewBody(comment)}
                  canRenderMedia={false}
                  onOpenExternal={openExternal}
                />
              </li>
            ))}
          </ol>
        </section>
      </div>
      <aside aria-label="请求状态详情" className="min-w-0 space-y-3">
        <section className="space-y-2 rounded-control border border-line bg-surface px-4 py-3">
          <PageHeader title="审查状态" size="section" />
          <p>
            {repository.host} · {repository.kind?.toUpperCase()} #{pr.number}
          </p>
          <p>
            流水线 <Badge>{pr.pipelineStatus ?? "未知"}</Badge>
          </p>
          <p>已批准 {pr.approvedCount ?? "—"}</p>
          {pr.head.sha && (
            <p
              className="truncate font-mono text-ink-mute"
              data-hint={pr.head.sha}
            >
              {pr.head.sha.slice(0, 12)}
            </p>
          )}
        </section>
      </aside>
    </div>
  );
}
