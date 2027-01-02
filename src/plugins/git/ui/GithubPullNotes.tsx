import { useRef, useState } from "react";
import { ColumnResizer } from "../../../shared/ui/controls/ColumnResizer.tsx";
import { clampWidth } from "../../../shared/ui/controls/columnWidth.ts";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { RefreshIcon } from "../../../shared/ui/icons.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import { pathName } from "../../../shared/panelPaths.ts";
import { settingsTextareaClass } from "../../../shared/ui/inputStyles.ts";
import { diffRangeLabel } from "../../../shared/annotations/diffSelection.ts";
import {
  displayReviewBody,
  type GithubReviewComment,
} from "../review/codehubReview.ts";
import {
  issueLimit,
  type GithubReviewWorkspace,
  type IssueDraft,
} from "../review/githubReviewWorkspace.ts";

const minWidth = 200;
const maxWidth = 640;

export interface GithubNoteLocation {
  readonly key: string;
  readonly path: string;
  readonly startLine?: number;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
}

export function GithubPullNotes({
  id,
  notesWidth,
  canCreate,
  draft,
  editDraft,
  submitIssue,
  comments,
  error,
  isLoading,
  retry,
  selected,
  onReveal,
  openExternal,
}: {
  id: string;
  notesWidth?: GithubReviewWorkspace["notesWidth"];
  canCreate: boolean;
  draft?: IssueDraft;
  editDraft: (draft?: IssueDraft) => void;
  submitIssue: () => void;
  comments: readonly GithubReviewComment[];
  error?: string;
  isLoading: boolean;
  retry: () => void;
  selected?: string;
  onReveal: (key: string) => void;
  openExternal: (url: string) => Promise<void>;
}) {
  const pane = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(() => {
    const saved = notesWidth?.read();
    return saved ? clampWidth(saved, minWidth, maxWidth) : null;
  });
  function commitWidth(value: number | null) {
    setWidth(value);
    notesWidth?.save(value);
  }
  return (
    <aside
      ref={pane}
      id={id}
      aria-label="Issue"
      style={
        {
          "--review-notes-width": width ? width + "px" : undefined,
        } as React.CSSProperties
      }
      className="relative flex min-h-0 min-w-0 flex-col border-line bg-surface @max-[46rem]:max-h-[45%] @max-[46rem]:border-t @[46rem]:w-[var(--review-notes-width,clamp(15rem,30%,21rem))] @[46rem]:max-w-[calc(100%-320px)] @[46rem]:shrink-0 @[46rem]:border-l"
    >
      <div className="hidden @[46rem]:block">
        <ColumnResizer
          label="调整 Issue 栏宽度"
          hint="左右拖动调整宽度，双击恢复默认"
          placement="overlay"
          growDirection="start"
          paneRef={pane}
          defaultWidthPx={320}
          minPx={minWidth}
          maxPx={maxWidth}
          readWidth={() => pane.current?.offsetWidth ?? 320}
          readBounds={() => ({
            min: minWidth,
            max: clampWidth(
              (pane.current?.parentElement?.clientWidth ?? 960) - 320,
              minWidth,
              maxWidth,
            ),
          })}
          onPreviewWidth={(next) =>
            pane.current?.style.setProperty("--review-notes-width", next + "px")
          }
          onCommitWidth={commitWidth}
          onReset={() => commitWidth(null)}
        />
      </div>
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-line px-3 py-2">
        <h2 className="text-ui-base font-semibold">
          Issue{" "}
          {comments.length > 0 && (
            <span className="text-ui-caption font-normal text-ink-mute">
              {comments.length}
            </span>
          )}
        </h2>
        <IconButton
          aria-label="刷新 Issue"
          data-hint="刷新 Issue"
          iconSize="compact"
          disabled={isLoading || draft?.isSending}
          onClick={retry}
        >
          <RefreshIcon className="ui-icon-14" />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
        {draft && (
          <section
            aria-label="提 Issue"
            className="space-y-2 rounded-control border border-line-strong bg-base p-2.5"
          >
            <p className="wrap-anywhere font-mono text-ui-sm text-ink">
              {draft.path}
            </p>
            <p className="text-ui-caption text-ink-mute">
              {diffRangeLabel({
                side: draft.side,
                first: draft.startLine ?? draft.line,
                last: draft.line,
              })}
            </p>
            {draft.quote.trim() && (
              <pre className="max-h-20 overflow-auto border-l-2 border-info-line pl-2 font-mono text-ui-caption text-ink-mute">
                {draft.quote}
              </pre>
            )}
            <textarea
              id={id + "-body"}
              aria-label="Issue 内容"
              placeholder={
                draft.startLine ? "描述这段代码的问题…" : "描述这一行的问题…"
              }
              className={`${settingsTextareaClass} min-h-24`}
              aria-invalid={draft.body.length > issueLimit}
              disabled={draft.isSending}
              value={draft.body}
              onChange={(event) =>
                editDraft({ ...draft, body: event.target.value })
              }
            />
            {draft.body.length > issueLimit ? (
              <p role="alert" className="text-ui-sm text-danger-ink">
                Issue 最多可填写 {issueLimit} 个字符，已超出{" "}
                {draft.body.length - issueLimit} 个。
              </p>
            ) : (
              draft.error && (
                <p role="alert" className="text-ui-sm text-danger-ink">
                  {draft.error}
                </p>
              )
            )}
            <div className="flex flex-wrap justify-end gap-1">
              <ActionButton
                tone="ghost"
                size="compact"
                disabled={draft.isSending}
                onClick={() => editDraft()}
              >
                取消
              </ActionButton>
              <ActionButton
                tone="primary"
                size="compact"
                disabled={
                  !draft.body.trim() ||
                  draft.body.length > issueLimit ||
                  draft.isSending
                }
                onClick={submitIssue}
              >
                {draft.isSending
                  ? "正在提交…"
                  : draft.needsResendConfirmation
                    ? "确认重新提交"
                    : draft.isDeliveryUncertain
                      ? "核对上次提交"
                      : "提交 Issue"}
              </ActionButton>
            </div>
          </section>
        )}
        {isLoading && (
          <p
            className="flex items-center gap-2 text-ui-sm text-ink-mute"
            role="status"
          >
            <Spinner />
            正在读取 Issue…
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
        {!draft && !isLoading && !error && !comments.length && (
          <div className="space-y-1 text-ui-sm text-ink-mute">
            <p>当前请求暂无 Issue。</p>
            {canCreate && (
              <p>在「更改」中选中一段代码提 Issue，也可以点击行号旁的「+」。</p>
            )}
          </div>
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
                  onClick={() => onReveal(key)}
                >
                  {pathName(comment.path)}:
                  {comment.startLine ? comment.startLine + "–" : ""}
                  {line}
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
