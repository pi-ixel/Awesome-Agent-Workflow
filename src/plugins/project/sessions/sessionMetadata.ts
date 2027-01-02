import { pathKey } from "../../../shared/panelPaths.ts";
import type { HostStorage } from "../../host/types.ts";
import { sessionAgentId } from "./sessionDeletion.ts";

export interface StoredArchive {
  readonly title: string;
  readonly updatedAt: string | null;
}

export interface StoredListing {
  readonly sessionId: string;
  readonly title?: string | null;
  readonly updatedAt?: string | null;
}

interface SessionRecord {
  readonly agentId: string;
  readonly project: string;
  readonly sessionId: string;
  readonly title: string | null;
  readonly metadata: {
    readonly runtimeId?: string;
    readonly archive: StoredArchive | null;
    readonly unread: boolean;
    readonly cwd: string | null;
    readonly listing?: Omit<StoredListing, "sessionId">;
  };
}

export interface SessionRecords {
  readonly records: readonly SessionRecord[];
  readonly conflicts: readonly [string, string, string][];
  readonly crossProjectAgentIds?: readonly string[];
}

type SessionChange =
  | { kind: "archive"; value: StoredArchive | null }
  | { kind: "unread"; value: boolean }
  | { kind: "cwd" | "title"; value: string | null };

export function createSessionMetadata(
  storage: HostStorage,
  initial: SessionRecords,
) {
  const owner = (project: string, agent: string, sessionId: string) => ({
    agentId: sessionAgentId(agent) ?? agent,
    project: pathKey(project),
    sessionId,
  });
  const key = ({ agentId, project, sessionId }: ReturnType<typeof owner>) =>
    JSON.stringify([agentId, project, sessionId]);
  const records = new Map(
    initial.records.map((record) => [
      key(owner(record.project, record.agentId, record.sessionId)),
      record,
    ]),
  );
  const pending = new Map<string, Promise<void>>();
  const get = (project: string, agent: string, sessionId: string) =>
    records.get(key(owner(project, agent, sessionId)));
  const getOrCreate = (identity: ReturnType<typeof owner>, runtimeId: string) => records.get(key(identity)) ?? {
    ...identity,
    title: null,
    metadata: { runtimeId, archive: null, unread: false, cwd: null },
  };

  function write(
    project: string,
    agent: string,
    sessionId: string,
    change?: SessionChange,
    source?: string,
  ): Promise<void> {
    const identity = owner(project, agent, sessionId);
    const recordKey = key(identity);
    const previous = pending.get(recordKey);
    const task = (previous?.catch(() => {}) ?? Promise.resolve())
      .then(async () => {
        const current = records.get(recordKey);
        const runtimeId = source ?? current?.metadata.runtimeId ?? "acp";
        if (current && (current.metadata.runtimeId ?? "acp") !== runtimeId)
          throw new Error("会话来源与当前运行方式不一致，已保留原会话");
        if (!change && current) return;
        await storage.managed!.request<void>("session_metadata_update", {
          owner: identity,
          change,
          ...(runtimeId !== "acp" && { runtimeId }),
        });
        const record = getOrCreate(identity, runtimeId);
        records.set(
          recordKey,
          change?.kind === "title"
            ? { ...record, title: change.value }
            : change
              ? {
                  ...record,
                  metadata: { ...record.metadata, [change.kind]: change.value },
                }
              : record,
        );
      })
      .finally(() => {
        if (pending.get(recordKey) === task) pending.delete(recordKey);
      });
    pending.set(recordKey, task);
    return task;
  }

  return {
    get,
    list: () => records.values(),
    async saveListings(project: string, agent: string, sessions: readonly StoredListing[], registerUnseen = false, runtimeId = "acp") {
      const { agentId, project: projectPath } = owner(project, agent, "");
      const changed = sessions.filter(({ sessionId, title, updatedAt }) => {
        const record = get(projectPath, agentId, sessionId);
        if (record && (record.metadata.runtimeId ?? "acp") !== runtimeId) return false;
        if (registerUnseen && !record) return true;
        const listing = record?.metadata.listing;
        return (title != null && title !== listing?.title) ||
          (updatedAt != null && updatedAt !== listing?.updatedAt);
      });
      if (!changed.length) return [];
      const saved = await storage.managed!.request<StoredListing[]>("session_metadata_save_listings", {
        project: { agentId, project: projectPath },
        sessions: changed,
        ...(runtimeId !== "acp" && { runtimeId }),
      });
      for (const { sessionId, ...listing } of saved) {
        const identity = owner(projectPath, agentId, sessionId);
        const record = getOrCreate(identity, runtimeId);
        records.set(key(identity), { ...record, metadata: { ...record.metadata, listing } });
      }
      return saved;
    },
    write,
    forget: (project: string, agent: string, sessionId: string) =>
      records.delete(key(owner(project, agent, sessionId))),
    async relocateProject(from: string, to: string): Promise<void> {
      const fromRoot = pathKey(from);
      const toRoot = pathKey(to);
      if (!fromRoot || !toRoot || fromRoot === toRoot) return;
      if (storage.managed?.available()) {
        await storage.managed.request<void>("session_metadata_relocate_project", {
          from,
          to,
        });
      }
      for (const [recordKey, entry] of [...records.entries()]) {
        if (pathKey(entry.project) !== fromRoot) continue;
        records.delete(recordKey);
        const nextIdentity = owner(to, entry.agentId, entry.sessionId);
        const nextKey = key(nextIdentity);
        if (!records.has(nextKey)) {
          const nextCwd =
            entry.metadata.cwd && pathKey(entry.metadata.cwd) === fromRoot
              ? to
              : entry.metadata.cwd;
          records.set(nextKey, {
            ...entry,
            project: nextIdentity.project,
            metadata: { ...entry.metadata, cwd: nextCwd },
          });
        }
      }
    },
  };
}

export type SessionMetadata = ReturnType<typeof createSessionMetadata>;
