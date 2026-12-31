import { useMemo } from "react";
import { createStore, useStore } from "zustand";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import { createProjectSessionIndexes } from "../../src/plugins/project/sessions/sessionIndexes.ts";
import type { SessionSummary } from "../../src/plugins/project/sessions/indexTypes.ts";
import {
  createWorkspaceStore,
  workspaceCommands,
} from "../../src/plugins/project/workspace/workspaceStore.ts";
import { createProjectSidebarState } from "../../src/plugins/project/ui/sidebarState.ts";
import { ProjectTree } from "../../src/plugins/project/ui/ProjectTree.tsx";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import type { ProjectPage } from "../../src/plugins/project/ui/bindings/projectPage.ts";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import type { HostService } from "../../src/plugins/host/service.ts";
import type { HostStorage } from "../../src/plugins/host/types.ts";
import { ToolsPanel } from "../../src/plugins/tools/ui/ToolsPanel.tsx";
import { ToolsPanelSurface } from "../../src/plugins/tools/ui/surface.tsx";
import { createWorkshop } from "../../src/plugins/tools/ui/workshop.ts";
import { resolveToolSettings } from "../../src/plugins/tools/runtime/settings.ts";
import type { ToolsService } from "../../src/plugins/tools/service.ts";
import type { PersonalTool } from "../../src/plugins/tools/types.ts";
import { normalizePath, pathKey } from "../../src/shared/panelPaths.ts";

const FS_STORAGE_KEY = "aaw-e2e/virtual-fs.v1";
const CATALOG_SEED_KEY = "aaw-e2e/catalog-sessions.v1";
const TOOLS_LIST_KEY = "aaw-e2e/installed-tools.v1";
const WORKSHOP_KEY = "aaw-desktop.tools-workshop.v1";
const AGENT_KEY = '["claude",{"command":["claude"],"cwd":null}]';

function readJsonRecord<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonRecord(key: string, value: unknown): void {
  window.localStorage.setItem(key, JSON.stringify(value));
}

function createPersistentFs() {
  const load = (): Record<string, string> => readJsonRecord(FS_STORAGE_KEY, {});
  const save = (files: Record<string, string>) => writeJsonRecord(FS_STORAGE_KEY, files);

  const norm = (path: string) => normalizePath(path).replace(/\/+$/, "");

  return {
    pathExists(path: string): Promise<boolean> {
      const target = norm(path);
      const targetLower = target.toLowerCase();
      const prefix = `${targetLower}/`;
      const files = load();
      return Promise.resolve(
        Object.keys(files).some((k) => {
          const kl = k.toLowerCase();
          return kl === targetLower || kl.startsWith(prefix);
        }),
      );
    },
    listDirNames(dir: string): Promise<readonly string[]> {
      const prefix = `${norm(dir).toLowerCase()}/`;
      const names = new Set<string>();
      for (const full of Object.keys(load())) {
        const lower = full.toLowerCase();
        if (!lower.startsWith(prefix)) continue;
        const rest = full.slice(prefix.length);
        const seg = rest.split("/")[0];
        if (seg) names.add(seg);
      }
      return Promise.resolve([...names].sort());
    },
    readTextFile(path: string): Promise<string> {
      const targetLower = norm(path).toLowerCase();
      const entry = Object.entries(load()).find(
        ([k]) => k.toLowerCase() === targetLower,
      );
      if (!entry) return Promise.reject(new Error(`File not found: ${path}`));
      return Promise.resolve(entry[1]);
    },
    writeTextFile(path: string, contents: string): Promise<void> {
      const cleaned = norm(path);
      const targetLower = cleaned.toLowerCase();
      const files = load();
      for (const existing of Object.keys(files)) {
        if (existing.toLowerCase() === targetLower && existing !== cleaned) {
          delete files[existing];
        }
      }
      files[cleaned] = contents;
      save(files);
      return Promise.resolve();
    },
    movePath(from: string, to: string): Promise<void> {
      const src = norm(from);
      const dst = norm(to);
      const srcLower = src.toLowerCase();
      const prefix = `${srcLower}/`;
      const files = load();
      for (const [k, v] of Object.entries(files)) {
        const kl = k.toLowerCase();
        if (kl === srcLower) {
          delete files[k];
          files[dst] = v;
        } else if (kl.startsWith(prefix)) {
          delete files[k];
          files[`${dst}${k.slice(src.length)}`] = v;
        }
      }
      save(files);
      return Promise.resolve();
    },
    removeDirTree(dir: string): number {
      const targetLower = norm(dir).toLowerCase();
      const prefix = `${targetLower}/`;
      const files = load();
      let removed = 0;
      for (const k of Object.keys(files)) {
        const kl = k.toLowerCase();
        if (kl === targetLower || kl.startsWith(prefix)) {
          delete files[k];
          removed += 1;
        }
      }
      save(files);
      return removed > 0 ? 1 : 0;
    },
  };
}

function buildWorkbenchHarness() {
  const storage: HostStorage = {
    getItem: (k) => window.localStorage.getItem(k),
    setItem: (k, v) => window.localStorage.setItem(k, v),
    removeItem: (k) => window.localStorage.removeItem(k),
  };

  const fs = createPersistentFs();
  const workspace = createWorkspaceStore(storage, () => true);
  const sidebar = createProjectSidebarState(storage);
  sidebar.store.setState({ treeViewMode: "projects" });

  const indexes = createProjectSessionIndexes(storage);
  const seededByPath = readJsonRecord<Record<string, SessionSummary[]>>(
    CATALOG_SEED_KEY,
    {},
  );
  const persistCatalog = () => {
    const current = indexes.catalog.store.getState().sessionsByPath;
    writeJsonRecord(CATALOG_SEED_KEY, current);
  };
  indexes.catalog.store.setState({
    agentKey: AGENT_KEY,
    sessionsByPath: seededByPath,
    statusByPath: Object.fromEntries(
      Object.keys(seededByPath).map((p) => [pathKey(p), { state: "ready" as const }]),
    ),
  });

  const foreground = createProjectForeground();
  const sessionStore = createSessionStore();
  sessionStore.setState({
    agentKey: AGENT_KEY,
    activeSessionId: null,
    isAgentRunning: false,
  });
  foreground.select(sessionStore);

  const initialWs = workspace.store.getState();
  const pageStore = createStore<ProjectPage>(() => ({
    contextPath: initialWs.activePath ?? initialWs.selectedPath,
    conversationPage: false,
    overlayOpen: false,
  }));
  const messagesStore = createStore<{
    lastSent: { workspacePath: string; sessionId: string | null; text: string } | null;
    openedCount: number;
    createdCount: number;
  }>(() => ({
    lastSent: null,
    openedCount: 0,
    createdCount: 0,
  }));

  let sessionCounter = Object.values(seededByPath).flat().length + 1;

  const project: ProjectService = {
    isActive: () => true,
    projects: {
      ...workspaceCommands(workspace.store),
      workspace: workspace.view,
      subscribeWorkspaceActivity: () => () => {},
      pickDirectory: () => Promise.resolve(null),
      registerProject: (path, folders) =>
        workspace.store.getState().registerProject(path, folders),
      saveProjectFolders: (path, folders) =>
        Promise.resolve(workspace.store.getState().registerProject(path, folders)),
      removeProject: async (path) => {
        await workspace.store.getState().removeFromRecent(path);
        const cur = pageStore.getState();
        if (cur.contextPath && pathKey(cur.contextPath) === pathKey(path)) {
          pageStore.setState({ contextPath: null, conversationPage: false });
        }
        return true;
      },
      registerProjectClose: () => () => {},
    },
    sessions: {
      catalog: indexes.catalogView,
      activity: indexes.activityView,
      archive: indexes.archiveView,
      groups: indexes.groups.snapshot,
      registerSessionGroups: () => indexes.groups.register(),
      sessionActions: () => [],
      registerSessionAction: () => () => {},
      dismissArchiveNotice: indexes.archive.getState().dismissNotice,
      archiveWithNotice: indexes.archive.getState().archiveWithNotice,
      unarchiveSession: indexes.archive.getState().unarchiveSession,
      excludeSessionsFromCatalog: () => {},
      relocateProjectSessions: async (from, to) => {
        workspace.store.getState().relocateSessionPins(from, to);
        await indexes.relocateProjectSessions(from, to);
        persistCatalog();
      },
      preloadSessionList: (path) => {
        indexes.catalog.writeCatalogStatus(AGENT_KEY, path, AGENT_KEY, {
          state: "ready",
        });
        return Promise.resolve();
      },
      busySessionIds: () => new Set(),
      hasRunningSessions: () => false,
      runtimeDebugSnapshot: () => [],
      workflowOwner: () => undefined,
      showConversation: (path) => {
        pageStore.setState({ contextPath: path, conversationPage: true });
      },
      isConversationVisible: (path) => {
        const p = pageStore.getState();
        return p.conversationPage && pathKey(p.contextPath ?? "") === pathKey(path);
      },
      startNewSession: async (path) => {
        const sessionId = `sess-new-${sessionCounter++}`;
        await indexes.claimSessionProject(path, AGENT_KEY, sessionId);
        const prev =
          Object.entries(indexes.catalog.store.getState().sessionsByPath).find(
            ([k]) => pathKey(k) === pathKey(path),
          )?.[1] ?? [];
        const entry: SessionSummary = {
          id: sessionId,
          title: `新工具开发会话 ${sessionId}`,
          updatedAt: new Date().toISOString(),
        };
        indexes.catalog.updateCatalog(
          AGENT_KEY,
          { workspacePath: path, agentKey: AGENT_KEY },
          [entry, ...prev],
        );
        indexes.catalog.writeCatalogStatus(AGENT_KEY, path, AGENT_KEY, {
          state: "ready",
        });
        persistCatalog();
        sidebar.store.getState().revealProject(path);
        workspace.store.getState().openWorkspace(path);
        sessionStore.setState({
          agentKey: AGENT_KEY,
          activeSessionId: sessionId,
          openingSessionId: null,
        });
        pageStore.setState({ contextPath: path, conversationPage: true });
        messagesStore.setState((s) => ({ ...s, createdCount: s.createdCount + 1 }));
        return { ok: true as const };
      },
      openSessionFromEntry: (path, sessionId) => {
        const owner = indexes.ownerOf(path, AGENT_KEY, sessionId);
        if (owner && pathKey(owner) !== pathKey(path)) {
          return Promise.reject(new Error("该会话属于其他项目"));
        }
        sidebar.store.getState().revealProject(path);
        workspace.store.getState().openWorkspace(path);
        sessionStore.setState({
          agentKey: AGENT_KEY,
          activeSessionId: sessionId,
          openingSessionId: null,
        });
        pageStore.setState({ contextPath: path, conversationPage: true });
        messagesStore.setState((s) => ({ ...s, openedCount: s.openedCount + 1 }));
        return Promise.resolve();
      },
      deliverToSession: () => Promise.resolve({ ok: true as const }),
      renameSession: () => {},
      renameDisplayedSession: () => {},
      openSession: () => Promise.resolve(null),
      registerSessionTools: () => () => {},
      registerPreamble: () => () => {},
    lendForeground: () => () => {},
    placeForeground: () => {},
      openPluginSession: () => Promise.reject(new Error("unused")),
      pluginSessionReady: () => Promise.resolve(),
      watchTurns: () => () => {},
      watchEvents: () => () => {},
      recoverSession: () => Promise.resolve(),
      stopRecovery: () => Promise.resolve(),
      switchAgent: () => Promise.resolve(),
      subscribeSessionActivity: () => () => {},
      runBackgroundPrompt: () => Promise.reject(new Error("unused")),
      backgroundPromptOptions: () => Promise.reject(new Error("unused")),
    },
    conversation: {
      foreground: foreground.snapshot,
      send: (
        target: { workspacePath: string; sessionId: string | null },
        text: string,
      ) => {
        messagesStore.setState((s) => ({
          ...s,
          lastSent: {
            workspacePath: target.workspacePath,
            sessionId: target.sessionId,
            text,
          },
        }));
        return true;
      },
    } as unknown as ProjectService["conversation"],
    drafts: {} as ProjectService["drafts"],
    interactions: {} as ProjectService["interactions"],
    preferences: {} as ProjectService["preferences"],
    prepareExit: () => {},
    shutdown: () => Promise.resolve(),
  };

  const toolsStore = createStore<readonly PersonalTool[]>(() =>
    readJsonRecord<PersonalTool[]>(TOOLS_LIST_KEY, []),
  );
  const persistTools = () => writeJsonRecord(TOOLS_LIST_KEY, toolsStore.getState());
  const toolsService: ToolsService = {
    state: toolsStore,
    install: (tool, options) => {
      const current = [...toolsStore.getState()];
      const idx = current.findIndex((item) => item.package.id === tool.id);
      const entry: PersonalTool = {
        package: tool,
        settings: resolveToolSettings(tool, current[idx]?.settings),
        dir: options?.runDir,
        sourceDir: options?.sourceDir ?? undefined,
      };
      if (idx >= 0) current[idx] = entry;
      else current.unshift(entry);
      toolsStore.setState(current, true);
      persistTools();
      return Promise.resolve({
        version: tool.version,
        updated: idx >= 0,
        versionChanged: true,
      });
    },
    rollback: () => Promise.resolve(undefined),
    setRunDir: () => {},
    setSourceDir: () => {},
    open: () => {},
    remove: (id) => {
      toolsStore.setState(
        toolsStore.getState().filter((item) => item.package.id !== id),
        true,
      );
      persistTools();
      return Promise.resolve();
    },
    saveSettings: () => {},
  };

  const host = {
    isNative: () => true,
    openTool: () => Promise.resolve(),
    closeTool: () => Promise.resolve(),
    stopTool: () => Promise.resolve(),
    openToolsGuide: () => Promise.resolve(),
    skills: {
      userDataDir: (ns: string, dir: string) =>
        Promise.resolve(
          ns === "tools" ? `E:/aaw-data/tools/${dir}/u1` : `E:/aaw-data/${ns}/${dir}`,
        ),
      pathExists: (p: string) => fs.pathExists(p),
      listDirNames: (p: string) => fs.listDirNames(p),
      writeTextFile: (p: string, c: string) => fs.writeTextFile(p, c),
      moveToolPath: (from: string, to: string) => fs.movePath(from, to),
      toolPurge: ({ projectDirs }: { projectDirs: readonly string[] }) => {
        const removedDirs: string[] = [];
        for (const d of projectDirs) {
          if (fs.removeDirTree(d)) removedDirs.push(d);
        }
        return Promise.resolve({
          removedDirs,
          skippedDirs: [],
          failedDirs: [],
          removedData: true,
          removedBackup: false,
          removedSecrets: false,
        });
      },
    },
    archives: {
      readTextFile: (p: string) => fs.readTextFile(p),
      listFiles: () => Promise.resolve([]),
    },
    files: { openInFileManager: () => Promise.resolve() },
  } as unknown as HostService;

  const workshop = createWorkshop({
    tools: toolsService,
    project,
    host,
    owner: () => "u1",
    settings: {
      read: () => {
        const rec = readJsonRecord<Record<string, unknown>>(WORKSHOP_KEY, {});
        return typeof rec.projectsParent === "string" ? rec.projectsParent : undefined;
      },
      write: (val) => {
        const rec = readJsonRecord<Record<string, unknown>>(WORKSHOP_KEY, {});
        if (val) rec.projectsParent = val;
        else delete rec.projectsParent;
        writeJsonRecord(WORKSHOP_KEY, rec);
      },
      sessions: {
        read: () => {
          const rec = readJsonRecord<Record<string, unknown>>(WORKSHOP_KEY, {});
          return (rec.projectSessions as Record<string, string> | undefined) ?? undefined;
        },
        readRemovedPaths: () => {
          const rec = readJsonRecord<Record<string, unknown>>(WORKSHOP_KEY, {});
          return (rec.removedProjectPaths as string[] | undefined) ?? undefined;
        },
        write: (sessions, removedPaths) => {
          const rec = readJsonRecord<Record<string, unknown>>(WORKSHOP_KEY, {});
          rec.projectSessions = sessions;
          rec.removedProjectPaths = removedPaths;
          writeJsonRecord(WORKSHOP_KEY, rec);
        },
      },
    },
  });

  const binding: ProjectViewBinding = {
    project,
    sidebar: sidebar.snapshot,
    isActive: () => true,
    navigation: {
      page: pageStore,
      addProject: () => Promise.resolve(null),
      addRemoteProject: () => false,
      renderAddProjectForm: () => null,
      restoreRemovedProject: async (p: string) => {
        await project.projects.restoreRemovedProject(p);
        return true;
      },
      repairRemovedProject: () => {},
      renderEditProjectForm: () => null,
      showOverview: (p: string) => {
        pageStore.setState({ contextPath: p, conversationPage: false });
      },
      showConversation: (p: string) => {
        pageStore.setState({ contextPath: p, conversationPage: true });
      },
      selectOverview: (p: string) => {
        project.projects.selectWorkspace(p);
        pageStore.setState({ contextPath: p, conversationPage: false });
      },
      openFiles: () => {},
      openInFileManager: () => Promise.resolve(),
      clearContext: () => {},
      removeProject: async (p: string) => {
        await project.projects.removeProject(p);
      },
      expandSidebar: () => {},
      openSettings: () => {},
    },
  };

  return {
    project,
    binding,
    toolsService,
    host,
    workshop,
    workspaceStore: workspace.store,
    sessionStore,
    pageStore,
    messagesStore,
  };
}

export function ToolsProjectSessionApp() {
  const h = useMemo(() => buildWorkbenchHarness(), []);
  const ws = useStore(h.workspaceStore);
  const fg = useStore(h.sessionStore);
  const pg = useStore(h.pageStore);
  const msg = useStore(h.messagesStore);

  return (
    <ProjectViewContext.Provider value={h.binding}>
      <div className="grid h-screen grid-cols-[280px_1fr_400px] bg-base text-ink">
        <aside
          aria-label="左侧项目树"
          className="h-full overflow-y-auto border-r border-line p-2"
        >
          <ProjectTree project={h.project} />
        </aside>
        <main
          aria-label="当前会话工作区"
          className="flex h-full flex-col gap-2 overflow-y-auto p-4 text-ui-sm"
        >
          <div>
            <strong>selectedPath:</strong>{" "}
            <span data-testid="selected-path">{ws.selectedPath ?? "none"}</span>
          </div>
          <div>
            <strong>activePath:</strong>{" "}
            <span data-testid="active-path">{ws.activePath ?? "none"}</span>
          </div>
          <div>
            <strong>contextPath:</strong>{" "}
            <span data-testid="context-path">{pg.contextPath ?? "none"}</span>
          </div>
          <div>
            <strong>activeSessionId:</strong>{" "}
            <span data-testid="active-session-id">
              {fg.activeSessionId ?? "none"}
            </span>
          </div>
          <div>
            <strong>createdSessions:</strong>{" "}
            <span data-testid="created-count">{msg.createdCount}</span>
          </div>
          <div>
            <strong>openedSessions:</strong>{" "}
            <span data-testid="opened-count">{msg.openedCount}</span>
          </div>
          {msg.lastSent && (
            <pre
              data-testid="last-sent-prompt"
              className="whitespace-pre-wrap rounded-control border border-line bg-surface p-2 text-ui-xs"
            >
              {msg.lastSent.text}
            </pre>
          )}
        </main>
        <section
          aria-label="右侧工具中心"
          className="h-full min-h-0 overflow-hidden border-l border-line"
        >
          <ToolsPanelSurface visible>
            <ToolsPanel
              service={h.toolsService}
              host={h.host}
              project={h.project}
              workshop={h.workshop}
              visible
            />
          </ToolsPanelSurface>
        </section>
      </div>
    </ProjectViewContext.Provider>
  );
}
