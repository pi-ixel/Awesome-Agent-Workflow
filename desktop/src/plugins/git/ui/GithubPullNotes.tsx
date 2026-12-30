import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { RefreshIcon } from "../../../shared/ui/icons.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { pathName } from "../../../shared/panelPaths.ts";
import {
  displayReviewBody,
  type GithubReviewComment,
} from "../review/codehubReview.ts";

export interface GithubNoteLocation {
  readonly key: string;
  readonly path: string;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
}

export function GithubPullNotes({
  id,
  comments,
  error,
  isLoading,
  retry,
  selected,
  onReveal,
  openExternal,
}: {
  id: string;
  comments: readonly GithubReviewComment[];
  error?: string;
  isLoading: boolean;
  retry: () => void;
  selected?: string;
  onReveal: (location: GithubNoteLocation) => void;
  openExternal: (url: string) => Promise<void>;
}) {
  return (
    <aside
      id={id}
      aria-label="批注"
      className="flex min-h-0 min-w-0 flex-col border-line bg-surface @max-[46rem]:max-h-[45%] @max-[46rem]:border-t @[46rem]:border-l"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-line px-3 py-2">
        <h2 className="text-ui-base font-semibold">
          批注{" "}
          {comments.length > 0 && (
            <span className="text-ui-caption font-normal text-ink-mute">
              {comments.length}
            </span>
          )}
        </h2>
        <IconButton
          aria-label="刷新批注"
          data-hint="刷新批注"
          iconSize="compact"
          disabled={isLoading}
          onClick={retry}
        >
          <RefreshIcon className="ui-icon-14" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
        {isLoading && (
          <p
            className="flex items-center gap-2 text-ui-sm text-ink-mute"
            role="status"
          >
            <Spinner />
            正在读取批注…
          </p>
        )}
        {error && (
          <div className="space-y-1 text-ui-sm" role="alert">
            <p className="text-warn-ink">{error}</p>
            <ActionButton tone="secondary" size="compact" onClick={retry}>
              重试
            </ActionButton>
          </div>
        )}
        {!isLoading && !error && !comments.length && (
          <p className="text-ui-sm text-ink-mute">当前请求暂无批注。</p>
        )}
        {comments.map((comment) => {
          const key = comment.id;
          const line = comment.line;
          return (
            <article
              key={key}
              id={"github-note-" + key}
              tabIndex={-1}
              data-selected={selected === key || undefined}
              className="space-y-1 rounded-control border border-line p-2.5 data-[selected=true]:bg-selected"
            >
              {line && comment.path ? (
                <TextLink
                  type="button"
                  className="max-w-full truncate text-ui-caption font-mono"
                  data-hint={comment.path}
                  onClick={() =>
                    onReveal({
                      key,
                      path: comment.path,
                      line,
                      side: comment.side ?? "RIGHT",
                    })
                  }
                >
                  {pathName(comment.path)}:{line}
                </TextLink>
              ) : comment.path ? (
                <p
                  className="truncate text-ui-caption font-mono text-ink-mute"
                  data-hint={comment.path}
                >
                  {pathName(comment.path)}
                </p>
              ) : null}
              <MarkdownView
                text={displayReviewBody(comment)}
                canRenderMedia={false}
                onOpenExternal={openExternal}
              />
              <p className="text-ui-caption text-ink-mute">
                {comment.user?.login ?? "CodeHub 用户"}
                {comment.resolved ? " · 已解决" : ""}
              </p>
            </article>
          );
        })}
      </div>
    </aside>
  );
}
