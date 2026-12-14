/**
 * 找能用上的旧会话，并给出该不该用它的依据。
 *
 * - 内容搜索只读本机记录，不启动 Agent；
 * - 依据都是事实：多久没动、上下文用了多少、是否空闲、有没有没提交的改动、做过什么；
 *   查不到的留空，不估算；
 * - 工作流的会话按运行归在一起；流程还在走时由工作流安排，不另外派活。
 */
import {
  isRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import type {
  GitCommit,
  GitSnapshot,
  SessionSearchHit,
  SessionSearchRequest,
} from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { ArrangedSession, FollowUp } from "../followUps/state.ts";
import { arrangementOf, sameArranged } from "../followUps/state.ts";

export interface SessionCandidate extends Omit<ArrangedSession, "updatedAt"> {
  /** 打开和读取会话用的 Agent 标识。 */
  readonly agentKey: string;
  readonly agentName: string;
  readonly updatedAt: number | null;
  readonly isArchived: boolean;
  readonly totalTurns: number;
  /** 上下文用掉的百分比；Agent 不提供时为空。 */
  readonly contextPercent: number | null;
  readonly snippet: string | null;
  readonly turn: number | null;
  readonly editedFiles: readonly string[];
  /** 它改过的文件里，现在还没提交的。 */
  readonly uncommitted: readonly string[];
  /** 所在的工作流运行和它做的那一步。 */
  readonly run: { readonly title: string; readonly step: string } | null;
  /** 在 Supervisor 这里做过的事。 */
  readonly history: readonly string[];
  /** 现在不能接着用的原因；能用时为空。 */
  readonly blocked: string;
  /** 现在不能从它分出新会话的原因；能分时为空。 */
  readonly forkBlocked: string;
}

export interface SessionFinderDeps {
  readonly search:
    | ((request: SessionSearchRequest) => Promise<readonly SessionSearchHit[]>)
    | undefined;
  readonly project: Pick<ProjectService, "sessions">;
  readonly projects: () => readonly { readonly path: string }[];
  readonly items: () => readonly FollowUp[];
  /** 提问用的临时副本，不算会话。 */
  readonly isCopy?: (sessionId: string) => boolean;
  readonly agent: (
    agentId: string,
  ) => { readonly key: string; readonly name: string } | null;
  readonly contextUsage: (session: {
    readonly workspace: string;
    readonly agent: string;
    readonly session: string;
  }) => Promise<{
    readonly capacity: number;
    readonly used: number | null;
  } | null>;
  readonly git: {
    readonly status: (project: string) => Promise<GitSnapshot>;
    readonly commitsSince?: (
      project: string,
      since: string,
      limit: number,
    ) => Promise<readonly GitCommit[]>;
  };
}

/** 选中一个会话时记到跟进项上的内容。 */
export const toArranged = (
  { workspacePath, agentId, sessionId, title, updatedAt }: SessionCandidate,
  isFork = false,
): ArrangedSession => ({
  workspacePath,
  agentId,
  sessionId,
  title,
  ...(updatedAt ? { updatedAt } : {}),
  ...(isFork ? { isFork: true } : {}),
});

const commitLimit = 20;
const fileLimit = 12;

/** 把记录里的相对、绝对路径统一成可比较的写法。 */
const fileKey = (root: string, file: string) =>
  pathKey(/^([a-z]:[\\/]|[\\/])/i.test(file) ? file : `${root}/${file}`);

const listed = (names: readonly string[], limit: number) =>
  names.slice(0, limit).join("、") +
  (names.length > limit ? ` 等 ${names.length} 个` : "");

export function createSessionFinder(deps: SessionFinderDeps) {
  const cwdOf = (hit: Pick<SessionSearchHit, "cwd">, path: string) =>
    hit.cwd ?? projectFolderPath(path);

  function runOf(
    session: Pick<ArrangedSession, "workspacePath" | "sessionId">,
  ) {
    const groups =
      deps.project.sessions.groups.getState().byPath[
        pathKey(session.workspacePath)
      ] ?? [];
    for (const group of groups) {
      const member = group.members.find(
        ({ sessionId }) => sessionId === session.sessionId,
      );
      if (member)
        return {
          title: group.title,
          step: member.title,
          isOpen: group.status === "running" || group.status === "waiting",
        };
    }
    return null;
  }

  /**
   * 现在能不能按安排用它；不能时说明原因。exceptId 是正在选它的那条跟进项。
   * 分出新会话不动原会话，所以它正忙或正被别的跟进项用着都可以，忙时轮到再分。
   * canWait：已经确认过的，会话正忙只是要等，不算不能用。
   */
  function blockedReason(
    session: ArrangedSession,
    exceptId?: string | null,
    canWait = false,
  ): string {
    const agent = deps.agent(session.agentId);
    if (!agent) return "它用的 Agent 现在不可用";
    if (session.isFork)
      return runOf(session)?.isOpen
        ? "所在的工作流还没结束"
        : deps.project.sessions.catalog.getState().forkSupport?.[agent.key] ===
            false
          ? `${agent.name} 不支持分出会话`
          : "";
    const holder = deps
      .items()
      .find(
        (item) =>
          item.id !== exceptId &&
          item.status !== "done" &&
          item.status !== "proposed" &&
          sameArranged(arrangementOf(item), session),
      );
    if (holder) return `正用于「${holder.title}」`;
    if (runOf(session)?.isOpen) return "所在的工作流还没结束";
    if (canWait) return "";
    const activity = Object.values(
      deps.project.sessions.activity.getState().entries,
    ).find(
      (entry) =>
        entry.sessionId === session.sessionId &&
        pathKey(entry.project) === pathKey(session.workspacePath),
    );
    return activity?.status === "running"
      ? "运行中"
      : activity?.status === "waiting"
        ? "在等你处理"
        : "";
  }

  async function uncommittedByRoot(
    roots: ReadonlySet<string>,
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const entries = await Promise.all(
      [...roots].map(async (root) => {
        const snapshot = await deps.git.status(root).catch(() => null);
        return [
          root,
          new Set(
            snapshot?.repoRoot
              ? snapshot.changes.map((change) =>
                  fileKey(snapshot.repoRoot!, change.path),
                )
              : [],
          ),
        ] as const;
      }),
    );
    return new Map(entries);
  }

  async function enrich(
    hits: readonly SessionSearchHit[],
    exceptId?: string | null,
  ): Promise<readonly SessionCandidate[]> {
    const paths = new Map(
      deps.projects().map(({ path }) => [pathKey(path), path]),
    );
    const known = hits.flatMap((hit) => {
      const workspacePath = paths.get(hit.project);
      return workspacePath && !deps.isCopy?.(hit.sessionId)
        ? [{ hit, workspacePath }]
        : [];
    });
    const dirty = await uncommittedByRoot(
      new Set(
        known
          .filter(
            ({ hit, workspacePath }) =>
              hit.editedFiles.length && !isRemoteProjectPath(workspacePath),
          )
          .map(({ hit, workspacePath }) => cwdOf(hit, workspacePath)),
      ),
    );
    return Promise.all(
      known.map(async ({ hit, workspacePath }): Promise<SessionCandidate> => {
        const session: ArrangedSession = {
          workspacePath,
          agentId: hit.agentId,
          sessionId: hit.sessionId,
          title: hit.title,
        };
        const agent = deps.agent(hit.agentId);
        const root = cwdOf(hit, workspacePath);
        const usage = await deps
          .contextUsage({
            workspace: hit.project,
            agent: hit.agentId,
            session: hit.sessionId,
          })
          .catch(() => null);
        const run = runOf(session);
        const changed = dirty.get(root);
        const at = hit.updatedAt ? Date.parse(hit.updatedAt) : NaN;
        return {
          ...session,
          agentKey: agent?.key ?? hit.agentId,
          agentName: agent?.name ?? hit.agentId,
          updatedAt: Number.isFinite(at) ? at : null,
          isArchived: hit.isArchived,
          totalTurns: hit.totalTurns,
          contextPercent:
            usage?.used != null && usage.capacity > 0
              ? Math.round((usage.used / usage.capacity) * 100)
              : null,
          snippet: hit.snippet,
          turn: hit.turn,
          editedFiles: hit.editedFiles,
          uncommitted: hit.editedFiles.filter((file) =>
            changed?.has(fileKey(root, file)),
          ),
          run: run && { title: run.title, step: run.step },
          history: deps
            .items()
            .filter(
              (item) =>
                item.status === "done" &&
                item.outcome === "completed" &&
                sameArranged(arrangementOf(item), session),
            )
            .map((item) => item.title),
          blocked: blockedReason(session, exceptId),
          forkBlocked: blockedReason({ ...session, isFork: true }, exceptId),
        };
      }),
    );
  }

  async function find(
    options: {
      readonly query?: string;
      /** 只找这个项目；留空时找全部已知项目。 */
      readonly project?: string | null;
      readonly limit?: number;
      readonly exceptId?: string | null;
    } = {},
  ): Promise<readonly SessionCandidate[]> {
    if (!deps.search) return [];
    const projects = options.project
      ? [pathKey(options.project)]
      : deps.projects().map(({ path }) => pathKey(path));
    const hits = await deps.search({
      query: options.query?.trim() ?? "",
      projects,
      limit: options.limit ?? 20,
    });
    return enrich(hits, options.exceptId);
  }

  async function get(
    sessionId: string,
    options: {
      readonly workspacePath?: string;
      readonly exceptId?: string | null;
    } = {},
  ): Promise<SessionCandidate | undefined> {
    if (!deps.search || !sessionId) return undefined;
    const hits = await deps.search({
      sessionId,
      projects: options.workspacePath
        ? [pathKey(options.workspacePath)]
        : deps.projects().map(({ path }) => pathKey(path)),
      limit: 1,
    });
    return (await enrich(hits, options.exceptId))[0];
  }

  /**
   * 会话停下之后项目里发生了什么，只列事实。查不到的部分不写；
   * 什么都没变时返回空。
   */
  async function changesSince(session: ArrangedSession): Promise<string> {
    const candidate = await get(session.sessionId, {
      workspacePath: session.workspacePath,
    }).catch(() => undefined);
    const since = candidate?.updatedAt;
    if (!candidate || !since) return "";
    const root = projectFolderPath(session.workspacePath);
    const isRemote = isRemoteProjectPath(session.workspacePath);
    const commits =
      (isRemote
        ? undefined
        : await deps.git
            .commitsSince?.(root, new Date(since).toISOString(), commitLimit)
            .catch(() => undefined)) ?? [];
    const own = new Set(
      candidate.editedFiles.map((file) => fileKey(root, file)),
    );
    const repoRoot = commits.length
      ? (await deps.git.status(root).catch(() => null))?.repoRoot
      : null;
    const touched = [
      ...new Set(commits.flatMap((commit) => commit.files)),
    ].filter((file) => own.has(fileKey(repoRoot ?? root, file)));
    const finished = deps
      .items()
      .filter(
        (item) =>
          item.status === "done" &&
          item.outcome === "completed" &&
          item.project !== null &&
          pathKey(item.project) === pathKey(session.workspacePath) &&
          (item.trace.at(-1)?.at ?? 0) > since &&
          !sameArranged(arrangementOf(item), session),
      );
    const sections = [
      commits.length &&
        [
          `这期间有 ${commits.length}${commits.length === commitLimit ? " 个以上" : " 个"}提交：`,
          ...commits.map(
            (commit) =>
              `- ${commit.hash} ${commit.subject}${commit.files.length ? `（${listed(commit.files, 4)}）` : ""}`,
          ),
        ].join("\n"),
      touched.length &&
        `其中改到了你之前改过的文件：${listed(touched, fileLimit)}`,
      candidate.uncommitted.length &&
        `你之前改过的文件里，现在有未提交的改动：${listed(candidate.uncommitted, fileLimit)}`,
      finished.length &&
        [
          "同项目里做完的其他事：",
          ...finished.map(
            (item) =>
              `- ${item.title}${item.result?.text ? `：${item.result.text}` : ""}`,
          ),
        ].join("\n"),
    ].filter(Boolean);
    if (!sections.length) return "";
    return [
      `你上次停下是 ${new Date(since).toLocaleString("zh-CN", { hour12: false })}。`,
      ...sections,
      "以现在的文件内容为准，动手前先重新读一遍要改的地方。",
    ].join("\n\n");
  }

  return {
    isAvailable: Boolean(deps.search),
    find,
    get,
    blockedReason,
    changesSince,
  };
}

export type SessionFinder = ReturnType<typeof createSessionFinder>;
