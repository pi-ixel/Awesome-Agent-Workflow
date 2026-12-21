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
import { GitPullRequestIcon } from "../../../shared/ui/icons.tsx";
import { PageHeader } from "../../../shared/ui/PageHeader.tsx";
import { formatLastOpened } from "../../../shared/workspaceText.ts";
import {
  listGithubPullFiles,
  listGithubReviewComments,
  readGithubPull,
  type GithubPullRequest,
  type GithubRead,
  type GithubReviewComment,
  type GithubRepository,
} from "../review/codehubReview.ts";
import {
  emptyDrafts,
  githubDraftKey,
  visibleReviewDrafts,
  type GithubDraftScope,
  type GithubDraft,
} from "../review/githubReviewDrafts.ts";
import type { GithubReviewWorkspace } from "../review/githubReviewWorkspace.ts";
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
  review?: GithubReviewWorkspace;
}

export function GithubPullRequestReview(props: ReviewProps) {
  const { repository, number, review } = props;
  const viewer = useRegisteredSnapshot(review?.state, (value) => value?.viewer);
  const read = viewer ? review?.read : undefined;
  const load = useCallback(
    (signal: AbortSignal) => readGithubPull(repository, number, signal, read),
    [repository, number, read],
  );
  return (
    <GithubReviewResource load={load} loadingLabel="正在读取请求…">
      {(pr) => (
        <GithubPullReviewContent
          key={pr.head.sha + ":" + (viewer ?? "")}
          {...props}
          pr={pr}
          viewer={viewer}
          read={read}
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
  read,
}: ReviewProps & {
  pr: GithubPullRequest;
  viewer?: string | null;
  read?: GithubRead;
}) {
  const id = useId();
  const root = useRef<HTMLElement>(null);
  const [tab, selectTab] = useState<DetailTab>("files");
  const [selected, setSelected] = useState<string>();
  const [reveal, setReveal] = useState<{
    anchor: GithubNoteLocation;
    attempt: number;
  }>();
  const [attempt, setAttempt] = useState(0);
  const [published, setPublished] = useState<{
    attempt: number;
    comments: readonly GithubReviewComment[];
    error?: string;
  }>();
  const [justPublished, setJustPublished] = useState<
    readonly GithubReviewComment[]
  >([]);
  const url = pr.webUrl;
  const [newDraft, setNewDraft] = useState<GithubDraft>();
  const loadFiles = useCallback(
    (signal: AbortSignal) =>
      listGithubPullFiles(repository, number, signal, read),
    [repository, number, read],
  );
  const scope = useMemo<GithubDraftScope | undefined>(
    () =>
      viewer && pr.head.sha.trim()
        ? { viewer, repository, number, revision: pr.head.sha }
        : undefined,
    [viewer, repository, number, pr.head.sha],
  );
  const scopeKey = scope ? githubDraftKey(scope) : "";
  const allDrafts =
    useRegisteredSnapshot(review?.state, (value) => value?.scopes[scopeKey]) ??
    emptyDrafts;
  const drafts = useMemo(
    () => visibleReviewDrafts(allDrafts, review?.isAiInspectionEnabled),
    [allDrafts, review?.isAiInspectionEnabled],
  );
  const publishing = useRegisteredSnapshot(
    review?.state,
    (value) => value?.publishing,
  );
  const comments = useMemo(() => {
    const remote = published?.comments ?? noComments;
    const ids = new Set(remote.map((comment) => comment.id));
    return [
      ...remote,
      ...justPublished.filter((comment) => !ids.has(comment.id)),
    ];
  }, [published, justPublished]);
  const locations = useMemo<GithubNoteLocation[]>(
    () => [
      ...drafts
        .filter((draft) => draft.state === "pending")
        .map((draft) => ({ ...draft, key: draft.id })),
      ...comments.flatMap((comment) =>
        comment.line
          ? [
              {
                key: "remote-" + comment.id,
                path: comment.path,
                line: comment.line,
                side: comment.side ?? "RIGHT",
              },
            ]
          : [],
      ),
    ],
    [comments, drafts],
  );

  useEffect(() => {
    if (scope) review?.load(scope);
  }, [review, scope]);

  useEffect(() => {
    const controller = new AbortController();
    void listGithubReviewComments(
      repository,
      number,
      controller.signal,
      read,
    ).then(
      ({ items }) => {
        if (!controller.signal.aborted)
          setPublished({ attempt, comments: items });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setPublished({
            attempt,
            comments: noComments,
            error: error instanceof Error ? error.message : "读取批注失败。",
          });
      },
    );
    return () => controller.abort();
  }, [repository, number, read, attempt]);

  function revealLocation(anchor: GithubNoteLocation) {
    setSelected(anchor.key);
    setReveal((previous) => ({
      anchor,
      attempt: (previous?.attempt ?? 0) + 1,
    }));
    selectTab("files");
  }

  function focusNote(key: string) {
    setSelected(key);
    requestAnimationFrame(() => {
      const note = root.current?.querySelector<HTMLElement>(
        "#" + CSS.escape("github-note-" + key),
      );
      note?.focus({ preventScroll: true });
      note?.scrollIntoView({ block: "nearest" });
    });
  }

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
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden @[46rem]:grid @[46rem]:grid-cols-[minmax(0,1fr)_clamp(15rem,30%,21rem)]">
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
              loadingLabel="正在读取文件变更…"
            >
              {(page) => (
                <GithubPullFiles
                  key={pr.head.sha + ":" + (reveal?.attempt ?? 0)}
                  page={page}
                  treeWidth={review?.treeWidth}
                  revealComment={reveal?.anchor}
                  notes={locations}
                  onFocusNote={focusNote}
                  onAddComment={
                    scope && review && !newDraft && pr.state === "open"
                      ? (path, side, line) => {
                          const id = crypto.randomUUID();
                          setNewDraft({
                            id,
                            path,
                            side: side === "old" ? "LEFT" : "RIGHT",
                            line,
                            body: "",
                            title: "",
                            state: "pending",
                          });
                          setSelected(id);
                        }
                      : undefined
                  }
                />
              )}
            </GithubReviewResource>
          </div>
        </div>
        <GithubPullNotes
          key={scopeKey}
          drafts={drafts}
          newDraft={newDraft}
          closeDraft={() => setNewDraft(undefined)}
          scope={scope}
          review={review}
          publishing={publishing}
          comments={comments}
          isLoading={published?.attempt !== attempt}
          error={published?.attempt === attempt ? published.error : undefined}
          retry={() => setAttempt((previous) => previous + 1)}
          isOpen={pr.state === "open"}
          selected={selected}
          onReveal={revealLocation}
          onPublished={(comment) => {
            setJustPublished((previous) => [...previous, comment]);
            focusNote("remote-" + comment.id);
            setAttempt((previous) => previous + 1);
          }}
          openExternal={workbench.openExternal}
        />
      </div>
    </section>
  );
}
