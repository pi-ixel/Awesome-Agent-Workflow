import type { StorageCategory } from "../diagnostics/service.ts";
import { createLegacyStorage, createProjectStorageProtection, projectStorageCategories, conversationScope, draftScope } from "./lifecycle/storage.ts";
import { nativeImageDrafts, nativeSnapshots } from "./conversation/snapshotStorage.ts";
import { loadSessionTitles, nativeSessionTitleBytes } from "./sessions/sessionTitles.ts";
import { type SessionRecords } from "./sessions/sessionMetadata.ts";
import { bindProjectStorage, managedProjectStorage } from "./lifecycle/persistence.ts";
import type { Context } from "cordis";
import { settingsStorageCategory } from "../diagnostics/service.ts";
import type { WorkbenchLayout } from "../workbench/types.ts";
import { desktopSettingsKey } from "../configuration/service.ts";
import type { ProjectOperations } from "./lifecycle/project.ts";
import { DesktopProject } from "./lifecycle/project.ts";
import { createProjectOperations } from "./sessions/operations.ts";
import { projectConversationPageId } from "./workspace/pageIds.ts";
import { draftBrowserSession } from "../../shared/browser/panelSession.ts";
import { attachSessionNotifications } from "./sessions/sessionNotifications.ts";
import { createElicitationQueue } from "./interactions/elicitationStore.ts";
import { createProjectSessionIndexes } from "./sessions/sessionIndexes.ts";
import { createProjectForeground } from "./conversation/foreground.ts";
import { createAnnotationDraftStore } from "./composer/annotationDraftStore.ts";
import { createMessageImageHistory } from "./conversation/messageImageHistory.ts";
import { createProjectComposer } from "./composer/service.ts";
import { isPrivateWorkspace } from "./workspace/knownPaths.ts";
import { createWorkspaceStore } from "./workspace/workspaceStore.ts";
import { createInlineInspection } from "./workspace/inlineEligibility.ts";
import {
  parseRemoteProjectPath,
  pathKey,
  projectFolderPath,
} from "../../shared/panelPaths.ts";
import { sessionAgentId } from "./sessions/sessionDeletion.ts";
import { projectPreferenceFields } from "./config.ts";
import { createProjectPreferences } from "./configuration/preferences.ts";
import { initializeUsage, usageStorageCategory } from "./usage/service.ts";

export const name = "project";
export const inject = [
  "agentRuntime",
  "agents",
  "configuration",
  "diagnostics",
  "host",
];

export async function installWorkbench(ctx: Context): Promise<void> {
  await ctx.plugin(await import("./ui/workbench.ts"));
}

export async function apply(
  ctx: Context,
  options: {
    operations?: ProjectOperations;
    getLayout: () => WorkbenchLayout | undefined;
    startBackground?: boolean;
  },
): Promise<void> {
  bindProjectStorage(ctx.host.storage);
  if (options.startBackground) await initializeUsage();
  const native = ctx.host.storage.managed;
  const sessionRecords = native?.available()
    ? await native.request<SessionRecords>("session_metadata_list", {})
    : undefined;
  if (!sessionRecords) await loadSessionTitles();
  const { getLayout } = options;
  const loggerFactory = ctx.diagnostics.createLogger;
  const registerStorage = (category: StorageCategory) => ctx.diagnostics.registerStorage({
    ...category,
    agentLabel(key) {
      let id = key;
      try { const parsed: unknown = JSON.parse(key); if (Array.isArray(parsed) && typeof parsed[0] === "string") id = parsed[0]; } catch { /* Legacy plain Agent ID. */ }
      return ctx.agents.resolve(id)?.displayName ?? id;
    },
  });

  const scope = ctx.configuration.register(
    desktopSettingsKey,
    projectPreferenceFields,
  );
  ctx.effect(() => () => scope.dispose(), "project:preferences-configuration");
  const preferences = createProjectPreferences(
    scope,
    loggerFactory("settings"),
  );
  ctx.effect(() => () => preferences.dispose(), "project:preferences-state");
  ctx.effect(() => registerStorage(settingsStorageCategory(
    "project.settings", "会话设置", () => scope.read(), () => preferences.resetStorage(), scope.saveFailure,
  )), "project:settings-storage");
  const protocol = ctx.agentRuntime.protocol;
  const agents = ctx.agents;
  const forms = createElicitationQueue(loggerFactory("acp"));
  const indexes = createProjectSessionIndexes(
    ctx.host.storage,
    loggerFactory("session-archive-store"),
    sessionRecords,
  );
  const annotationDrafts = createAnnotationDraftStore(ctx.host.storage);
  const composer = createProjectComposer(ctx.host.storage);
  const messageImages = createMessageImageHistory();
  const foreground = createProjectForeground(
    annotationDrafts.service,
    loggerFactory,
  );
  const workspace = createWorkspaceStore(
    ctx.host.storage,
    (resume, path) => getLayout()?.navigationGuard.guard(resume, path) ?? true,
    loggerFactory("store"),
  );
  const refreshProjectEditing = () => {
    const selection = agents.configuration.getState();
    workspace.store.setState({ projectEditDisabled: agents.executableConfiguration?.(selection.activeAgentId)?.runtime?.value === "sdk" });
  };
  refreshProjectEditing();
  ctx.effect(() => agents.configuration.subscribe(refreshProjectEditing), "project:runtime-editing");
  const operations =
    options.operations ??
    createProjectOperations({
      indexes,
      workspace: workspace.store,
      forms,
      annotationDrafts: annotationDrafts.service,
      flushDraftImages: () => composer.imageDrafts.flushForUpdate(),
      messageImages,
      foreground,
      getProtocol: () => protocol,
      getAgents: () => agents,
      getBrowser: () => ctx.host.browser,
      getDeskPilot: () => ctx.host.deskpilot,
      resolveSessionCwd: async (workspacePath) => {
        const remote = parseRemoteProjectPath(workspacePath);
        if (!remote) return projectFolderPath(workspacePath);
        const dir = await ctx.host.commands.userDataDir(
          "remote-projects",
          remote.projectId,
        );
        const agentsMd = `${dir.replace(/[\\/]+$/, "")}/AGENTS.md`;
        await ctx.host.skills
          .writeTextFile(
            agentsMd,
            `# 远程项目说明\n\n当前会话绑定远端 Linux 项目（远端根目录：\`${remote.remotePath}\`）。\n请优先使用 \`aaw-remote-project\` MCP 提供的 \`read_file\`、\`edit_file\`、\`write_file\`、\`run_command\` 工具读取、修改远端文件及执行命令。\n本机当前目录仅用于保存会话状态，不包含远端源码。\n`,
          )
          .catch(() => undefined);
        return dir;
      },
      getTurnChanges: () => ctx.host.turnChanges,
      getApprovalMode: () => preferences.getState().approvalMode,
      interactionPreferences: preferences,
      navigation: {
        promoteDraft: (path, agent, id) => {
          const panels = getLayout()?.panels.getState();
          if (!panels) return;
          const draft = panels.closingSession(path, { agent, session: null });
          if (draft.tabs.some((tab) => tab.kind === "browser"))
            void ctx.host.browser
              .adoptSession?.(draftBrowserSession(path, agent), id)
              .catch((error: unknown) => {
                loggerFactory("project").warn("无法接管草稿中的网页", {
                  reason: String(error),
                });
              });
          panels.promoteDraft(path, agent, id);
        },
        getState: () =>
          getLayout()?.navigation.getState() ?? {
            viewId: null,
            contextPath: null,
            openView: () => {},
          },
      },
      loggerFactory,
    });
  const project = new DesktopProject(
    operations,
    preferences,
    forms,
    indexes,
    workspace,
    annotationDrafts,
    foreground,
    composer,
    messageImages,
    getLayout,
    ctx.host.dialogs,
    createInlineInspection(agents, ctx.agentRuntime.inlineEdit),
    loggerFactory,
    ctx.host.exitGate.isExiting,
  );
  ctx.provide(name, project.service);
  ctx.effect(() => {
    const layout = getLayout();
    if (!layout) return () => {};
    const applyArchive = (key: string, archived: boolean, initial = false) => {
      const [path, session, owner] = key.split("\u0000");
      if (!path || !session) return;
      let agent = agents.selectedId;
      if (owner) {
        try {
          agent = decodeURIComponent(owner);
        } catch {
          return;
        }
      }
      layout.panels.getState().setArchived(path, { agent, session }, archived);
      if (archived && !initial && ctx.host.browser.isAvailable()) {
        void ctx.host.browser
          .forgetRestore({ workspaceId: path, sessionId: session })
          .catch((error: unknown) => {
            loggerFactory("project").warn("无法清理会话的浏览器恢复记录", {
              reason: String(error),
            });
          });
      }
    };
    for (const key of indexes.archive.getState().archivedSessions)
      applyArchive(key, true, true);
    const offArchive = indexes.archive.subscribe((current, old) => {
      if (current.archivedSessions === old.archivedSessions) return;
      for (const key of current.archivedSessions)
        if (!old.archivedSessions.has(key)) applyArchive(key, true);
      for (const key of old.archivedSessions)
        if (!current.archivedSessions.has(key)) applyArchive(key, false);
    });
    let previousPath: string | null = null;
    const sync = () => {
      const { contextPath: path, viewId, borrowed } = layout.navigation.getState();
      // 插件页面借用着共用面板，用哪份布局由它定。
      if (borrowed) return;
      if (previousPath && previousPath !== path)
        layout.panels.getState().selectScope(previousPath);
      previousPath = path;
      if (!path) return;
      const panels = layout.panels.getState();
      if (viewId !== projectConversationPageId) return panels.selectScope(path);
      const owner = operations.foregroundSessionSource?.(path);
      if (owner)
        return panels.selectScope(path, {
          agent: owner.agentId,
          session: owner.sessionId,
        });
      // 历史正文可先于运行时就绪。只在项目和前台会话已对齐后接管。
      const state = foreground.view.session.getState();
      if (
        !state.openingSessionId &&
        !state.isDraftPreparing &&
        state.activeSessionId &&
        state.agentKey &&
        pathKey(workspace.store.getState().activePath ?? "") === pathKey(path)
      )
        panels.selectScope(path, {
          agent: sessionAgentId(state.agentKey) ?? state.agentKey,
          session: state.activeSessionId,
        });
    };
    const offNavigation = layout.navigation.subscribe(sync);
    const offSession = foreground.view.session.subscribe((state, previous) => {
      if (state.isDraftPreparing && !previous.isDraftPreparing) {
        const { contextPath, viewId } = layout.navigation.getState();
        if (contextPath && viewId === projectConversationPageId)
          layout.panels
            .getState()
            .selectScope(contextPath, {
              agent: agents.selectedId,
              session: null,
            });
        return;
      }
      if (
        state.activeSessionId !== previous.activeSessionId ||
        state.openingSessionId !== previous.openingSessionId ||
        state.agentKey !== previous.agentKey
      )
        sync();
    });
    sync();
    return () => {
      offNavigation();
      offSession();
      offArchive();
    };
  }, "project:session-panel");
  const protectStorage = createProjectStorageProtection(
    () => operations.runtimeDebugSnapshot(),
    () => workspace.store.getState().activePath,
  );
  if (nativeSnapshots.available()) {
    const managed = managedProjectStorage()!;
    ctx.effect(() => registerStorage(usageStorageCategory), "project:usage-storage");
    const legacy = createLegacyStorage([
      { prefix: "image-drafts:", ...composer.imageDrafts },
      { prefix: "message-images:", ...messageImages },
    ]);
    ctx.effect(() => registerStorage(legacy.category), "project:legacy-storage");
    if (options.startBackground) {
      void legacy.migrate();
      void messageImages.migrateLegacy();
      void composer.imageDrafts.load().catch((error) => loggerFactory("storage").warn("图片草稿迁移失败", { error: String(error) }));
    }
    ctx.effect(() => registerStorage({
      id: "configuration.native",
      label: "应用设置与会话管理",
      risk: "",
      exact: true,
      saveFailure: {
        message: () => managed.configurationError() || undefined,
        retry: async () => { await managed.load(); await managed.flush(); },
      },
      list() {
        const bytes = managed.configurationBytes();
        return bytes === undefined ? [] : [
          { key: "configuration", bytes: bytes + (nativeSessionTitleBytes() ?? 0), revision: null },
        ];
      },
    }), "project:native-configuration-storage");
  }
  for (const category of projectStorageCategories(protectStorage)) {
    const affected = () => operations.runtimeDebugSnapshot();
    const saveFailure = category.id === "project.session-cache" ? {
      message: () => affected().find((entry) => entry.cacheSaveError)?.cacheSaveError ?? undefined,
      async retry() {
        for (const entry of affected()) {
          if (!entry.cacheSaveError || !entry.agentKey) continue;
          const runtime = operations.findSession({
            workspacePath: entry.workspacePath, agentKey: entry.agentKey, sessionId: entry.sessionId,
          });
          if (runtime && !runtime.disposed) await runtime.store.getState().flushSessionLog();
        }
      },
    } : category.id === "project.queue" ? {
      message: () => affected().find((entry) => entry.queueSaveError)?.queueSaveError ?? undefined,
      retry() {
        for (const entry of affected()) {
          if (!entry.queueSaveError || !entry.agentKey) continue;
          const runtime = operations.findSession({
            workspacePath: entry.workspacePath, agentKey: entry.agentKey, sessionId: entry.sessionId,
          });
          if (runtime && !runtime.disposed) runtime.store.getState().retryQueueSave();
        }
      },
    } : undefined;
    ctx.effect(() => registerStorage({ ...category, saveFailure }), category.id);
  }
  ctx.effect(() => registerStorage({
    id: "project.message-images",
    label: "已发送图片",
    saveFailure: messageImages.saveFailure,
    exact: nativeSnapshots.available(),
    risk: "图片可能仅保存在 Desktop，清理后历史消息中的图片可能永久丢失。",
    async list() {
      return (await messageImages.storageEntries()).map(({ key, revision, bytes }) => {
        const target = conversationScope(key);
        return { key, revision, agent: target.agent, project: target.project,
          bytes, protected: protectStorage(target), protectedReason: protectStorage.reason(target) };
      });
    },
    remove(item) {
      return messageImages.removeStorageEntry(item.key, item.revision, () => protectStorage(conversationScope(item.key)));
    },
  }), "project:message-image-storage");
  ctx.effect(() => registerStorage({
    id: "project.image-drafts",
    label: "图片草稿",
    saveFailure: composer.imageDrafts.saveFailure,
    risk: "未发送的图片会永久丢失。打开输入区时图片草稿受保护。",
    measure: nativeImageDrafts.available() ? async () =>
      (await nativeImageDrafts.list()).reduce((sum, item) => sum + item.bytes, 0)
      : undefined,
    async list() {
      return Object.entries(await composer.imageDrafts.load(false)).map(([key, images]) => {
        const target = draftScope(key);
        const revision = JSON.stringify(images);
        return { key, revision, agent: target.agent, project: target.project,
          bytes: (key.length + revision.length) * 2,
          protected: composer.imageDrafts.editing || protectStorage(target),
          protectedReason: composer.imageDrafts.editing ? "图片草稿编辑器正在使用或有未保存内容" : protectStorage.reason(target) };
      });
    },
    remove(item) {
      return composer.imageDrafts.removeStorageEntry(item.key, item.revision, () => protectStorage(draftScope(item.key)));
    },
  }), "project:image-draft-storage");
  ctx.effect(() => () => project.shutdown(), "project:resources");
  ctx.effect(() => project.startAutoArchive(), "project:archive");
  if (options.startBackground) {
    ctx.effect(() => project.startPreloading(), "project:preloading");
    ctx.effect(
      () =>
        attachSessionNotifications(
          project.service.sessions,
          ctx.host,
          loggerFactory("app"),
          (path) =>
            isPrivateWorkspace(
              project.service.projects.workspace.getState(),
              path,
            ),
        ),
      "project:notifications",
    );
  }
}
