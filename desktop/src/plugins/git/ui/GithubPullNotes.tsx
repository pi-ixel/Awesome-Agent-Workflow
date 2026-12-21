import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ActionButton, Spinner } from "../../../shared/ui/controls.tsx";
import { Disclosure } from "../../../shared/ui/Disclosure.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { RefreshIcon } from "../../../shared/ui/icons.tsx";
import { MarkdownView } from "../../../shared/ui/MarkdownView.tsx";
import { TextLink } from "../../../shared/ui/TextLink.tsx";
import {
  settingsInputClass,
  settingsTextareaClass,
} from "../../../shared/ui/inputStyles.ts";
import { pathName } from "../../../shared/panelPaths.ts";
import type { GithubReviewComment } from "../review/codehubReview.ts";
import {
  displayReviewBody,
  reviewBodyLimit,
  reviewTitleLimit,
  type GithubDraft,
  type GithubDraftScope,
  type GithubReviewAnchor,
} from "../review/githubReviewDrafts.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";

export interface GithubNoteLocation extends GithubReviewAnchor {
  readonly key: string;
}

export function GithubPullNotes({
  drafts,
  newDraft,
  closeDraft,
  scope,
  review,
  publishing,
  comments,
  error,
  isLoading,
  retry,
  isOpen,
  selected,
  onReveal,
  onPublished,
  openExternal,
}: {
  newDraft?: GithubDraft;
  closeDraft: () => void;
  drafts: readonly GithubDraft[];
  scope?: GithubDraftScope;
  review?: GithubReviewWorkspace;
  publishing?: Readonly<Record<string, true | undefined>>;
  comments: readonly GithubReviewComment[];
  error?: string;
  isLoading: boolean;
  retry: () => void;
  isOpen: boolean;
  selected?: string;
  onReveal: (anchor: GithubNoteLocation) => void;
  onPublished: (comment: GithubReviewComment) => void;
  openExternal: (url: string) => Promise<void>;
}) {
  const local = drafts.filter((draft) => draft.state === "pending");
  const skipped = drafts.filter((draft) => draft.state === "skipped");

  return (
    <aside
      aria-label="批注"
      className="flex min-h-0 min-w-0 flex-col border-line bg-surface @max-[46rem]:max-h-[45%] @max-[46rem]:border-t @[46rem]:border-l"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-line px-3 py-2">
        <h2 className="text-ui-base font-semibold">批注</h2>
        <div className="flex items-center gap-1">
          <span className="text-ui-caption text-ink-mute">
            {local.length} 待处理 · {comments.length} 已发布
          </span>
          <IconButton
            aria-label="刷新已发布批注"
            data-hint="刷新已发布批注"
            iconSize="compact"
            disabled={isLoading}
            onClick={retry}
          >
            <RefreshIcon className="ui-icon-14" />
          </IconButton>
        </div>
      </header>
      <div className="min-h-0 flex-1 divide-y divide-line overflow-auto">
        <section aria-label="本地建议" className="space-y-2 p-3">
          <header>
            <h3 className="text-ui-sm font-semibold">本地建议</h3>
            <p className="text-ui-caption text-ink-mute">
              仅你可见，采纳后发布到 CodeHub
            </p>
          </header>
          {newDraft && scope && review && (
            <GithubDraftCard
              key={newDraft.id}
              draft={newDraft}
              scope={scope}
              review={review}
              isPublishing={false}
              canPublish={isOpen}
              isSelected
              onReveal={onReveal}
              onPublished={onPublished}
              closeDraft={closeDraft}
            />
          )}
          {!newDraft && local.length === 0 && (
            <p className="text-ui-sm text-ink-mute">
              {!scope
                ? "缺少账号或提交版本，暂时无法添加批注。"
                : isOpen
                  ? "悬停在差异行号上，点加号添加批注。"
                  : "请求已关闭，无法添加批注。"}
            </p>
          )}
          {scope &&
            review &&
            local.map((draft) => (
              <GithubDraftCard
                key={draft.id}
                draft={draft}
                scope={scope}
                review={review}
                isPublishing={!!publishing?.[draft.id]}
                canPublish={isOpen}
                isSelected={selected === draft.id}
                onReveal={onReveal}
                onPublished={onPublished}
              />
            ))}
          {scope && review && skipped.length > 0 && (
            <Disclosure
              layout="row"
              className="space-y-2 text-ui-sm text-ink-mute"
              summary={<>已跳过 {skipped.length} 条</>}
            >
              {skipped.map((draft) => (
                <GithubDraftCard
                  key={draft.id}
                  draft={draft}
                  scope={scope}
                  review={review}
                  isPublishing={false}
                  canPublish={false}
                  isSelected={selected === draft.id}
                  onReveal={onReveal}
                  onPublished={onPublished}
                />
              ))}
            </Disclosure>
          )}
        </section>
        <section aria-label="已发布" className="space-y-2 p-3">
          <header>
            <h3 className="text-ui-sm font-semibold">已发布</h3>
            <p className="text-ui-caption text-ink-mute">
              CodeHub 上的批注 · 项目成员可见
            </p>
          </header>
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
            <p className="text-ui-sm text-ink-mute">
              当前请求还没有已发布批注。
            </p>
          )}
          {comments.map((comment) => {
            const key = "remote-" + comment.id;
            const line = comment.line ?? comment.original_line;
            return (
              <article
                key={key}
                id={"github-note-" + key}
                tabIndex={-1}
                data-selected={selected === key || undefined}
                className="space-y-1 rounded-control border border-line p-2.5 data-[selected=true]:bg-selected"
              >
                {comment.line ? (
                  <TextLink
                    type="button"
                    className="max-w-full truncate text-ui-caption font-mono"
                    data-hint={comment.path}
                    onClick={() =>
                      onReveal({
                        key,
                        path: comment.path,
                        line: comment.line!,
                        side: comment.side ?? "RIGHT",
                      })
                    }
                  >
                    {pathName(comment.path)}:{comment.line}
                  </TextLink>
                ) : (
                  <p
                    className="truncate text-ui-caption font-mono text-ink-mute"
                    data-hint={comment.path}
                  >
                    {pathName(comment.path)}
                    {line ? ":" + line : ""}
                  </p>
                )}
                <MarkdownView
                  text={displayReviewBody(comment)}
                  canRenderMedia={false}
                  onOpenExternal={openExternal}
                />
                <p className="text-ui-caption text-ink-mute">
                  {comment.user?.login ?? "CodeHub 用户"}
                  {comment.resolved ? " · 已解决" : ""}
                </p>
                {comment.isLast && scope && review && isOpen && (
                  <ThreadActions
                    comment={comment}
                    scope={scope}
                    review={review}
                    refresh={retry}
                  />
                )}
              </article>
            );
          })}
        </section>
      </div>
    </aside>
  );
}

function GithubDraftCard({
  closeDraft,
  draft,
  scope,
  review,
  isPublishing,
  isSelected,
  canPublish,
  onReveal,
  onPublished,
}: {
  closeDraft?: () => void;
  draft: GithubDraft;
  scope: GithubDraftScope;
  review: GithubReviewWorkspace;
  isPublishing: boolean;
  isSelected: boolean;
  canPublish: boolean;
  onReveal: (anchor: GithubNoteLocation) => void;
  onPublished: (comment: GithubReviewComment) => void;
}) {
  const [input, setInput] = useState<
    { title: string; body: string } | undefined
  >(closeDraft ? { title: "", body: "" } : undefined);
  const [error, setError] = useState("");
  const titleId = useId();
  const bodyId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const key = draft.id;
  const isEditing = input !== undefined;
  useEffect(() => {
    if (isEditing) textarea.current?.focus();
  }, [isEditing]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input) return;
    try {
      if (closeDraft) {
        review.add(scope, draft, input);
        closeDraft();
        return;
      }
      review.edit(scope, key, input);
      setInput(undefined);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存草稿。");
    }
  }

  function skip(isSkipped: boolean) {
    try {
      review.skip(scope, key, isSkipped);
      setError("");
    } catch {
      setError("无法保存批注状态。");
    }
  }

  async function publish() {
    setError("");
    try {
      const result = await review.publish(scope, key);
      if (result) onPublished(result);
    } catch (cause) {
      setError(
        (cause instanceof Error ? cause.message : "发布失败。") +
          " 本地草稿已保留。",
      );
    }
  }

  return (
    <article
      id={"github-note-" + key}
      tabIndex={-1}
      data-selected={isSelected || undefined}
      className="space-y-1 rounded-control border border-line p-2.5 data-[selected=true]:bg-selected"
    >
      <TextLink
        type="button"
        className="max-w-full truncate text-ui-caption font-mono"
        data-hint={draft.path}
        onClick={() =>
          onReveal({
            key,
            path: draft.path,
            line: draft.line,
            side: draft.side,
          })
        }
      >
        {pathName(draft.path)}:{draft.line}
      </TextLink>
      {draft.source === "ai" && (
        <span className="ml-2 text-ui-caption text-ink-mute">AI 建议</span>
      )}
      {input ? (
        <form className="space-y-2 text-ui-sm" onSubmit={save}>
          <div className="space-y-1">
            <label htmlFor={titleId} className="text-ink-mute">
              标题（可选）
            </label>
            <input
              id={titleId}
              className={settingsInputClass}
              maxLength={reviewTitleLimit}
              value={input.title}
              onChange={(event) =>
                setInput({ ...input, title: event.target.value })
              }
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={bodyId} className="text-ink-mute">
              批注内容
            </label>
            <textarea
              ref={textarea}
              id={bodyId}
              className={settingsTextareaClass}
              rows={3}
              maxLength={reviewBodyLimit}
              required
              value={input.body}
              onChange={(event) =>
                setInput({ ...input, body: event.target.value })
              }
            />
          </div>
          <div className="flex justify-end gap-1">
            <ActionButton
              size="compact"
              tone="ghost"
              onClick={() => {
                closeDraft?.();
                setInput(undefined);
                setError("");
              }}
            >
              取消
            </ActionButton>
            <ActionButton
              size="compact"
              type="submit"
              tone="primary"
              disabled={!input.body.trim()}
            >
              保存草稿
            </ActionButton>
          </div>
        </form>
      ) : (
        <>
          {draft.title && (
            <h4 className="text-ui-sm font-medium wrap-anywhere">
              {draft.title}
            </h4>
          )}
          <p className="text-ui-sm whitespace-pre-wrap wrap-anywhere text-ink-mute">
            {draft.body}
          </p>
          <div className="flex flex-wrap justify-end gap-1">
            {draft.state === "skipped" ? (
              <ActionButton
                size="compact"
                tone="ghost"
                onClick={() => skip(false)}
              >
                恢复建议
              </ActionButton>
            ) : (
              <>
                <ActionButton
                  size="compact"
                  tone="ghost"
                  disabled={isPublishing}
                  onClick={() => {
                    setInput({ title: draft.title, body: draft.body });
                    setError("");
                  }}
                >
                  编辑
                </ActionButton>
                <ActionButton
                  size="compact"
                  tone="ghost"
                  disabled={isPublishing}
                  onClick={() => skip(true)}
                >
                  跳过
                </ActionButton>
                <ActionButton
                  size="compact"
                  tone="secondary"
                  disabled={!canPublish || isPublishing}
                  onClick={() => void publish()}
                >
                  {isPublishing ? "正在发布…" : "采纳并发布"}
                </ActionButton>
              </>
            )}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-ui-sm wrap-anywhere text-danger-ink">
          {error}
        </p>
      )}
    </article>
  );
}

function ThreadActions({
  comment,
  scope,
  review,
  refresh,
}: {
  comment: GithubReviewComment;
  scope: GithubDraftScope;
  review: GithubReviewWorkspace;
  refresh: () => void;
}) {
  const [body, setBody] = useState<string>();
  const [isSaving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function send() {
    if (isSaving) return;
    setSaving(true);
    setError("");
    try {
      if (body !== undefined)
        await review.reply(scope, comment.discussion, body.trim());
      else await review.resolve(scope, comment.discussion, !comment.resolved);
      setBody(undefined);
      refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法更新讨论。");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-1">
      {body !== undefined && (
        <textarea
          aria-label="回复内容"
          className={settingsTextareaClass}
          rows={3}
          value={body}
          maxLength={reviewBodyLimit}
          disabled={isSaving}
          onChange={(e) => setBody(e.target.value)}
        />
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <ActionButton
          size="compact"
          tone="ghost"
          disabled={isSaving}
          onClick={() => {
            setBody(body === undefined ? "" : undefined);
            setError("");
          }}
        >
          {body === undefined ? "回复" : "取消"}
        </ActionButton>
        {(body !== undefined || comment.resolvable) && (
          <ActionButton
            size="compact"
            tone="secondary"
            disabled={isSaving || (body !== undefined && !body.trim())}
            onClick={() => void send()}
          >
            {body !== undefined
              ? "发布回复"
              : comment.resolved
                ? "重新打开"
                : "解决讨论"}
          </ActionButton>
        )}
      </div>
      {error && (
        <p role="alert" className="text-ui-sm text-danger-ink">
          {error}
        </p>
      )}
    </div>
  );
}
