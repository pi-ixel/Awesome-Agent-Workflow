/**
 * 找会话：过去做过什么、一段时间里有哪些动静，以及能不能接着用的依据。
 *
 * - 覆盖全部项目和各个 Agent，只读本机记录，不启动 Agent；
 * - 依据都是事实：多久没动、上下文用了多少、是否空闲、有没有没提交的改动、做过什么；
 *   查不到的留空，不估算；
 * - 工作流的会话按运行归在一起；流程还在走时由工作流安排，不另外派活；
 * - Supervisor 自己的对话也在内，标明是它自己的，只能参考；正在进行的那段不列。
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
  SessionSearchResult,
  SessionTimeRange,
} from "../../host/types.ts";
import type { ProjectService } from "../../project/service.ts";
import type { SessionActivity } from "../../project/types.ts";
import {
  isOpen,
  sameSession,
  sessionOf,
  statusText,
  type Matter,
  type SessionRef,
} from "../matters/model.ts";

export interface SessionCandidate extends SessionRef {
  /** 打开和读取会话用的 Agent 标识。 */
  readonly agentKey: string;
  readonly agentName: string;
  /** 不是在 AAW 里开的、来自本机外部历史时，来源的名字（如终端里的 Codex）。 */
  readonly externalSource?: string;
  /** Supervisor 自己的对话。 */
  readonly isOwn: boolean;
  readonly updatedAt: number | null;
  readonly isArchived: boolean;
  readonly totalTurns: number;
  /** 上下文用掉的百分比；Agent 不提供时为空。 */
  readonly contextPercent: number | null;
  readonly snippet: string | null;
  readonly turn: number | null;
  /** 对上了哪些词。 */
  readonly matched: readonly string[];
  readonly editedFiles: readonly string[];
  /** 它改过的文件里，现在还没提交的。 */
  readonly uncommitted: readonly string[];
  /** 所在的工作流运行和它做的那一步。 */
  readonly run: { readonly title: string; readonly step: string } | null;
  /** 在 Supervisor 这里做过的事。 */
  readonly history: readonly string[];
  /** 指定的时间段里做了什么。 */
  readonly span?: SessionSearchHit["span"];
  /** 现在在做什么；空闲且没有新回复时为空。 */
  readonly state: string;
  /** 正在用它的事项。 */
  readonly matter: { readonly title: string; readonly status: string } | null;
  /** 关联的看板待办。 */
  readonly tasks: readonly string[];
  /** 现在不能接着用的原因；能用时为空。 */
  readonly blocked: string;
  /** 现在不能从它分出新会话的原因；能分时为空。 */
  readonly forkBlocked: string;
}

export interface SessionFinderDeps {
  readonly search:
    | ((request: SessionSearchRequest) => Promise<SessionSearchResult>)
    | undefined;
  readonly project: Pick<ProjectService, "sessions">;
  readonly projects: () => readonly { readonly path: string }[];
  readonly matters: () => readonly Matter[];
  /** 用户不让看的项目。 */
  readonly excluded?: () => readonly string[];
  /** 提问用的临时副本，不算会话。 */
  readonly copies?: () => readonly string[];
  /** Supervisor 自己的工作目录；正在那里进行的对话不列。 */
  readonly home?: () => string | null;
  readonly taskTitles?: (
    session: Pick<SessionRef, "workspacePath" | "sessionId">,
  ) => readonly string[];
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

export const toRef = ({
  workspacePath,
  agentId,
  sessionId,
  title,
}: SessionRef): SessionRef => ({ workspacePath, agentId, sessionId, title });

const commitLimit = 20;
const fileLimit = 12;

/** 把记录里的相对、绝对路径统一成可比较的写法。 */
const fileKey = (root: string, file: string) =>
  pathKey(/^([a-z]:[\\/]|[\\/])/i.test(file) ? file : `${root}/${file}`);

/** 要人看一眼或还在跑的才有说法。 */
const stateText = (entry: SessionActivity | undefined): string => {
  switch (entry?.status) {
    case "running":
      return "运行中";
    case "waiting":
      return "在等你处理";
    case "failed":
      return "出错";
    case "completed":
      return entry.unread ? "有新回复没看" : "";
    default:
      return "";
  }
};

const ownReason = "这是 Supervisor 自己的对话，只能参考";

const listed = (names: readonly string[], limit: number) =>
  names.slice(0, limit).join("、") +
  (names.length > limit ? ` 等 ${names.length} 个` : "");

export function createSessionFinder(deps: SessionFinderDeps) {
  const cwdOf = (hit: Pick<SessionSearchHit, "cwd">, path: string) =>
    hit.cwd ?? projectFolderPath(path);

  const knownPath = (path: string) =>
    deps.projects().find((project) => pathKey(project.path) === pathKey(path))
      ?.path;

  function runOf(session: Pick<SessionRef, "workspacePath" | "sessionId">) {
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
          id: group.id,
          title: group.title,
          step: member.title,
          isOpen: group.status === "running" || group.status === "waiting",
        };
    }
    return null;
  }

  const activityOf = (
    session: Pick<SessionRef, "workspacePath" | "sessionId">,
  ) =>
    Object.values(deps.project.sessions.activity.getState().entries).find(
      (entry) =>
        entry.sessionId === session.sessionId &&
        pathKey(entry.project) === pathKey(session.workspacePath),
    );

  const workOf = (session: SessionRef, exceptMatterId?: string) =>
    deps
      .matters()
      .filter((matter) => isOpen(matter) && matter.id !== exceptMatterId)
      .flatMap((matter) =>
        matter.works
          .filter(
            (work) => work.status !== "closed" && work.status !== "planned",
          )
          .map((work) => ({ matter, work })),
      )
      .find(({ work }) => {
        const used = sessionOf(work);
        return used !== undefined && sameSession(used, session);
      });

  /**
   * 现在能不能接着用它；不能时说明原因。
   * 分出新会话不动原会话，所以它正忙或正被别的事项用着都可以，忙时轮到再分。
   * startingFor：这个事项就要开始用它，自己占着不算；会话正忙只是要等，也不算不能用。
   */
  function blockedReason(
    session: SessionRef,
    options: { readonly isFork?: boolean; readonly startingFor?: string } = {},
  ): string {
    const agent = deps.agent(session.agentId);
    if (!agent) return "它用的 Agent 不在 AAW 里，只能查阅记录";
    if (!knownPath(session.workspacePath)) return "它的项目不在项目列表里";
    if (options.isFork)
      return runOf(session)?.isOpen
        ? "所在的工作流还没结束"
        : deps.project.sessions.catalog.getState().forkSupport?.[agent.key] ===
            false
          ? `${agent.name} 不支持分出会话`
          : "";
    if (runOf(session)?.isOpen) return "所在的工作流还没结束";
    const holder = workOf(session, options.startingFor);
    if (holder) return `正用于「${holder.matter.title}」`;
    if (options.startingFor) return "";
    const activity = activityOf(session);
    return activity?.status === "running" || activity?.status === "waiting"
      ? stateText(activity)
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

  /** Supervisor 正在进行的对话：调用工具的就是它，列出来只会命中刚说的话。 */
  function talking(): readonly string[] {
    const home = deps.home?.();
    if (!home) return [];
    return Object.values(deps.project.sessions.activity.getState().entries)
      .filter(
        (entry) =>
          pathKey(entry.project) === pathKey(home) &&
          (entry.status === "running" || entry.status === "waiting"),
      )
      .map((entry) => entry.sessionId);
  }

  async function enrich(
    hits: readonly SessionSearchHit[],
  ): Promise<readonly SessionCandidate[]> {
    const known = hits.map((hit) => ({
      hit,
      workspacePath: knownPath(hit.project) ?? hit.project,
    }));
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
        const session: SessionRef = {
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
        const holder = workOf(session)?.matter;
        const changed = dirty.get(root);
        const at = hit.updatedAt ? Date.parse(hit.updatedAt) : NaN;
        return {
          ...session,
          agentKey: agent?.key ?? hit.agentId,
          agentName: agent?.name ?? hit.sourceName ?? hit.agentId,
          ...(hit.sourceName ? { externalSource: hit.sourceName } : {}),
          isOwn: hit.isSupervisor === true,
          updatedAt: Number.isFinite(at) ? at : null,
          isArchived: hit.isArchived,
          totalTurns: hit.totalTurns,
          contextPercent:
            usage?.used != null && usage.capacity > 0
              ? Math.round((usage.used / usage.capacity) * 100)
              : (hit.contextPercent ?? null),
          snippet: hit.snippet,
          turn: hit.turn,
          matched: hit.matched ?? [],
          editedFiles: hit.editedFiles,
          uncommitted: hit.editedFiles.filter((file) =>
            changed?.has(fileKey(root, file)),
          ),
          run: run && { title: run.title, step: run.step },
          history: deps
            .matters()
            .filter(
              (matter) =>
                matter.outcome === "completed" &&
                matter.works.some(
                  (work) => work.session && sameSession(work.session, session),
                ),
            )
            .map((matter) => matter.title),
          ...(hit.span ? { span: hit.span } : {}),
          state: stateText(activityOf(session)),
          matter: holder
            ? { title: holder.title, status: statusText(holder) }
            : null,
          tasks: deps.taskTitles?.(session) ?? [],
          blocked: hit.isSupervisor ? ownReason : blockedReason(session),
          forkBlocked: hit.isSupervisor
            ? ownReason
            : blockedReason(session, { isFork: true }),
        };
      }),
    );
  }

  async function find(
    options: {
      /** 同一件事的几种说法，每种是空格分开的关键词。 */
      readonly queries?: readonly string[];
      /** 只找这个项目；留空时找全部项目。 */
      readonly project?: string | null;
      /** 只要项目列表里的。 */
      readonly isListed?: boolean;
      readonly sessionIds?: readonly string[];
      /** 这段时间里有对话的。 */
      readonly range?: SessionTimeRange;
      /** 只要正在运行、等你处理、出错或有新回复没看的。 */
      readonly isActive?: boolean;
      readonly offset?: number;
      readonly limit?: number;
    } = {},
  ): Promise<{
    readonly total: number;
    readonly sessions: readonly SessionCandidate[];
    /** 终端里的历史太多，这次没有看全。 */
    readonly isIncomplete?: boolean;
  }> {
    if (!deps.search) return { total: 0, sessions: [] };
    const { total, hits, isIncomplete } = await deps.search({
      query: "",
      queries: (options.queries ?? [])
        .map((query) => query.trim())
        .filter(Boolean),
      excludedProjects: (deps.excluded?.() ?? []).map(pathKey),
      ...(options.project
        ? { projects: [pathKey(options.project)] }
        : options.isListed
          ? { projects: deps.projects().map(({ path }) => pathKey(path)) }
          : {}),
      ...(options.sessionIds ? { sessionIds: options.sessionIds } : {}),
      ...(options.isActive
        ? {
            sessionIds: Object.values(
              deps.project.sessions.activity.getState().entries,
            )
              .filter((entry) => !entry.isEphemeral && stateText(entry))
              .map((entry) => entry.sessionId),
          }
        : {}),
      excluded: [...(deps.copies?.() ?? []), ...talking()],
      ...options.range,
      offset: options.offset ?? 0,
      limit: options.limit ?? 20,
    });
    return {
      total,
      sessions: await enrich(hits),
      ...(isIncomplete ? { isIncomplete } : {}),
    };
  }

  async function get(
    sessionId: string,
    options: { readonly workspacePath?: string } = {},
  ): Promise<SessionCandidate | undefined> {
    if (!deps.search || !sessionId) return undefined;
    const { sessions } = await find({
      sessionIds: [sessionId],
      project: options.workspacePath,
      limit: 1,
    });
    return sessions[0];
  }

  /**
   * 会话停下之后项目里发生了什么，只列事实。查不到的部分不写；
   * 什么都没变时返回空。
   */
  async function changesSince(session: SessionRef): Promise<string> {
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
      .matters()
      .filter(
        (matter) =>
          matter.outcome === "completed" &&
          matter.updatedAt > since &&
          matter.works.some(
            (work) =>
              pathKey(work.project) === pathKey(session.workspacePath) &&
              !(work.session && sameSession(work.session, session)),
          ),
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
            (matter) =>
              `- ${matter.title}${matter.result ? `：${matter.result}` : ""}`,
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
