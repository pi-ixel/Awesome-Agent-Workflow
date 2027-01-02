import type { Context } from "cordis";
import type { MainWindowPlacement } from "../plugins/host/types.ts";
import {
  projectConversationPageId,
  projectOverviewPageId,
} from "../plugins/project/service.ts";
import { pathKey } from "../shared/panelPaths.ts";
import { asRecord } from "../shared/valueGuards.ts";

const storageKey = "aaw-desktop/layout/workbench-resume.v1";

function textField(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 4096
    ? value
    : null;
}

function readResume(raw: string | null) {
  try {
    const saved = asRecord(JSON.parse(raw ?? "null"));
    if (!saved) return null;
    const session = asRecord(saved.session);
    return {
      viewId: textField(saved.viewId),
      contextPath: textField(saved.contextPath),
      sidebarId: textField(saved.sidebarId),
      dock: textField(saved.dock),
      settings: textField(saved.settings),
      sessionId: textField(session?.id),
      agentKey: textField(session?.agentKey),
      agentId: textField(session?.agentId),
      draft: saved.draft === true,
      placement: saved.placement,
    };
  } catch {
    return null;
  }
}

/** 启动装配只保存页面与业务引用，标签内容仍由各插件拥有。 */
export function bindWorkbenchResume(
  ctx: Pick<
    Context,
    "account" | "agents" | "host" | "project" | "workbench" | "diagnostics"
  >,
) {
  const { account, agents, host, project, workbench } = ctx;
  const { storage, window } = host;
  const log = ctx.diagnostics.createLogger("ui");
  const isSignedIn = () => account.state.getState().currentUser !== null;
  const session = project.conversation.foreground.session;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let placement: MainWindowPlacement | undefined;
  let releasePlacement: (() => void) | undefined;
  let signedIn = false;
  let restoring: (() => boolean) | undefined;
  let appliedPlacement = false;
  let lastWritten: string | null = null;
  let writing = Promise.resolve();

  function capture() {
    const page = workbench.navigation.getState();
    const { sidebarId, openDock, overlay, settingsInitialTab } = page;
    const { viewId, contextPath } = page.borrowed ?? page;
    const source =
      viewId === projectConversationPageId && contextPath
        ? project.sessions.foregroundSessionSource?.(contextPath)
        : undefined;
    const foreground = session.getState();
    const workspace = project.projects.workspace.getState();
    const id = foreground.openingSessionId ?? foreground.activeSessionId;
    const selectedAgent =
      foreground.agentKey === agents.selectionKey(workspace.toolPaths);
    const matchingForeground =
      viewId === projectConversationPageId &&
      contextPath &&
      workspace.activePath &&
      pathKey(workspace.activePath) === pathKey(contextPath) &&
      foreground.agentKey &&
      selectedAgent &&
      id
        ? { id, agentId: agents.selectedId, agentKey: foreground.agentKey }
        : undefined;
    return JSON.stringify({
      viewId,
      contextPath,
      sidebarId,
      dock: openDock,
      settings: overlay === "settings" ? settingsInitialTab : null,
      session: source
        ? {
            id: source.sessionId,
            agentId: source.agentId,
            agentKey: source.agentKey,
          }
        : matchingForeground,
      draft:
        viewId === projectConversationPageId &&
        !source &&
        !matchingForeground &&
        !id,
      placement,
    });
  }
  function save(checkpoint = false): Promise<void> {
    clearTimeout(timer);
    if (
      !signedIn ||
      restoring?.() ||
      (!checkpoint && host.exitGate.isExiting())
    )
      return writing;
    const value = capture();
    const next = writing
      .catch(() => {})
      .then(async () => {
        if (value === lastWritten) return;
        if (storage.setConfigurationItem)
          await storage.setConfigurationItem(storageKey, value);
        else storage.setItem(storageKey, value);
        lastWritten = value;
      });
    writing = next;
    return next;
  }
  function changed() {
    if (disposed || !signedIn || restoring?.() || host.exitGate.isExiting())
      return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void save().catch((error: unknown) =>
        log.warn("保存工作台位置失败", { reason: String(error) }),
      );
    }, 400);
  }
  // 通知、左侧栏或会话导航的显式操作优先于异步恢复。
  let userNavigation = 0;
  let restoringNavigation = false;
  const navigationChanged = () => {
    if (!restoringNavigation) userNavigation++;
    changed();
  };
  const applyNavigation = (run: () => void) => {
    restoringNavigation = true;
    try {
      run();
    } finally {
      restoringNavigation = false;
    }
  };

  function onAccount() {
    const nextSignedIn = isSignedIn();
    if (nextSignedIn === signedIn) return;
    userNavigation++;
    clearTimeout(timer);
    signedIn = nextSignedIn;
    if (!signedIn || disposed) return;
    let raw: string | null = null;
    try {
      raw = storage.getItem(storageKey);
    } catch (error) {
      log.warn("读取上次工作台位置失败", { reason: String(error) });
    }
    const saved = readResume(raw);
    lastWritten = saved ? raw : null;
    if (!appliedPlacement) {
      appliedPlacement = true;
      void (async () => {
        if (saved?.placement)
          await window
            .restorePlacement?.(saved.placement)
            .catch((error: unknown) =>
              log.warn("恢复主窗口位置失败", { reason: String(error) }),
            );
        if (disposed) return;
        const release = await window.observePlacement?.((next) => {
          placement = next;
          changed();
        });
        if (disposed) release?.();
        else releasePlacement = release;
      })().catch((error: unknown) =>
        log.warn("读取主窗口位置失败", { reason: String(error) }),
      );
    }
    const initial = workbench.navigation.getState();
    if (!saved || initial.contextPath || initial.viewId) return;
    const revision = userNavigation;
    const isCurrent = () =>
      !disposed && signedIn && userNavigation === revision;
    const canFocus = () => isCurrent() && !host.exitGate.isExiting();
    const { pages, sidebar, docks, settings } = workbench.getSnapshot();
    const workspace = project.projects.workspace.getState();
    const path =
      saved.contextPath &&
      [
        workspace.selectedPath,
        ...workspace.pinnedPaths,
        ...workspace.recentWorkspaces.map((entry) => entry.path),
      ].find(
        (entry) => entry && pathKey(entry) === pathKey(saved.contextPath ?? ""),
      );
    const viewId =
      saved.viewId &&
      pages.some(
        (entry) => entry.id === saved.viewId && entry.id !== "settings",
      )
        ? saved.viewId
        : null;
    const matchingSession =
      saved.sessionId &&
      saved.agentId &&
      saved.agentKey &&
      agents.resolve(saved.agentId) &&
      agents.selectionKey(workspace.toolPaths, saved.agentId) === saved.agentKey
        ? { sessionId: saved.sessionId, agentId: saved.agentId }
        : undefined;
    const shouldOpenSession =
      path &&
      viewId === projectConversationPageId &&
      (matchingSession || saved.draft);
    applyNavigation(() => {
      if (path) project.projects.selectWorkspace(path);
      const ui = workbench.navigation.getState();
      ui.restoreContextView({
        contextPath: path || null,
        viewId:
          viewId === projectConversationPageId
            ? shouldOpenSession
              ? viewId
              : path
                ? projectOverviewPageId
                : null
            : viewId,
      });
      if (
        saved.sidebarId &&
        sidebar.some((entry) => entry.id === saved.sidebarId)
      ) {
        ui.openSidebar(saved.sidebarId);
        if (ui.sidebarCollapsed) ui.toggleSidebarCollapsed();
      }
      if (saved.dock && docks.some((entry) => entry.id === saved.dock))
        ui.toggleDock(saved.dock);
      if (
        saved.settings &&
        settings.some((entry) => entry.id === saved.settings)
      )
        ui.openSettingsTab(saved.settings);
    });
    if (!shouldOpenSession || !path) return;
    restoring = isCurrent;
    if (matchingSession && agents.selectedId !== matchingSession.agentId)
      applyNavigation(() => agents.select(matchingSession.agentId));
    workbench.panels.getState().selectScope(path, {
      agent: matchingSession?.agentId ?? agents.selectedId,
      session: matchingSession?.sessionId ?? null,
    });
    void project.sessions
      .openSession(
        path,
        matchingSession
          ? { sessionId: matchingSession.sessionId, shouldFocus: canFocus }
          : { forceNew: true, createFromDraft: true, shouldFocus: canFocus },
      )
      .catch((error: unknown) => {
        log.warn("恢复上次会话失败", { reason: String(error) });
        return null;
      })
      .then((opened) => {
        if (opened && canFocus()) project.projects.openWorkspace(path);
        if (!opened && canFocus())
          applyNavigation(() =>
            workbench.navigation.getState().restoreContextView({
              viewId: projectOverviewPageId,
              contextPath: path,
            }),
          );
      })
      .finally(() => {
        if (restoring === isCurrent) restoring = undefined;
        changed();
      });
  }

  const stopNavigation = workbench.navigation.subscribe(() =>
    navigationChanged(),
  );
  const stopViewOpened = workbench.onViewOpened(navigationChanged);
  const stopAgent = agents.subscribeSelection(navigationChanged);
  const stopSession = session.subscribe((state, previous) => {
    if (
      state.activeSessionId !== previous.activeSessionId ||
      state.openingSessionId !== previous.openingSessionId ||
      state.agentKey !== previous.agentKey
    )
      changed();
  });
  const stopAccount = account.state.subscribe(onAccount);
  const stopExit = workbench.registerExit({
    id: "workbench-resume",
    async checkpoint() {
      placement =
        (await window.readPlacement?.().catch(() => undefined)) ?? placement;
      await save(true);
    },
  });
  onAccount();
  return () => {
    disposed = true;
    clearTimeout(timer);
    stopExit();
    stopAccount();
    stopSession();
    stopViewOpened();
    stopAgent();
    stopNavigation();
    releasePlacement?.();
  };
}
