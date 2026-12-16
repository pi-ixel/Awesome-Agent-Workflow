import { isAbsolutePath, pathKey, projectFolderPath, REMOTE_PROJECT_PREFIX } from "../../../shared/panelPaths.ts";
import {
  sameSessionAgent,
  sessionAgentId,
  createSessionDeletions,
} from "./sessionDeletion.ts";
import { createSessionGroups } from "./sessionGroups.ts";
import type { HostStorage } from "../../host/types.ts";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import { createSessionCatalog } from "./catalog.ts";
import { createSessionForks } from "./sessionForks.ts";
import { createSessionActivityStore, sessionActivityKey } from "./sessionActivityStore.ts";
import type { DeleteSessionTarget } from "./sessionDeletion.ts";
import { createSessionArchiveStore } from "./sessionArchiveStore.ts";
import type { Logger } from "../../../shared/logging/logger.ts";
import { createSessionMetadata, type SessionRecords, type StoredListing } from "./sessionMetadata.ts";
import { bindNativeSessionTitles } from "./sessionTitles.ts";

function readOwnerKey(key: string): [string, string, string] | undefined {
  try {
    const input: unknown = JSON.parse(key);
    if (Array.isArray(input) && input.length === 3 && input.every((value) => typeof value === "string"))
      return input as [string, string, string];
  } catch {
    // 跳过不完整的浏览器旧配置键。
  }
}

export function createProjectSessionIndexes(storage: HostStorage, logger?: Logger, initial?: SessionRecords) {
  const scope = new AbortController();
  const metadata = initial && createSessionMetadata(storage, initial);
  bindNativeSessionTitles(metadata);
  const deletions = createSessionDeletions(storage);
  const forks = createSessionForks(storage);
  const modelProbeStorageKey = "aaw-desktop/model-probe-sessions.v1";
  const modelProbes = new Set<string>();
  const ownerKey = (project: string, agent: string, id: string) =>
    JSON.stringify([
      sessionAgentId(agent) ?? agent,
      pathKey(projectFolderPath(project)),
      id,
    ]);
  const modelProbeKey = ({ workspacePath, agentKey, sessionId }: DeleteSessionTarget) =>
    ownerKey(workspacePath, agentKey, sessionId);
  try {
    const saved: unknown = JSON.parse(
      storage.getItem(modelProbeStorageKey) ?? "[]",
    );
    if (Array.isArray(saved)) {
      for (const key of saved) {
        if (typeof key !== "string") continue;
        const value: unknown = JSON.parse(key);
        if (Array.isArray(value) && typeof value[0] === "string" &&
            typeof value[1] === "string" && typeof value[2] === "string") {
          modelProbes.add(ownerKey(value[1], value[0], value[2]));
        }
      }
    }
  } catch (error) {
    logger?.warn("读取模型探测会话记录失败", { error: String(error) });
  }
  const isModelProbe = (target: DeleteSessionTarget) =>
    modelProbes.has(modelProbeKey(target));
  const retainedSessions = (agent: string) => storage.managed?.retainedSessions?.(agent) ?? [];
  const deletionView = createSnapshotView(deletions.store, (state) => state);
  const activity = createSessionActivityStore(scope.signal, storage, metadata, initial?.records);
  const directoryStorageKey = "aaw-desktop/session-working-directories.v1";
  let workingDirectories: Record<string, unknown> = {};
  try {
    const saved: unknown = JSON.parse(storage.getItem(directoryStorageKey) ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved))
      workingDirectories = saved as Record<string, unknown>;
  } catch (error) {
    logger?.warn("读取会话工作目录失败", { error: String(error) });
  }
  const ownersKey = "aaw-desktop/session-project-owners.v1";
  // 没有原生元数据服务时也与项目归属一起提交，旧版字符串记录仍表示 ACP。
  const browserRuntimes = new Map<string, string>();
  const serializeOwners = (entries: Readonly<Record<string, string>>, sources = browserRuntimes) =>
    JSON.stringify(Object.fromEntries(Object.entries(entries).map(([key, project]) => [
      key, sources.has(key) ? { project, runtimeId: sources.get(key) } : project,
    ])));
  let owners: Readonly<Record<string, string>> = {};
  const ownershipConflicts = new Set(initial?.conflicts.map((key) => JSON.stringify(key)));
  const isOwnershipUncertain = (project: string, agent: string, id: string) =>
    ownershipConflicts.has(ownerKey(project, agent, id));
  try {
    const saved: unknown = initial
      ? Object.fromEntries(initial.records.map((record) =>
          [ownerKey(record.project, record.agentId, record.sessionId), record.project]))
      : JSON.parse(storage.getItem(ownersKey) ?? "{}");
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      const entries: Record<string, string> = {};
      for (const [key, value] of Object.entries(saved) as [string, unknown][]) {
        if (!readOwnerKey(key)) continue;
        if (typeof value === "string" && isAbsolutePath(value)) entries[key] = value;
        else if (value && typeof value === "object" && "project" in value &&
          typeof value.project === "string" && isAbsolutePath(value.project) &&
          "runtimeId" in value && typeof value.runtimeId === "string") {
          entries[key] = value.project;
          browserRuntimes.set(key, value.runtimeId);
        }
      }
      owners = entries;
    }
  } catch (error) {
    logger?.warn("读取会话项目归属失败", { error: String(error) });
  }
  const crossProjectAgents = new Set(initial?.crossProjectAgentIds);
  const requiresListingRegistration = (project: string, agent: string) =>
    crossProjectAgents.has(sessionAgentId(agent) ?? agent) &&
    !pathKey(projectFolderPath(project)).startsWith(REMOTE_PROJECT_PREFIX);
  const crossProjectKey = (agent: string, id: string) => JSON.stringify([sessionAgentId(agent) ?? agent, id]);
  const crossProjectOwners = new Map<string, string | null>();
  const rememberOwner = (project: string, agent: string, id: string) => {
    if (!requiresListingRegistration(project, agent)) return;
    const key = crossProjectKey(agent, id);
    const previous = crossProjectOwners.get(key);
    if (previous === undefined) crossProjectOwners.set(key, project);
    else if (previous !== null && pathKey(previous) !== pathKey(project))
      crossProjectOwners.set(key, null);
  };
  for (const [key, project] of Object.entries(owners)) {
    const identity = readOwnerKey(key);
    if (identity) rememberOwner(project, identity[0], identity[2]);
  }
  const legacyOwners = new Map<string, string>();
  for (const key of Object.keys(workingDirectories)) {
    try {
      const [agent, project, id]: unknown[] = JSON.parse(key) as unknown[];
      if (typeof agent === "string" && typeof project === "string" && typeof id === "string")
        legacyOwners.set(ownerKey(project, agent, id), project);
    } catch {
      // 跳过无法恢复的旧键。
    }
  }
  const ownerOf = (project: string, agent: string, id: string) => {
    if (requiresListingRegistration(project, agent)) {
      const known = crossProjectOwners.get(crossProjectKey(agent, id));
      if (known) return known;
    }
    const key = ownerKey(project, agent, id);
    return owners[key] ?? legacyOwners.get(key) ??
      retainedSessions(agent).find((entry) => ownerKey(entry.project, agent, entry.sessionId) === key)?.project;
  };
  function runtimeOf(project: string, agent: string, id: string): string | undefined {
    const record = metadata?.get(project, agent, id);
    if (record) return record.metadata.runtimeId ?? "acp";
    return browserRuntimes.get(ownerKey(project, agent, id)) ??
      (ownerOf(project, agent, id) ? "acp" : undefined);
  }
  const catalog = createSessionCatalog(
    scope.signal,
    (target) => {
      const owner = ownerOf(target.workspacePath, target.agentKey, target.sessionId);
      return isOwnershipUncertain(target.workspacePath, target.agentKey, target.sessionId) ||
        (owner !== undefined && pathKey(owner) !== pathKey(target.workspacePath)) ||
        deletions.blocked(target) || isModelProbe(target);
    },
    retainedSessions,
    metadata?.list,
    requiresListingRegistration,
    forks,
  );
  let writes = Promise.resolve();
  function claimSessionProject(project: string, agentKey: string, sessionId: string, cwd?: string, source?: string): Promise<void> {
    const operation = writes.then(async () => {
      const owner = ownerOf(project, agentKey, sessionId);
      if (isOwnershipUncertain(project, agentKey, sessionId) ||
          (owner && pathKey(owner) !== pathKey(project)))
        throw new Error("该会话属于其他项目");
      const previous = runtimeOf(project, agentKey, sessionId);
      const runtimeId = source ?? previous ?? "acp";
      if (previous !== undefined && previous !== runtimeId)
        throw new Error("会话来源与当前运行方式不一致，已保留原会话");
      if (metadata) {
        await storage.managed!.flushConfiguration?.();
        const failure = storage.managed!.configurationError?.();
        if (failure) throw new Error(failure);
        const value = cwd && isAbsolutePath(cwd) && pathKey(cwd) !== pathKey(projectFolderPath(project)) &&
          metadata.get(project, agentKey, sessionId)?.metadata.cwd !== cwd
          ? { kind: "cwd" as const, value: cwd }
          : undefined;
        await metadata.write(project, agentKey, sessionId, value, runtimeId);
        owners = { ...owners, [ownerKey(project, agentKey, sessionId)]: project };
        rememberOwner(project, agentKey, sessionId);
        catalog.refreshVisibility();
        return;
      }
      const key = ownerKey(project, agentKey, sessionId);
      if (owners[key]) return;
      const next = { ...owners, [key]: project };
      const sources = new Map(browserRuntimes);
      if (runtimeId !== "acp") sources.set(key, runtimeId);
      const value = serializeOwners(next, sources);
      if (storage.setConfigurationItem) await storage.setConfigurationItem(ownersKey, value);
      else storage.setItem(ownersKey, value);
      owners = next;
      if (runtimeId !== "acp") browserRuntimes.set(key, runtimeId);
      rememberOwner(project, agentKey, sessionId);
      catalog.refreshVisibility();
    });
    writes = operation.catch(() => {});
    return operation;
  }
  const saveWorkingDirectories = () =>
    storage.setItem(directoryStorageKey, JSON.stringify(workingDirectories));
  const archive = createSessionArchiveStore(
    storage,
    catalog.store.getState,
    scope.signal,
    logger,
    (path, id, agentKey) =>
      !!agentKey &&
      deletions.blocked({ workspacePath: path, sessionId: id, agentKey }),
    metadata && initial && { backend: metadata, initial: initial.records, claim: claimSessionProject },
  );
  const groups = createSessionGroups();
  const catalogView = createSnapshotView(catalog.store, (state) => state);
  const activityView = createSnapshotView(activity, ({ entries, unreadReplies }) => ({ entries, unreadReplies }));
  const archiveView = createSnapshotView(archive, ({ notice, archivedSessions, metadata }) => ({
    notice,
    archivedSessions,
    metadata,
  }));
  return {
    catalog,
    forks,
    runtimeOf,
    requiresListingRegistration,
    async saveListings(project: string, agentKey: string, sessions: readonly StoredListing[], runtimeId = "acp") {
      if (!sessions.length) return;
      const registerUnseen = runtimeId !== "acp" || requiresListingRegistration(project, agentKey);
      const eligible = sessions.filter(({ sessionId }) => {
        const previous = runtimeOf(project, agentKey, sessionId);
        if (previous !== undefined && previous !== runtimeId) return false;
        if (!registerUnseen) return true;
        const owner = ownerOf(project, agentKey, sessionId);
        return !isOwnershipUncertain(project, agentKey, sessionId)
          && (!owner || pathKey(owner) === pathKey(project));
      });
      if (!metadata) {
        if (registerUnseen) for (const { sessionId } of eligible)
          await claimSessionProject(project, agentKey, sessionId, undefined, runtimeId);
        return;
      }
      const saved = await metadata.saveListings(project, agentKey, eligible, registerUnseen, runtimeId);
      if (scope.signal.aborted || !saved.length) return;
      owners = {
        ...owners,
        ...Object.fromEntries(saved.map(({ sessionId }) => [ownerKey(project, agentKey, sessionId), project])),
      };
      for (const { sessionId } of saved) rememberOwner(project, agentKey, sessionId);
      catalog.refreshVisibility();
    },
    retainedSessions,
    ownerOf,
    isOwnershipUncertain,
    workflowOwner(cwd: string, sessionIds: readonly string[]) {
      const ids = new Set(sessionIds);
      const primary = pathKey(projectFolderPath(cwd));
      const matches = ([, root, id]: [string, string, string]) => root === primary && ids.has(id);
      if ([...ownershipConflicts].some((key) => matches(JSON.parse(key) as [string, string, string])))
        return null;
      let owner: { project: string; agentId: string } | undefined;
      for (const [key, project] of Object.entries(owners)) {
        const identity = readOwnerKey(key);
        if (!identity || !matches(identity)) continue;
        const [agentId] = identity;
        if (owner && (owner.agentId !== agentId || pathKey(owner.project) !== pathKey(project))) return null;
        owner = { project, agentId };
      }
      return owner;
    },
    claimSessionProject,
    async relocateProjectSessions(from: string, to: string): Promise<void> {
      const fromKey = pathKey(projectFolderPath(from));
      const toKey = pathKey(projectFolderPath(to));
      if (!fromKey || !toKey || fromKey === toKey || scope.signal.aborted) return;

      const operation = writes.then(async () => {
        if (metadata) {
          await metadata.relocateProject(from, to);
        }
        let ownersChanged = false;
        const nextOwners: Record<string, string> = {};
        for (const [rawKey, rawProject] of Object.entries(owners)) {
          const identity = readOwnerKey(rawKey);
          if (identity && (identity[1] === fromKey || pathKey(rawProject) === fromKey)) {
            const [agentId, , sessionId] = identity;
            const migratedKey = ownerKey(to, agentId, sessionId);
            nextOwners[migratedKey] ??= to;
            const source = browserRuntimes.get(rawKey);
            if (source) {
              browserRuntimes.set(migratedKey, source);
              browserRuntimes.delete(rawKey);
            }
            if (crossProjectOwners.get(crossProjectKey(agentId, sessionId)) !== null) {
              rememberOwner(to, agentId, sessionId);
            }
            ownersChanged = true;
          } else {
            nextOwners[rawKey] ??= rawProject;
          }
        }
        if (ownersChanged) {
          owners = nextOwners;
          if (!metadata) {
            const serialized = serializeOwners(nextOwners);
            if (storage.setConfigurationItem)
              await storage.setConfigurationItem(ownersKey, serialized);
            else storage.setItem(ownersKey, serialized);
          }
        }

        for (const [legacyKey, legacyProject] of [...legacyOwners.entries()]) {
          const identity = readOwnerKey(legacyKey);
          if (identity && (identity[1] === fromKey || pathKey(legacyProject) === fromKey)) {
            legacyOwners.delete(legacyKey);
            const migratedKey = ownerKey(to, identity[0], identity[2]);
            if (!legacyOwners.has(migratedKey)) legacyOwners.set(migratedKey, to);
          }
        }

        let wdChanged = false;
        for (const [rawKey, cwd] of Object.entries(workingDirectories)) {
          try {
            const parsed: unknown = JSON.parse(rawKey);
            if (
              Array.isArray(parsed) &&
              typeof parsed[0] === "string" &&
              typeof parsed[1] === "string" &&
              typeof parsed[2] === "string" &&
              pathKey(parsed[1]) === fromKey
            ) {
              delete workingDirectories[rawKey];
              const nextKey = sessionActivityKey(to, parsed[2], parsed[0]);
              workingDirectories[nextKey] ??=
                typeof cwd === "string" && pathKey(cwd) === fromKey ? to : cwd;
              wdChanged = true;
            }
          } catch {
            /* ignore malformed legacy key */
          }
        }
        if (wdChanged && !metadata) saveWorkingDirectories();

        const actState = activity.getState();
        let actChanged = false;
        const nextEntries = { ...actState.entries };
        for (const [key, entry] of Object.entries(actState.entries)) {
          if (pathKey(entry.project) !== fromKey) continue;
          delete nextEntries[key];
          const nextKey = sessionActivityKey(to, entry.sessionId, entry.agentKey);
          nextEntries[nextKey] ??= { ...entry, project: to };
          actChanged = true;
        }
        const nextUnread = { ...actState.unreadReplies };
        for (const [key, entry] of Object.entries(actState.unreadReplies)) {
          if (pathKey(entry.project) !== fromKey) continue;
          delete nextUnread[key];
          const nextKey = sessionActivityKey(to, entry.sessionId, entry.agentId);
          nextUnread[nextKey] ??= { ...entry, project: to };
          actChanged = true;
        }
        if (actChanged) {
          activity.setState({ entries: nextEntries, unreadReplies: nextUnread });
        }

        const archState = archive.getState();
        let archChanged = false;
        const nextArchived = new Set<string>();
        const nextArchMeta = { ...archState.metadata };
        for (const key of archState.archivedSessions) {
          const parts = key.split("\0");
          if (parts[0] === fromKey && parts[1]) {
            const migratedKey =
              parts.length >= 3 ? `${toKey}\0${parts[1]}\0${parts[2]}` : `${toKey}\0${parts[1]}`;
            nextArchived.add(migratedKey);
            const existingMeta = nextArchMeta[key];
            if (existingMeta) {
              nextArchMeta[migratedKey] ??= { ...existingMeta, projectPath: to };
              delete nextArchMeta[key];
            }
            archChanged = true;
          } else {
            nextArchived.add(key);
          }
        }
        if (archChanged) {
          if (!metadata) {
            storage.setItem("aaw-desktop/archived-sessions.v1", JSON.stringify([...nextArchived]));
            storage.setItem(
              "aaw-desktop/archived-session-metadata.v1",
              JSON.stringify(nextArchMeta),
            );
          }
          archive.setState({ archivedSessions: nextArchived, metadata: nextArchMeta });
        }

        await forks.relocate(from, to);
        catalog.relocateCatalogProject(from, to);
        catalog.refreshVisibility();
      });
      writes = operation.catch(() => {});
      return operation;
    },
    finishSessionRecovery: storage.managed?.finishSessionRecovery,
    isModelProbe,
    rememberModelProbe(target: DeleteSessionTarget) {
      modelProbes.add(modelProbeKey(target));
      catalog.excludeSessions([target]);
      storage.setItem(modelProbeStorageKey, JSON.stringify([...modelProbes]));
    },
    deletions,
    deletionView: deletionView.snapshot,
    activity,
    archive,
    catalogView: catalogView.snapshot,
    activityView: activityView.snapshot,
    archiveView: archiveView.snapshot,
    groups,
    workingDirectory(project: string, agentKey: string, sessionId: string) {
      if (metadata) return metadata.get(project, agentKey, sessionId)?.metadata.cwd ?? undefined;
      const cwd = workingDirectories[sessionActivityKey(project, sessionId, agentKey)];
      return typeof cwd === "string" && isAbsolutePath(cwd) ? cwd : undefined;
    },
    rememberWorkingDirectory(project: string, agentKey: string, sessionId: string, cwd: string) {
      if (metadata) return; // 原生工作目录在确认会话归属时与身份一起登记。
      const key = sessionActivityKey(project, sessionId, agentKey);
      if (!isAbsolutePath(cwd) || pathKey(cwd) === pathKey(project) || workingDirectories[key] === cwd) return;
      workingDirectories[key] = cwd;
      saveWorkingDirectories();
    },
    forgetSessionMetadata({ workspacePath, agentKey, sessionId }: DeleteSessionTarget) {
      metadata?.forget(workspacePath, agentKey, sessionId);
      activity.getState().forget(workspacePath, sessionId, agentKey);
      if (metadata) return;
      const key = sessionActivityKey(workspacePath, sessionId, agentKey);
      if (!(key in workingDirectories)) return;
      delete workingDirectories[key];
      saveWorkingDirectories();
    },
    async forgetArchived(target: DeleteSessionTarget): Promise<void> {
      const state = archive.getState();
      const archivedSessions = new Set(state.archivedSessions);
      const archiveMetadata = { ...state.metadata };
      for (const key of [...archivedSessions]) {
        const [path, id, encoded] = key.split("\0");
        if (path !== pathKey(target.workspacePath) || id !== target.sessionId)
          continue;
        if (encoded) {
          let owner: string;
          try {
            owner = decodeURIComponent(encoded);
          } catch {
            continue;
          }
          if (!sameSessionAgent(owner, target.agentKey)) continue;
        }
        archivedSessions.delete(key);
        delete archiveMetadata[key];
      }
      if (!metadata) storage.setItem(
        "aaw-desktop/archived-sessions.v1",
        JSON.stringify([...archivedSessions]),
      );
      if (!metadata) storage.setItem(
        "aaw-desktop/archived-session-metadata.v1",
        JSON.stringify(archiveMetadata),
      );
      await (storage.managed?.flushConfiguration?.() ?? storage.managed?.flush?.());
      const error = storage.managed?.configurationError?.();
      if (error) throw new Error(error);
      if (
        archive.getState().archivedSessions !== state.archivedSessions ||
        archive.getState().metadata !== state.metadata
      )
        return this.forgetArchived(target);
      const notice = state.notice;
      archive.setState({
        archivedSessions,
        metadata: archiveMetadata,
        notice:
          notice &&
          pathKey(notice.workspacePath) === pathKey(target.workspacePath) &&
          notice.sessionId === target.sessionId
            ? null
            : notice,
      });
    },
    dispose() {
      if (scope.signal.aborted) return;
      scope.abort();
      catalog.resetCatalog();
      activity.getState().reset();
      archive.setState({
        notice: null,
        archivedSessions: new Set(),
        metadata: {},
      });
      groups.dispose();
      deletionView.dispose();
      catalogView.dispose();
      activityView.dispose();
      archiveView.dispose();
    },
  };
}
