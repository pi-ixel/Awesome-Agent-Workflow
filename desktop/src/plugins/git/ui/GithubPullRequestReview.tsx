import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { WorkbenchService } from "../../workbench/service.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import { ActionButton, Badge } from "../../../shared/ui/controls.tsx";
import { CopyButton } from "../../../shared/ui/CopyButton.tsx";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import {
  GitPullRequestIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from "../../../shared/ui/icons.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { formatLastOpened } from "../../../shared/workspaceText.ts";
import {
  listGithubPullFiles,
  listGithubReviewComments,
  readGithubPull,
  type GithubPullRequest,
  type GithubReviewComment,
  type GithubRepository,
} from "../review/codehubReview.ts";
import {
  issueKey,
  type GithubReviewWorkspace,
  type IssueLocation,
} from "../review/githubReviewWorkspace.ts";
import { GithubReviewResource } from "./GithubReviewResource.tsx";
import { GithubPullFiles } from "./GithubPullFiles.tsx";
import { GithubPullSummary } from "./GithubPullSummary.tsx";
import { GitLineTotals } from "./GitLineStats.tsx";
import {
  GithubPullNotes,
  type GithubNoteLocation,
} from "./GithubPullNotes.tsx";

const detailTabs = [
  { value: "overview", label: "摘要" },
  { value: "files", label: "更改" },
] as const;
type DetailTab = (typeof detailTabs)[number]["value"];
const noComments: readonly GithubReviewComment[] = [];

interface ReviewProps {
  repository: GithubRepository;
  number: number;
  workbench: Pick<WorkbenchService, "openExternal" | "showToast">;
  review: GithubReviewWorkspace;
}

export function GithubPullRequestReview(props: ReviewProps) {
  const { repository, number, review } = props;
  const viewer = useRegisteredSnapshot(review.state, (value) => value?.viewer);
  const read = review.read;
  const load = useCallback(
    (signal: AbortSignal) => readGithubPull(repository, number, signal, read),
    [repository, number, read],
  );
  return (
    <GithubReviewResource
      load={load}
      install={read.codehub.install}
      loadingLabel="正在读取请求…"
    >
      {(pr) => (
        <GithubPullReviewContent
          key={pr.head.sha + ":" + (viewer ?? "")}
          {...props}
          pr={pr}
          viewer={viewer}
        />
      )}
    </GithubReviewResource>
  );
}

function GithubPullReviewContent({
  repository,
  number,
  workbench,
  review,
  pr,
  viewer,
}: ReviewProps & {
  pr: GithubPullRequest;
  viewer?: string | null;
}) {
  const id = useId();
  const notesId = id + "-notes";
  const notesHidden = useRegisteredSnapshot(
    review.state,
    (value) => value?.notesHidden,
  );
  const read = review.read;
  const root = useRef<HTMLElement>(null);
  const target =
    viewer && repository.host && pr.state === "open" && pr.head.sha
      ? { repository, number, viewer, revision: pr.head.sha }
      : undefined;
  const key = target ? issueKey(target) : "";
  const draft = useRegisteredSnapshot(
    review.state,
    (value) => value?.drafts[key],
  );
  const marker = useRegisteredSnapshot(
    review.state,
    (value) => value?.submitted[key],
  );
  const focusedMarker = useRef(marker);
  const [tab, selectTab] = useState<DetailTab>("files");
  const [selected, setSelected] = useState<string>();
  const [revealAttempt, setRevealAttempt] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [published, setPublished] = useState<{
    attempt: number;
    marker?: string;
    comments: readonly GithubReviewComment[];
    error?: string;
  }>();
  const url = pr.webUrl;
  const loadFiles = useCallback(
    (signal: AbortSignal) =>
      listGithubPullFiles(repository, number, signal, read),
    [repository, number, read],
  );
  const comments = published?.comments ?? noComments;
  const locations = useMemo<GithubNoteLocation[]>(
    () =>
      comments.flatMap((comment) =>
        comment.line && comment.path
          ? [
              {
                key: comment.id,
                path: comment.path,
                startLine: comment.startLine,
                line: comment.line,
                side: comment.side ?? "RIGHT",
              },
            ]
          : [],
      ),
    [comments],
  );

  const focusNote = useCallback(
    (key: string) => {
      review.setNotesHidden(false);
      setSelected(key);
      requestAnimationFrame(() => {
        const note = root.current?.querySelector<HTMLElement>(
          "#" + CSS.escape("github-note-" + key),
        );
        note?.focus({ preventScroll: true });
        note?.scrollIntoView({ block: "nearest" });
      });
    },
    [review],
  );

  useEffect(() => {
    const controller = new AbortController();
    void listGithubReviewComments(
      repository,
      number,
      controller.signal,
      read,
    ).then(
      ({ items }) => {
        if (controller.signal.aborted) return;
        setPublished({ attempt, marker, comments: items });
        if (marker && marker !== focusedMarker.current) {
          const issue = items.find((item) =>
            item.body.trimEnd().endsWith(marker),
          );
          if (issue) {
            focusedMarker.current = marker;
            focusNote(issue.id);
          }
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setPublished((previous) => ({
            attempt,
            marker,
            comments: previous?.comments ?? noComments,
            error: error instanceof Error ? error.message : "读取 Issue 失败。",
          }));
      },
    );
    return () => controller.abort();
  }, [repository, number, read, attempt, marker, focusNote]);

  function revealLocation(key: string) {
    setSelected(key);
    setRevealAttempt((previous) => previous + 1);
    selectTab("files");
  }

  function startIssue(location: IssueLocation) {
    review.setNotesHidden(false);
    setSelected(undefined);
    if (!draft?.body.trim() && !draft?.isSending) {
      review.editIssue(key, { ...location, id: crypto.randomUUID(), body: "" });
    } else if (
      draft.path !== location.path ||
      draft.startLine !== location.startLine ||
      draft.line !== location.line ||
      draft.side !== location.side
    ) {
      workbench.showToast({
        message: "请先提交或取消正在编辑的 Issue。",
        variant: "warn",
      });
    }
    requestAnimationFrame(() => {
      root.current
        ?.querySelector<HTMLTextAreaElement>(
          "#" + CSS.escape(notesId + "-body"),
        )
        ?.focus();
    });
  }

  async function submitIssue() {
    if (!target) return;
    if (await review.submitIssue(target))
      workbench.showToast({ message: "Issue 已提交", variant: "ok" });
  }

  const isLoadingIssues =
    published?.attempt !== attempt || published.marker !== marker;
  const status = pr.merged
    ? "已合并"
    : pr.state === "closed"
      ? "已关闭"
      : pr.draft
        ? "草稿"
        : "开放";
  return (
    <section
      ref={root}
      className="@container flex h-full min-h-0 min-w-0 flex-col text-ui-base"
    >
      <header className="shrink-0 space-y-2 border-b border-line bg-base px-4 pt-3 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm text-ink-mute">
            <Badge
              tone={
                status === "已合并"
                  ? "info"
                  : status === "开放"
                    ? "ok"
                    : "neutral"
              }
            >
              <GitPullRequestIcon className="ui-icon-14" />
              {status}
            </Badge>
            <span className="wrap-anywhere">
              {repository.owner}/{repository.name} #{pr.number}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {url && (
              <>
                <CopyButton
                  label="复制请求链接"
                  getText={() => url}
                  iconOnly
                  size="md"
                />
                <ActionButton
                  tone="secondary"
                  size="compact"
                  onClick={() => {
                    void workbench.openExternal(url).catch(() =>
                      workbench.showToast({
                        message: "无法打开 CodeHub 页面",
                        variant: "warn",
                      }),
                    );
                  }}
                >
                  在 CodeHub 打开
                </ActionButton>
              </>
            )}
          </div>
        </div>
        <PageHeader
          title={pr.title}
          description={
            <span className="inline-flex max-w-full flex-wrap gap-x-2 gap-y-1">
              {pr.user && (
                <span className="font-medium text-ink">{pr.user.login}</span>
              )}
              {pr.created_at && (
                <time dateTime={pr.created_at}>
                  {formatLastOpened(pr.created_at)}
                </time>
              )}
              <span
                className="min-w-0 truncate font-mono"
                data-hint={pr.head.ref + " → " + pr.base.ref}
              >
                {pr.head.ref} → {pr.base.ref}
              </span>
            </span>
          }
        />
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            groupLabel="请求内容"
            value={tab}
            options={detailTabs.map((item) => ({
              ...item,
              id: id + "-" + item.value + "-tab",
              panelId: id + "-" + item.value + "-panel",
            }))}
            onChange={selectTab}
            tabs
          />
          {pr.additions !== undefined && pr.deletions !== undefined && (
            <span className="text-ui-sm">
              <GitLineTotals added={pr.additions} removed={pr.deletions} />
            </span>
          )}
          <ActionButton
            className="ml-auto"
            size="compact"
            tone="ghost"
            aria-expanded={!notesHidden}
            aria-controls={notesHidden ? undefined : notesId}
            leadingIcon={
              notesHidden ? (
                <PanelRightOpenIcon className="ui-icon-16" />
              ) : (
                <PanelRightCloseIcon className="ui-icon-16" />
              )
            }
            onClick={() => review.setNotesHidden(!notesHidden)}
          >
            {notesHidden ? "显示 Issue" : "隐藏 Issue"}
          </ActionButton>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden @[46rem]:flex-row">
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <div
            id={id + "-overview-panel"}
            role="tabpanel"
            aria-labelledby={id + "-overview-tab"}
            hidden={tab !== "overview"}
            className="h-full overflow-auto"
          >
            {tab === "overview" && (
              <GithubPullSummary
                repository={repository}
                pr={pr}
                comments={comments}
                openExternal={workbench.openExternal}
              />
            )}
          </div>
          <div
            id={id + "-files-panel"}
            role="tabpanel"
            aria-labelledby={id + "-files-tab"}
            hidden={tab !== "files"}
            className="h-full"
          >
            <GithubReviewResource
              load={loadFiles}
              install={read.codehub.install}
              loadingLabel="正在读取文件变更…"
            >
              {(page) => (
                <GithubPullFiles
                  key={pr.head.sha + ":" + revealAttempt}
                  page={page}
                  treeWidth={review.treeWidth}
                  revealComment={locations.find(
                    (note) => note.key === selected,
                  )}
                  notes={locations}
                  draft={selected ? undefined : draft}
                  onFocusNote={focusNote}
                  onAddIssue={target ? startIssue : undefined}
                />
              )}
            </GithubReviewResource>
          </div>
        </div>
        {!notesHidden && (
          <GithubPullNotes
            id={notesId}
            notesWidth={review.notesWidth}
            canCreate={!!target}
            draft={draft}
            editDraft={(value) => review.editIssue(key, value)}
            submitIssue={() => void submitIssue()}
            comments={comments}
            isLoading={isLoadingIssues}
            error={isLoadingIssues ? undefined : published?.error}
            retry={() => setAttempt((previous) => previous + 1)}
            selected={selected}
            onReveal={revealLocation}
            openExternal={workbench.openExternal}
          />
        )}
      </div>
    </section>
  );
}
