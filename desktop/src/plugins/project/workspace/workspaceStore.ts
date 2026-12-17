import { sessionPinKey, parseSessionPinKey } from "../sessions/sessionPin.ts";
/**
 * 工作区 store：工作区选择、最近打开与置顶（本地持久化），以及「打开项目」
 * （activePath 即 ACP session 的 cwd 绑定点，参考 chrys 服务端 session/new
 * 的 cwd 参数）。
 *
 * 数据流约定（docs/engineering/conventions.md）：
 * - recent / pinned / toolPaths 持久化到本机记录，Project 实例创建时恢复。
 *
 * 置顶语义对齐 ZCode：置顶首先是**会话级**——task.pinned 使会话进入
 * 侧栏最顶的「置顶任务带」（project-sidebar/index.tsx:252-257
 * TID_PROJECT_PINNED_TASKS，会话菜单带 pin/unpin，TaskActionMenuContent
 * .tsx:89），项目级置顶带在其下（index.tsx:258-262）。desktop 的两组
 * 置顶各自持久化：
 * - pinnedPaths：项目钉选。JSON 持久化键仍是 `favorites`（不升版本、
 *   不写迁移脚本）——老用户的收藏集合原样恢复为置顶集合，「收藏 =
 *   置顶标记」数据等价，仅展示语义升级；
 * - pinnedSessions：会话钉选（键见 sessionPinKey）。v1 形状的**可选
 *   新增字段**，不升版本：老数据缺省为空集，老版本读取时忽略未知字段
 *   ——读写双向兼容，升版本反而会把 v1 的 recent / favorites / toolPaths
 *   全部作废。
 */
import { createStore } from "zustand";
import { createSnapshotView, type ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";

import { createLogger } from "../../../shared/logging/logger.ts";
import {
  isAbsolutePath,
  newProjectPath,
  projectFolderPath,
  isRemoteProjectPath,
  pathKey,
  parseRemoteProjectPath,
  preferredPath,
} from "../../../shared/panelPaths.ts";
import { basenameOf } from "../../../shared/workspaceText.ts";
import { isPrivateWorkspace, knownWorkspacePaths } from "./knownPaths.ts";
import type { HostStorage } from "../../host/types.ts";
import { defaultToolPaths, emptyWorkspace } from "./types.ts";
import type {
  ProjectFolderSave,
  ProjectFolders,
  RemovedProject,
  WorkspaceEntry,
  WorkspaceSnapshot,
  WorkspaceStoreState,
  WorkspaceToolPaths,
} from "./types.ts";


/** localStorage 持久化键（带版本号，形状变更时升版本）。 */
const STORAGE_KEY = "aaw-desktop/workspace/v1";

/** 会话置顶的持久化键：pathKey 归一 + \u0000 分隔（路径不产生该控制符，
 *  会话 id 是 agent 的 UUID 形态同样不含）。UI 经 resolvePinnedSession
 *  反查展示路径与标题（见 ProjectTree）。 */
export { sessionPinKey } from "../sessions/sessionPin.ts";

// --------------------------------------------------------------- 持久化辅助

interface PersistedShape {
  readonly version: 1;
  readonly recent: readonly WorkspaceEntry[];
  readonly removedProjects?: readonly RemovedProject[];
  readonly favorites: readonly string[];
  /** 可选新增（不升版本，见文件头）：会话级置顶键集合。 */
  readonly pinnedSessions?: readonly string[];
  readonly starredSessions?: readonly string[];
  readonly toolPaths: WorkspaceToolPaths;
  readonly projectFolders?: WorkspaceSnapshot["projectFolders"];
}

function readPersisted(storage: HostStorage): Partial<PersistedShape> | null {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      return null;
    }
    return sanitizePersisted(parsed as Record<string, unknown>);
  } catch {
    // 损坏数据按「无历史」处理
    return null;
  }
}

function sanitizePersisted(
  record: Record<string, unknown>,
): Partial<PersistedShape> | null {
  // 中间载体可变，返回前满足 PersistedShape 的 readonly 形状
  const out: {
    recent?: WorkspaceEntry[];
    removedProjects?: RemovedProject[];
    favorites?: string[];
    pinnedSessions?: string[];
    starredSessions?: string[];
    toolPaths?: WorkspaceToolPaths;
    projectFolders?: WorkspaceSnapshot["projectFolders"];
  } = {};
  if (Array.isArray(record["recent"])) {
    const recent: WorkspaceEntry[] = [];
    for (const item of record["recent"]) {
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as { path?: unknown }).path === "string" &&
        typeof (item as { lastOpenedAt?: unknown }).lastOpenedAt === "string"
      ) {
        recent.push({
          path: (item as { path: string }).path,
          lastOpenedAt: (item as { lastOpenedAt: string }).lastOpenedAt,
        });
      }
    }
    out.recent = recent;
  }
  if (Array.isArray(record["removedProjects"])) {
    out.removedProjects = record["removedProjects"].flatMap((item: unknown) => {
      if (typeof item !== "object" || item === null) return [];
      const { path, removedAt } = item as Partial<RemovedProject>;
      return typeof path === "string" && isAbsolutePath(path) &&
        typeof removedAt === "string" && Number.isFinite(Date.parse(removedAt))
        ? [{ path, removedAt }] : [];
    }).sort((a, b) => b.removedAt.localeCompare(a.removedAt));
  }
  if (Array.isArray(record["favorites"])) {
    out.favorites = record["favorites"].filter(
      (item): item is string => typeof item === "string",
    );
  }
  for (const field of ["pinnedSessions", "starredSessions"] as const) {
    const keys = record[field];
    if (Array.isArray(keys)) {
      out[field] = keys.filter((item): item is string =>
        typeof item === "string" && parseSessionPinKey(item) !== null);
    }
  }
  if (typeof record["toolPaths"] === "object" && record["toolPaths"] !== null) {
    const paths = record["toolPaths"] as Record<string, unknown>;
    out.toolPaths = {
      ...defaultToolPaths,
      ...Object.fromEntries(
        Object.entries(paths).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      ),
    };
  }
  const folders = record["projectFolders"];
  if (folders && typeof folders === "object" && !Array.isArray(folders)) {
    out.projectFolders = Object.fromEntries(
      Object.entries(folders).flatMap(([path, entry]: [string, unknown]) =>
        isAbsolutePath(path) &&
        entry &&
        typeof entry === "object" &&
        "name" in entry &&
        typeof entry.name === "string" &&
        "relatedPaths" in entry &&
        Array.isArray(entry.relatedPaths)
          ? [
              [
                pathKey(path),
                normalizeProjectFolders(path, {
                  name: entry.name,
                  relatedPaths: entry.relatedPaths.filter(
                    (value): value is string => typeof value === "string",
                  ),
                }),
              ],
            ]
          : [],
      ),
    );
  }
  return Object.keys(out).length > 0 ? out : null;
}

function normalizeProjectFolders(
  primary: string,
  folders: ProjectFolders,
): ProjectFolders {
  const seen = new Set([pathKey(projectFolderPath(primary))]);
  const remote = isRemoteProjectPath(primary);
  return {
    name: folders.name.trim(),
    relatedPaths: folders.relatedPaths.filter((path) => {
      const key = pathKey(path);
      if (
        !isAbsolutePath(path) ||
        seen.has(key) ||
        remote !== isRemoteProjectPath(path) ||
        (remote && !parseRemoteProjectPath(path))
      )
        return false;
      seen.add(key);
      return true;
    }),
  };
}

function findProjectByFolders(
  state: WorkspaceSnapshot,
  primary: string,
  relatedPaths: readonly string[],
  except?: string,
  paths = knownWorkspacePaths(state),
): string | undefined {
  const root = pathKey(projectFolderPath(primary));
  const related = new Set(relatedPaths.map((path) => pathKey(projectFolderPath(path))));
  return paths.find((path) => {
    if (pathKey(path) === pathKey(except ?? "") || pathKey(projectFolderPath(path)) !== root) return false;
    const existing = state.projectFolders?.[pathKey(path)]?.relatedPaths ?? [];
    return existing.length === related.size &&
      existing.every((folder) => related.has(pathKey(projectFolderPath(folder))));
  });
}

function serializeWorkspace(state: WorkspaceSnapshot): string {
  const payload: PersistedShape = {
    version: 1,
    recent: state.recentWorkspaces,
    removedProjects: state.removedProjects,
    favorites: state.pinnedPaths,
    pinnedSessions: state.pinnedSessions,
    starredSessions: state.starredSessions,
    toolPaths: state.toolPaths,
    projectFolders: state.projectFolders,
  };
  return JSON.stringify(payload);
}

/** 项目登记的真实路径；没登记过时原样返回。 */
function registeredPath(recent: readonly WorkspaceEntry[], path: string): string {
  const key = pathKey(path);
  const entry = recent.find((item) => pathKey(item.path) === key);
  return entry ? preferredPath(entry.path, path) : path;
}

/**
 * 已有项目原位更新时间；只有新增项目置顶，避免切换时侧栏跳动。
 * 这份列表就是项目列表，不设上限：项目只在用户移除时消失。
 */
function withRecentEntry(
  recent: readonly WorkspaceEntry[],
  path: string,
  lastOpenedAt = new Date().toISOString(),
): readonly WorkspaceEntry[] {
  const key = pathKey(path);
  if (recent.some((entry) => pathKey(entry.path) === key)) {
    return recent.map((entry) =>
      pathKey(entry.path) === key
        ? { ...entry, path: preferredPath(entry.path, path), lastOpenedAt }
        : entry,
    );
  }
  return [{ path, lastOpenedAt }, ...recent];
}

function assertPrimaryAvailable(state: WorkspaceSnapshot, path: string, except?: string) {
  const root = pathKey(projectFolderPath(path));
  if (knownWorkspacePaths(state).some((item) =>
    pathKey(item) !== pathKey(except ?? "") && pathKey(projectFolderPath(item)) === root,
  )) throw new Error("这个主目录已有项目，请打开已有项目");
}

function prepareRegistration(state: WorkspaceSnapshot, path: string, folders?: ProjectFolders) {
  const primary = path.trim();
  if (!primary) throw new Error("请选择主目录");
  const config = folders ? normalizeProjectFolders(primary, folders) : undefined;
  if (config && findProjectByFolders(state, primary, config.relatedPaths))
    throw new Error("这个主目录和关联目录的组合已有项目");
  assertPrimaryAvailable(state, primary, config ? undefined : primary);
  const saved = config && findProjectByFolders(
    state, primary, config.relatedPaths, undefined, Object.keys(state.projectFolders ?? {}),
  );
  const needsId = config && (config.relatedPaths.length > 0 || state.projectFolders?.[pathKey(primary)]);
  const target = saved || (needsId ? newProjectPath(primary) : primary);
  const openedAt = new Date().toISOString();
  return {
    target,
    apply: (current: WorkspaceSnapshot) => ({
      selectedPath: target,
      removedProjects: current.removedProjects.filter((entry) => pathKey(entry.path) !== pathKey(target)),
      recentWorkspaces: withRecentEntry(current.recentWorkspaces, target, openedAt),
      ...(config && { projectFolders: { ...current.projectFolders, [pathKey(target)]: config } }),
    }),
  };
}

function prepareFolderEdit(state: WorkspaceSnapshot, path: string, folders: ProjectFolders) {
  if (state.projectEditDisabled) throw new Error("当前接入方式不支持编辑项目目录");
  assertPrimaryAvailable(state,path,path);
  const config = normalizeProjectFolders(path, folders);
  if (findProjectByFolders(state, path, config.relatedPaths, path, [
    ...knownWorkspacePaths(state), ...Object.keys(state.projectFolders ?? {}),
  ]))
    throw new Error("这个主目录和关联目录的组合已有项目");
  return {
    target: path,
    apply: (current: WorkspaceSnapshot) => ({
      projectFolders: { ...current.projectFolders, [pathKey(path)]: config },
    }),
  };
}

// --------------------------------------------------------------- store 本体

export function workspaceCommands(source: ReadonlySnapshot<WorkspaceStoreState>) {
  const {
    selectWorkspace,
    registerPrivateWorkspace,
    openWorkspace,
    closeWorkspace,
    togglePinned,
    toggleSessionPinned,
    toggleSessionStarred,
    dismissConnectError,
    hydrateFromStorage,
    backfillWorkspaces,
    relocateSessionPins,
    updateProjectFolders,
    renameProject,
    restoreRemovedProject,
    forgetRemovedProjects,
  } = source.getState();
  return {
    findProjectByFolders: (primary: string, related: readonly string[], except?: string) =>
      findProjectByFolders(source.getState(), primary, related, except),
    backfillWorkspaces,
    relocateSessionPins,
    updateProjectFolders,
    renameProject,
    restoreRemovedProject,
    forgetRemovedProjects,
    selectWorkspace,
    registerPrivateWorkspace,
    openWorkspace,
    closeWorkspace,
    togglePinned,
    toggleSessionPinned,
    toggleSessionStarred,
    dismissConnectError,
    patchToolPaths(paths: Partial<WorkspaceToolPaths>) {
      const { toolPaths, setToolPaths } = source.getState();
      setToolPaths({ ...toolPaths, ...paths });
    },
    reloadWorkspacePreferences: hydrateFromStorage,
  };
}

export function createWorkspaceStore(
  storage: HostStorage,
  guardNavigation: (resume: () => void, path: string) => boolean,
  logger = createLogger("store"),
) {
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  let savingProject = false;
  let workspaceChangedWhileSaving = false;
  function persistWorkspace(): void {
    if (signal.aborted) return;
    // 确认写入期间，普通工作区写入不能把旧项目状态盖回磁盘。
    if (savingProject) {
      workspaceChangedWhileSaving = true;
      return;
    }
    try {
      storage.setItem(STORAGE_KEY, serializeWorkspace(store.getState()));
    } catch (error) {
      logger.warn("项目列表持久化写入失败", { error: String(error) });
    }
  }
  function assertProjectWritable(): void {
    if (signal.aborted) throw new Error("项目工作区已关闭");
    if (savingProject) throw new Error("项目正在保存，请稍后重试");
  }
  async function saveWorkspaceUpdate(
    apply: (state: WorkspaceSnapshot) => Partial<WorkspaceSnapshot>,
    binding?: ProjectFolderSave,
  ): Promise<void> {
    assertProjectWritable();
    const state = store.getState();
    if (!storage.setConfigurationItems) {
      if (binding) throw new Error("项目配置存储未就绪");
      const update = apply(state);
      storage.setItem(STORAGE_KEY, serializeWorkspace({ ...state, ...update }));
      store.setState(update);
      return;
    }
    savingProject = true;
    try {
      await storage.setConfigurationItems({
        ...binding?.configuration,
        [STORAGE_KEY]: serializeWorkspace({ ...state, ...apply(state) }),
      });
      binding?.publishBinding();
      if (!signal.aborted) store.setState(apply);
    } finally {
      savingProject = false;
      if (workspaceChangedWhileSaving) {
        workspaceChangedWhileSaving = false;
        persistWorkspace();
      }
    }
  }
  async function saveProjectFolders(
    path: string,
    folders: ProjectFolders,
    options: ProjectFolderSave,
  ): Promise<string> {
    const state = store.getState();
    const plan = options.edit
      ? prepareFolderEdit(state, path, folders)
      : prepareRegistration(state, path, folders);
    await saveWorkspaceUpdate(plan.apply, options);
    return plan.target;
  }
  const store = createStore<WorkspaceStoreState>()((set, get) => ({
    ...emptyWorkspace,

    registerProject: (path, folders) => {
      assertProjectWritable();
      const plan = prepareRegistration(get(), path, folders);
      set(plan.apply);
      persistWorkspace();
      return plan.target;
    },

    backfillWorkspaces: (entries) => {
      if (signal.aborted || !entries.length) return [];
      const added: string[] = [];
      set((state) => {
        const known = new Set(knownWorkspacePaths(state).map(pathKey));
        const removed = new Set(
          state.removedProjects.map((entry) => pathKey(entry.path)),
        );
        const nextEntries: WorkspaceEntry[] = [];
        const nextFolders: Record<string, ProjectFolders> = {
          ...state.projectFolders,
        };
        const fallbackAt = new Date().toISOString();
        for (const item of entries) {
          const trimmed = item.path.trim();
          if (!trimmed || !isAbsolutePath(trimmed)) continue;
          const key = pathKey(trimmed);
          if (known.has(key) || removed.has(key)) continue;
          known.add(key);
          added.push(trimmed);
          const parsedTime = item.lastOpenedAt
            ? Date.parse(item.lastOpenedAt)
            : NaN;
          nextEntries.push({
            path: trimmed,
            lastOpenedAt: Number.isNaN(parsedTime)
              ? fallbackAt
              : item.lastOpenedAt!,
          });
          nextFolders[key] ??= { name: "", relatedPaths: [] };
        }
        if (!nextEntries.length) return state;
        nextEntries.sort((a, b) =>
          b.lastOpenedAt.localeCompare(a.lastOpenedAt),
        );
        return {
          recentWorkspaces: [...state.recentWorkspaces, ...nextEntries],
          projectFolders: nextFolders,
        };
      });
      if (added.length) persistWorkspace();
      return added;
    },

    relocateSessionPins: (from, to) => {
      if (signal.aborted) return;
      const fromKey = pathKey(from);
      const toKey = pathKey(to);
      if (!fromKey || !toKey || fromKey === toKey) return;
      const rewritePins = (list: readonly string[]): readonly string[] => {
        let changed = false;
        const seen = new Set<string>();
        const out: string[] = [];
        for (const key of list) {
          const parsed = parseSessionPinKey(key);
          const next =
            parsed && parsed.path === fromKey
              ? sessionPinKey(to, parsed.sessionId, parsed.agentKey)
              : key;
          if (next !== key) changed = true;
          if (!seen.has(next)) {
            seen.add(next);
            out.push(next);
          } else {
            changed = true;
          }
        }
        return changed ? out : list;
      };
      let updated = false;
      set((state) => {
        const pinnedSessions = rewritePins(state.pinnedSessions);
        const starredSessions = rewritePins(state.starredSessions);
        if (
          pinnedSessions === state.pinnedSessions &&
          starredSessions === state.starredSessions
        )
          return state;
        updated = true;
        return { pinnedSessions, starredSessions };
      });
      if (updated) persistWorkspace();
    },

    updateProjectFolders: (path, folders) => {
      if (signal.aborted) return;
      assertProjectWritable();
      set(prepareFolderEdit(get(), path, folders).apply);
      persistWorkspace();
    },

    renameProject: (path, value) => {
      const key = pathKey(path);
      const name = value.trim() || basenameOf(path);
      return saveWorkspaceUpdate((state) => ({
        projectFolders: {
          ...state.projectFolders,
          [key]: {
            name,
            relatedPaths: state.projectFolders?.[key]?.relatedPaths ?? [],
          },
        },
      }));
    },

    selectWorkspace: (path) => {
      if (signal.aborted) return;
      const trimmed = path.trim();
      if (trimmed === "") {
        return;
      }
      set((state) =>
        isPrivateWorkspace(state, trimmed)
          ? { selectedPath: trimmed }
          : {
              selectedPath: registeredPath(state.recentWorkspaces, trimmed),
              recentWorkspaces: withRecentEntry(
                state.recentWorkspaces,
                trimmed,
              ),
            },
      );
      persistWorkspace();
      logger.info("已选择项目", { path: trimmed });
    },

    registerPrivateWorkspace: (path) => {
      const key = pathKey(path);
      set((state) => ({
        privatePaths: [
          ...(state.privatePaths ?? []).filter((item) => pathKey(item) !== key),
          path,
        ],
      }));
      return () => {
        if (signal.aborted) return;
        set((state) => ({
          privatePaths: (state.privatePaths ?? []).filter(
            (item) => pathKey(item) !== key,
          ),
        }));
      };
    },

    clearSelection: () => {
      if (signal.aborted) return;
      set({ selectedPath: null });
    },

    openWorkspace: (path) => {
      if (signal.aborted) return;
      const target = (path ?? get().selectedPath)?.trim();
      if (target === undefined || target === "") {
        return;
      }
      // 调用方可能只拿得到比较用的小写写法；项目始终按登记的真实路径打开。
      const opened = registeredPath(get().recentWorkspaces, target);
      set((state) =>
        isPrivateWorkspace(state, opened)
          ? { activePath: opened, selectedPath: opened }
          : {
              activePath: opened,
              selectedPath: opened,
              recentWorkspaces: withRecentEntry(state.recentWorkspaces, opened),
            },
      );
      persistWorkspace();
      logger.info("已打开项目（绑定 ACP session cwd）", { path: opened });
    },

    closeWorkspace: () => {
      if (signal.aborted) return;
      const closing = get().activePath;
      if (
        closing !== null &&
        !guardNavigation(() => {
          if (get().activePath === closing) get().closeWorkspace();
        }, closing)
      )
        return;
      set({ activePath: null, lastConnectError: null });
      if (closing !== null) {
        logger.info("已关闭项目", { path: closing });
      }
    },

    reportConnectFailure: (path, message) => {
      if (signal.aborted) return;
      set({ lastConnectError: { path, message } });
      logger.warn("连接失败已回填（UI 将展示错误横幅）", { path, message });
    },

    dismissConnectError: (path) => {
      if (signal.aborted) return;
      const error = get().lastConnectError;
      if (error === null || error.path !== path) {
        return;
      }
      set({ lastConnectError: null });
    },

    togglePinned: (path) => {
      if (signal.aborted) return;
      set((state) => ({
        pinnedPaths: state.pinnedPaths.includes(path)
          ? state.pinnedPaths.filter((item) => item !== path)
          : [...state.pinnedPaths, path],
      }));
      persistWorkspace();
    },

    // 会话级置顶（ZCode task.pinned）：新置顶插到最前（置顶任务带 = 最新
    // 置顶在前，与项目带按 lastOpenedAt 倒序的「新在前」同拍）
    toggleSessionPinned: (path, sessionId, agentKey) => {
      if (signal.aborted) return;
      const key = sessionPinKey(path, sessionId, agentKey);
      set((state) => ({
        pinnedSessions: state.pinnedSessions.includes(key)
          ? state.pinnedSessions.filter((item) => item !== key)
          : [key, ...state.pinnedSessions],
      }));
      persistWorkspace();
    },

    toggleSessionStarred: (path, sessionId, agentKey) => {
      if (signal.aborted) return;
      const key = sessionPinKey(path, sessionId, agentKey);
      set((state) => ({
        starredSessions: state.starredSessions.includes(key)
          ? state.starredSessions.filter((item) => item !== key)
          : [...state.starredSessions, key],
      }));
      persistWorkspace();
    },

    restoreRemovedProject: (path, binding) => {
      const key = pathKey(path);
      const openedAt = new Date().toISOString();
      return saveWorkspaceUpdate((state) => {
        if (!state.removedProjects.some((entry) => pathKey(entry.path) === key))
          throw new Error("该项目已不在恢复列表中");
        assertPrimaryAvailable(state,path,path);
        return {
          removedProjects: state.removedProjects.filter((entry) => pathKey(entry.path) !== key),
          recentWorkspaces: withRecentEntry(state.recentWorkspaces, path, openedAt),
        };
      }, binding);
    },

    forgetRemovedProjects: (path) => saveWorkspaceUpdate((state) => ({
      removedProjects: path === undefined ? [] :
        state.removedProjects.filter((entry) => pathKey(entry.path) !== pathKey(path)),
    })),

    removeFromRecent: (path) => {
      const key = pathKey(path);
      const matches = (candidate: string | null) => candidate !== null && pathKey(candidate) === key;
      const pathPrefix = `${key}\u0000`;
      const removedAt = new Date().toISOString();
      return saveWorkspaceUpdate((state) => ({
        removedProjects: knownWorkspacePaths(state).some(matches)
          ? [{ path, removedAt }, ...state.removedProjects.filter((entry) => !matches(entry.path))]
          : state.removedProjects,
        recentWorkspaces: state.recentWorkspaces.filter(
          (entry) => !matches(entry.path),
        ),
        pinnedPaths: state.pinnedPaths.filter((item) => !matches(item)),
        // 移除只隐藏项目，重新添加同一组目录时仍使用原会话归属。
        projectFolders: {
          ...state.projectFolders,
          [key]: state.projectFolders?.[key] ?? { name: "", relatedPaths: [] },
        },
        // 项目移出列表时其会话级置顶一并清掉：置顶任务带不渲染幽灵行
        //（项目不在列表里，行点了也只能落失败回滚）
        pinnedSessions: state.pinnedSessions.filter(
          (item) => !item.startsWith(pathPrefix),
        ),
        starredSessions: state.starredSessions.filter((item) => !item.startsWith(pathPrefix)),
        // 移除的正是当前选中目录时同步清空选择，避免详情区悬挂
        ...(matches(state.selectedPath) ? { selectedPath: null } : {}),
        ...(matches(state.activePath) ? { activePath: null } : {}),
        ...(matches(state.lastConnectError?.path ?? null) ? { lastConnectError: null } : {}),
      }));
    },

    setToolPaths: (paths) => {
      if (signal.aborted) return;
      set({ toolPaths: paths });
      persistWorkspace();
      logger.info("工具路径已更新", { ...paths });
    },

    hydrateFromStorage: () => {
      if (signal.aborted) return;
      const persisted = readPersisted(storage);
      if (persisted === null) {
        return;
      }
      set((state) => ({
        recentWorkspaces: persisted.recent ?? state.recentWorkspaces,
        removedProjects: persisted.removedProjects ?? [],
        pinnedPaths: persisted.favorites ?? state.pinnedPaths,
        pinnedSessions: persisted.pinnedSessions ?? state.pinnedSessions,
        starredSessions: persisted.starredSessions ?? state.starredSessions,
        toolPaths: persisted.toolPaths ?? state.toolPaths,
        projectFolders: persisted.projectFolders ?? state.projectFolders,
      }));
    },
  }));

  store.getState().hydrateFromStorage();
  const view = createSnapshotView(store, (state): WorkspaceSnapshot => ({
    recentWorkspaces: state.recentWorkspaces,
    removedProjects: state.removedProjects,
    pinnedPaths: state.pinnedPaths,
    pinnedSessions: state.pinnedSessions,
    starredSessions: state.starredSessions,
    selectedPath: state.selectedPath,
    activePath: state.activePath,
    toolPaths: state.toolPaths,
    lastConnectError: state.lastConnectError,
    projectFolders: state.projectFolders,
    privatePaths: state.privatePaths,
  }));
  return {
    store,
    view: view.snapshot,
    commands: { ...workspaceCommands(store), saveProjectFolders },
    dispose() {
      if (signal.aborted) return;
      lifecycle.abort();
      store.setState(emptyWorkspace);
      view.dispose();
    },
  };
}
