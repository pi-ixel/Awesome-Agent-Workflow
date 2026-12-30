import { CodehubError } from "../codehub/errors.ts";
import type { CodehubCli } from "../codehub/cli.ts";
import type { CodehubKind, CodehubThread } from "../codehub/types.ts";
import type { ReviewInbox, ReviewItem, ReviewGroup } from "./reviewGroups.ts";

export interface GithubRepository {
  readonly owner: string;
  readonly name: string;
  readonly host?: string;
  readonly kind?: CodehubKind;
  readonly webUrl?: string;
}
export interface GithubReviewTarget {
  readonly repository: GithubRepository;
  readonly number?: number;
}
export interface GithubPullRequest {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  user: { login: string } | null;
  base: { ref: string };
  head: { ref: string; sha: string };
  additions?: number;
  deletions?: number;
  changed_files?: number;
  created_at?: string;
  webUrl?: string;
  pipelineStatus?: string;
  approvedCount?: number;
}
export interface GithubPullFile {
  filename: string;
  previous_filename?: string;
  additions: number;
  deletions: number;
  patch?: string;
  notice?: string;
}
export interface GithubReviewComment {
  id: string;
  user: { login: string } | null;
  path: string;
  startLine?: number;
  line: number | null;
  side?: "LEFT" | "RIGHT";
  body: string;
  discussion: string;
  resolved: boolean;
}
export interface GithubPage<T> {
  readonly items: readonly T[];
  readonly hasMore: boolean;
}
export interface GithubRead {
  readonly codehub: CodehubCli;
}

function backend(read?: GithubRead) {
  const cli = read?.codehub;
  if (!cli) throw new Error("CodeHub 后端不可用，请检查桌面端配置。");
  return cli;
}
export function repositoryOf(project: string, host?: string): GithubRepository {
  const parts = project
    .trim()
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "")
    .split("/");
  const name = parts.pop();
  if (
    !name ||
    !parts.length ||
    [...parts, name].some((s) => !s || s === "." || s === "..")
  )
    throw new Error("无效的 CodeHub 项目路径。");
  return { owner: parts.join("/"), name, host };
}
export function projectOf(repo: GithubRepository) {
  return repo.owner + "/" + repo.name;
}
export function githubRepoKey(repo: GithubRepository) {
  return ((repo.host ? repo.host + "#" : "") + projectOf(repo)).toLowerCase();
}

const scopes = {
  merge: "assigned_to_me",
  inspection: "need_my_review",
  created: "created_by_me",
} as const;

function isOpen(item: Pick<ReviewItem, "state">) {
  return item.state === "open" || item.state === "opened";
}

export function isOpenForInspection(item: Pick<ReviewItem, "state" | "draft">) {
  return isOpen(item) && !item.draft;
}

export async function loadCodehubPersonalInbox(
  signal: AbortSignal,
  read: GithubRead,
): Promise<ReviewInbox> {
  signal.throwIfAborted();
  const cli = backend(read);
  const groups: Record<ReviewGroup, Map<string, ReviewItem>> = {
    merge: new Map(),
    inspection: new Map(),
    created: new Map(),
  };
  const failedHosts = new Set<string>();
  let firstError: Error | undefined;
  let successCount = 0;
  // 四条并行队列，每条顺序请求三个分组，避免同时启动十二个 Node 进程。
  await Promise.all(
    ["yellow", "open"].flatMap((host) =>
      (["mr", "cr"] as const).map(async (kind) => {
        for (const group of Object.keys(scopes) as ReviewGroup[]) {
          signal.throwIfAborted();
          try {
            const list = await cli.listRequests({
              personal: true,
              kind,
              host,
              state: group === "inspection" ? "opened" : "all",
              scope: scopes[group],
            });
            successCount++;
            for (const item of list) {
              if (
                !item.projectPath ||
                (group === "inspection"
                  ? !isOpenForInspection(item)
                  : !isOpen(item))
              )
                continue;
              let repository: GithubRepository;
              try {
                repository = {
                  ...repositoryOf(item.projectPath, host),
                  kind,
                  webUrl: item.webUrl,
                };
              } catch {
                failedHosts.add(host);
                firstError ??= new Error("部分项目路径无效。");
                continue;
              }
              const key = githubRepoKey(repository) + "#" + item.iid;
              if (groups[group].get(key)?.repository.kind === "mr") continue;
              groups[group].set(key, {
                ...item,
                repository,
                number: item.iid,
                revision: item.headSha,
              });
            }
          } catch (cause) {
            failedHosts.add(host);
            firstError ??=
              cause instanceof Error ? cause : new CodehubError("unknown");
          }
        }
      }),
    ),
  );
  signal.throwIfAborted();
  if (!successCount) throw firstError ?? new CodehubError("unknown");
  const sorted = (group: ReviewGroup) =>
    [...groups[group].values()].sort(
      (a, b) =>
        (Date.parse(b.updatedAt ?? "") || 0) -
          (Date.parse(a.updatedAt ?? "") || 0) || b.number - a.number,
    );
  return {
    merge: sorted("merge"),
    inspection: sorted("inspection"),
    created: sorted("created"),
    ...(failedHosts.size
      ? {
          warning:
            [...failedHosts].sort().join("、") +
            " 部分待办未能加载。" +
            (firstError?.message ?? ""),
        }
      : {}),
  };
}

export async function readGithubPull(
  repo: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPullRequest> {
  signal.throwIfAborted();
  const detail = await backend(read).viewRequest(
    projectOf(repo),
    number,
    repo.kind,
    repo.host,
  );
  signal.throwIfAborted();
  if (!detail || detail.iid !== number)
    throw new Error("未找到对应的 CodeHub 请求，请刷新后重试。");
  return {
    number,
    title: detail.title,
    body: detail.description,
    state: detail.isOpen ? "open" : "closed",
    draft: detail.draft,
    merged: detail.state === "merged",
    user: detail.author ? { login: detail.author } : null,
    base: { ref: detail.targetBranch ?? "—" },
    head: { ref: detail.sourceBranch ?? "—", sha: detail.headSha ?? "" },
    additions: detail.addedLines,
    deletions: detail.removedLines,
    changed_files: detail.changedFiles,
    created_at: detail.createdAt,
    webUrl: detail.webUrl ?? repo.webUrl,
    pipelineStatus: detail.pipelineStatus,
    approvedCount: detail.approvedCount,
  };
}
export async function listGithubPullFiles(
  repo: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPage<GithubPullFile>> {
  signal.throwIfAborted();
  const changes = await backend(read).changes(
    projectOf(repo),
    number,
    repo.kind,
    repo.host,
  );
  signal.throwIfAborted();
  return {
    hasMore: false,
    items: changes.map((f) => ({
      filename: f.path,
      previous_filename: f.isRenamed ? f.oldPath : undefined,
      additions: f.addedLines,
      deletions: f.removedLines,
      patch: f.isBinary || f.isTooLarge ? undefined : f.diff,
      notice: f.isBinary
        ? "二进制文件不提供文本差异。"
        : f.isTooLarge
          ? "文件过大，请在 CodeHub 中查看。"
          : undefined,
    })),
  };
}
export function displayReviewBody(comment: GithubReviewComment) {
  return comment.body.replace(
    /\r?\n\r?\n<!-- aaw-review:[a-f\d-]+ -->\s*$/i,
    "",
  );
}

export function commentsOf(
  threads: readonly CodehubThread[],
): GithubReviewComment[] {
  return threads.flatMap((thread) => {
    const notes = thread.notes.filter((n) => !n.isSystem);
    return notes.map((n) => ({
      id: thread.id + "/" + n.id,
      discussion: thread.id,
      resolved: thread.resolved,
      user: n.author ? { login: n.author } : null,
      path: thread.path ?? "",
      startLine: thread.startLine,
      line: thread.line ?? null,
      side: thread.side === "old" ? ("LEFT" as const) : ("RIGHT" as const),
      body: n.body,
    }));
  });
}
export async function listGithubReviewComments(
  repo: GithubRepository,
  number: number,
  signal: AbortSignal,
  read?: GithubRead,
): Promise<GithubPage<GithubReviewComment>> {
  signal.throwIfAborted();
  const threads = await backend(read).threads(
    projectOf(repo),
    number,
    repo.host,
  );
  signal.throwIfAborted();
  return { items: commentsOf(threads), hasMore: false };
}
