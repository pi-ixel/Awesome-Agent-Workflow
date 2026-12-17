import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly children?: readonly SessionSummary[];
  /** 有 ID 时只能重试打开，没有 ID 时需要用户核对候选项。 */
  readonly pendingFork?: { readonly sessionId?: string };
  /** Original Agent title, before any local rename. */
  readonly nativeTitle?: string;
  readonly updatedAt: string | null;
}

export type SessionListStatus =
  | { state: "loading" | "unsupported" }
  | { state: "ready"; incomplete?: boolean }
  | { state: "error"; message: string };

export interface SessionCatalogState {
  readonly agentKey: string | null;
  readonly supportsFork?: boolean;
  /** 连接过的 Agent 是否支持分支；没连接过的没有记录。 */
  readonly forkSupport?: Readonly<Record<string, boolean>>;
  readonly sessionsByPath: Readonly<Record<string, readonly SessionSummary[]>>;
  readonly statusByPath: Readonly<Record<string, SessionListStatus>>;
}

export interface SessionActivity {
  readonly agentKey?: string;
  /** 插件或定时任务打开的会话：提醒由它们负责，避免把一轮当作整件事完成。 */
  readonly externallyManaged?: boolean;
  /** 插件内嵌的临时会话（如 Supervisor 的对话），不算在项目里干活。 */
  readonly isEphemeral?: boolean;
  readonly project: string;
  readonly sessionId: string;
  readonly status:
    "running" | "waiting" | "completed" | "failed" | "cancelled" | "idle";
  readonly unread: boolean;
  readonly pending: number;
}

export interface SessionActivityState {
  readonly entries: Readonly<Record<string, SessionActivity>>;
  readonly unreadReplies: Readonly<Record<string, UnreadSessionReply>>;
}

export interface UnreadSessionReply {
  readonly agentId: string;
  readonly agentKey: string;
  readonly project: string;
  readonly sessionId: string;
}

export interface ArchiveMetadata {
  readonly projectPath: string;
  readonly title: string;
  readonly updatedAt: string | null;
}

export interface SessionArchiveSnapshot {
  readonly metadata: Readonly<Record<string, ArchiveMetadata>>;
  readonly notice: {
    readonly workspacePath: string;
    readonly sessionId: string;
    readonly agentKey: string | null;
  } | null;
  readonly archivedSessions: ReadonlySet<string>;
}

export interface SessionArchiveState extends SessionArchiveSnapshot {
  readonly dismissNotice: () => void;
  readonly archiveWithNotice: (
    workspacePath: string,
    sessionId: string,
  ) => void | Promise<void>;
  readonly archiveSession: (
    workspacePath: string,
    sessionId: string,
    agentKey?: string | null,
    showNotice?: boolean,
  ) => void | Promise<void>;
  readonly unarchiveSession: (
    workspacePath: string,
    sessionId: string,
    agentKey?: string | null,
  ) => void | Promise<void>;
}

export interface ProjectSessionIndexes {
  readonly catalog: ReadonlySnapshot<SessionCatalogState>;
  readonly activity: ReadonlySnapshot<SessionActivityState>;
  readonly archive: ReadonlySnapshot<SessionArchiveState>;
}
