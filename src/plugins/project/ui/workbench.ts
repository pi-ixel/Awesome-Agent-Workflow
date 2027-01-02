import type { Context } from "cordis";
import { createElement, useEffect, useMemo, type ReactNode } from "react";
import { createStore } from "zustand";
import { MessageCircleIcon } from "../../../shared/ui/icons.tsx";
import hoverConversationsIcon from "../../../shared/assets/activity-rail/conversations.webp";
import type { SkillsService } from "../../skills/service.ts";
import type { SkillsSettingsView } from "../../skills/types.ts";
import type { GitService } from "../../git/service.ts";
import type { GitReviewNavigation } from "../../git/types.ts";
import type { ProjectExtension } from "./extension.ts";
import type { DocumentNavigation } from "../../documents/service.ts";
import type {} from "../../wrapped/service.ts";
import {
  createProjectSidebar,
  createConversationPage,
  createProjectPages,
  projectOverlay,
  type ConversationPageProps,
  type ProjectPageDeps,
  ProjectExitDetails,
} from "./workbenchViews.tsx";
import { NewSessionHeaderAction, projectHeaders } from "./projectHeaders.tsx";
import { createProjectSettings } from "./settings.tsx";
import { createUsageSettingsEntry } from "../usage/settingsEntry.ts";
import { createLegacyAgentDataView } from "./LegacyAgentDataSection.tsx";
import { isPrivateWorkspace, knownWorkspacePaths } from "../workspace/knownPaths.ts";
import { registerProjectExit } from "../lifecycle/lifecycle.ts";
import { ProjectViewContext, withProjectView } from "./bindings/projectView.tsx";
import { withProjectPreferences } from "./preferencesView.tsx";
import { createSnapshotView } from "../../../shared/state/readonlySnapshot.ts";
import type {
  PendingConversationProps,
  ProjectConversationViewProps,
} from "../service.ts";
import { PendingConversation } from "../conversation/ui/PendingConversation.tsx";
import { SessionReconnect } from "../conversation/ui/ReconnectButton.tsx";
import { createProjectViewNavigation } from "./bindings/workbenchNavigation.ts";
import { createProjectSidebarState } from "./sidebarState.ts";
import { openAnnotation } from "../conversation/ui/openAnnotation.ts";
import type { ConversationDocumentView } from "../conversation/ui/documentView.ts";
import { projectFolderPath } from "../../../shared/panelPaths.ts";
import { createExplorerProjectEntry } from "./explorerProject.tsx";

export const name = "project-workbench";
export const inject = ["project", "workbench", "agents", "host", "diagnostics"];

export function apply(ctx: Context): void {
  const { project, workbench, agents, diagnostics } = ctx;
  const sidebar = createProjectSidebarState(ctx.host.storage);
  const greetingProfile = createStore(() => ({ name: "" }));
  const gitReview = createStore<{
    query?: GitService["query"];
    cloneLocations?: GitService["cloneLocations"];
    cloneRepository?: GitService["cloneRepository"];
    open?: GitReviewNavigation["open"];
    openWorktree?: GitReviewNavigation["openWorktree"];
    annotationView?: GitReviewNavigation["annotationView"];
  }>(() => ({}));
  const skills = createStore<{
    readonly candidates?: SkillsService["candidates"];
    readonly resolveSlashSkills?: SkillsService["resolveSlashSkills"];
  }>(() => ({}));
  const documentView = createStore<{
    view?: ConversationDocumentView;
    openFileTree?: DocumentNavigation["openFileTree"];
  }>(() => ({}));
  /** 插件给项目界面的扩展（project:extension 绑定）；会话页、侧栏与总览共用。 */
  const extension = createStore<{ view?: ProjectExtension }>(() => ({}));
  let openAddRemoteProject: (() => void) | undefined;
  let renderEditProjectForm:
    ((path: string, onClose: () => void) => ReactNode) | undefined;
  let renderAddProjectForm: ((onClose: () => void, history?: ReactNode) => ReactNode) | undefined;
  let restoreRemoteProject: ((path: string) => Promise<boolean>) | undefined;
  let repairRemoteProject: ((path: string) => void) | undefined;
  let active = true;
  const isCurrent = () => active && project.isActive();
  const navigation = createProjectViewNavigation(workbench, project, {
    isCurrent,
    openFileTree: (path) => documentView.getState().openFileTree?.(path),
    openInFileManager: (path) => ctx.host.files.openInFileManager(path, "open-directory"),
    openAddRemoteProject: () => {
      if (!openAddRemoteProject) return false;
      openAddRemoteProject();
      return true;
    },
    renderEditProjectForm: (path, onClose) =>
      renderEditProjectForm?.(path, onClose) ?? null,
    renderAddProjectForm: (onClose, history) => renderAddProjectForm?.(onClose, history) ?? null,
    restoreRemoteProject: (path) => {
      if (!restoreRemoteProject) throw new Error("远程项目服务不可用");
      return restoreRemoteProject(path);
    },
    repairRemoteProject: (path) => repairRemoteProject?.(path),
  });
  const projectView = {
    project,
    sidebar: sidebar.snapshot,
    navigation: navigation.commands,
    gitReview,
    greetingProfile,
    extension,
    isActive: isCurrent,
  };
  ctx.effect(() => () => {
    active = false;
    navigation.dispose();
  }, "project:workbench-view");
  ctx.effect(() => () => sidebar.dispose(), "project:sidebar-state");
  if (project.sessions.onSessionEntryOpened) {
    const subscribe = project.sessions.onSessionEntryOpened;
    ctx.effect(() =>
      subscribe((path) => sidebar.snapshot.getState().revealProject(path)),
      "project:sidebar-session-entry",
    );
  }
  ctx.effect(() => {
    const binding = ctx.inject(["account"], function projectGreetingProfile(scoped) {
      const { state } = scoped.account;
      scoped.effect(() => {
        const update = () => {
          const user = state.getState().currentUser;
          greetingProfile.setState({
            name: (user?.source === "dev" ? user.name : user?.displayName) ?? "",
          });
        };
        const release = state.subscribe(update);
        update();
        return () => {
          release();
          greetingProfile.setState({ name: "" });
        };
      });
    });
    return () => binding.dispose();
  }, "project:greeting-profile");
  ctx.effect(
    () => workbench.onViewOpened(() => sidebar.snapshot.getState().closeAddPanel()),
    "project:sidebar-navigation",
  );
  ctx.effect(() =>
    workbench.register("startup", {
      id: "project-preloading",
      shouldPlay: () => knownWorkspacePaths(project.projects.workspace.getState()).length > 0,
    }),
  );
  ctx.effect(() => {
    const binding = ctx.inject(["skills"], function projectSkillInputs(scoped) {
      const provider = scoped.skills;
      scoped.effect(() => {
        skills.setState({
          candidates: (names, invocations) =>
            provider.candidates(names, invocations),
          resolveSlashSkills: provider.resolveSlashSkills,
        });
        return () => skills.setState({}, true);
      });
    });
    return () => binding.dispose();
  }, "project:skill-inputs");
  ctx.effect(() => {
    const binding = ctx.inject(["git", "gitUi"], function projectGitReview(scoped) {
      const { query } = scoped.git;
      const { open, openWorktree, annotationView } = scoped.gitUi;
      scoped.effect(() => {
        gitReview.setState({ query, open, openWorktree, annotationView, cloneLocations:scoped.git.cloneLocations, cloneRepository:scoped.git.cloneRepository });
        return () => gitReview.setState({}, true);
      });
    });
    return () => binding.dispose();
  }, "project:git-review");
  const skillsSettings = createStore<{ view?: SkillsSettingsView }>(() => ({}));
  const wrappedEntry = createStore<{ open?: () => void }>(() => ({}));
  ctx.effect(() => {
    const binding = ctx.inject(["wrapped"], function projectWrappedEntry(scoped) {
      const wrapped = scoped.wrapped;
      scoped.effect(() => {
        wrappedEntry.setState({
          open: wrapped.isSeason() ? () => void wrapped.open() : undefined,
        });
        return () => wrappedEntry.setState({ open: undefined });
      });
    });
    return () => binding.dispose();
  }, "project:wrapped-entry");
  ctx.effect(() => {
    const binding = ctx.inject(["skillsUi"], function projectSkillsSettings(scoped) {
      const view = scoped.skillsUi;
      scoped.effect(() => {
        skillsSettings.setState({ view });
        return () => skillsSettings.setState({ view: undefined });
      });
    });
    return () => binding.dispose();
  }, "project:skills-settings");
  ctx.effect(() => {
    const binding = ctx.inject(["remoteProjectUi"], function projectRemoteAdd(scoped) {
      const ui = scoped.remoteProjectUi;
      scoped.effect(() => {
        openAddRemoteProject = ui ? () => ui.openAddRemoteProject() : undefined;
        renderAddProjectForm = ui?.renderAddProjectForm?.bind(ui);
        restoreRemoteProject = ui?.restoreRemovedProject?.bind(ui);
        repairRemoteProject = ui?.repairRemovedProject?.bind(ui);
        renderEditProjectForm = ui?.renderEditProjectForm?.bind(ui);
        return () => {
          renderEditProjectForm = undefined;
          openAddRemoteProject = undefined;
          renderAddProjectForm = undefined;
          restoreRemoteProject = undefined;
          repairRemoteProject = undefined;
        };
      });
    });
    return () => binding.dispose();
  }, "project:remote-project-ui");
  ctx.effect(() => {
    const binding = ctx.inject(["projectExtension"], function projectExtensionView(scoped) {
      const view = scoped.projectExtension;
      scoped.effect(() => {
        extension.setState({ view });
        return () => extension.setState({ view: undefined });
      });
    });
    return () => binding.dispose();
  }, "project:extension");
  ctx.effect(() => {
    const binding = ctx.inject(["documents", "documentsUi"], function projectDocumentView(scoped) {
      const { documents, documentsUi } = scoped;
      scoped.effect(() => {
        const source: ConversationDocumentView["fileReferences"] = documents;
        const releaseEditor = source.editorContext
          ? project.conversation.registerEditorContext?.(source.editorContext)
          : undefined;
        let active = true;
        const isCurrent = () => active && projectView.isActive();
        const annotationNavigation = {
          layout: workbench,
          documents,
          openFileTree: documentsUi.openFileTree,
          currentTarget: project.drafts.annotationEditor.current,
          isCurrent,
        };
        documentView.setState({
          openFileTree: documentsUi.openFileTree,
          view: {
            fileReferences: documents,
            assetUrl: documents.assetUrl,
            openAnnotation: (annotation, draft) => openAnnotation(annotationNavigation, annotation, draft),
            ownsFindShortcut: (event) => documents.fileFind.owner(event) !== null,
            fileCandidates: {
              isActive: () => documents.isActive(),
              listWorkspaceFiles: (path) => documents.listWorkspaceFiles(projectFolderPath(path)),
            },
          },
        });
        return () => {
          active = false;
          releaseEditor?.();
          documentView.setState({}, true);
        };
      });
    });
    return () => binding.dispose();
  }, "project:document-view");
  const Sidebar = withProjectView(createProjectSidebar(project), projectView);
  ctx.effect(() =>
    workbench.register("sidebar", {
      id: "project-tree",
      label: "会话",
      panelLabel: "项目树",
      default: true,
      keepMounted: true,
      Icon: MessageCircleIcon,
      hoverIconSrc: hoverConversationsIcon,
      View: Sidebar,
      unread: {
        // 私有工作区的会话不在项目树里，由登记它的插件自己提醒。
        getCount: () => Object.values(project.sessions.activity.getState().unreadReplies)
          .filter((entry) => entry.agentId === agents.selectedId &&
            !isPrivateWorkspace(project.projects.workspace.getState(), entry.project)).length,
        subscribe(listener) {
          const stopActivity = project.sessions.activity.subscribe(listener);
          const stopSelection = agents.subscribeSelection(listener);
          return () => { stopActivity(); stopSelection(); };
        },
      },
    }),
  );
  for (const header of projectHeaders)
    ctx.effect(() =>
      workbench.register("headers", {
        id: header.id,
        View: withProjectView(header.View, projectView),
        Banner: header.Banner && withProjectView(header.Banner, projectView),
      }),
    );
  ctx.effect(() =>
    workbench.register("collapsedHeaderActions", {
      id: "new-session",
      View: withProjectView(NewSessionHeaderAction, projectView),
    }),
  );
  ctx.effect(() =>
    workbench.register("exitDetails", {
      id: "project-approvals",
      View: () => createElement(ProjectExitDetails, { activity: project.sessions.activity }),
    }),
  );
  const pageDeps: ProjectPageDeps = {
    skills,
    gitReview,
    extension,
    documentView,
    costume: project.conversation.costume,
    watchActivity: project.projects.subscribeWorkspaceActivity,
    openDiagnostics: () => {
      if (projectView.isActive()) diagnostics.open((details) => workbench.showToast({message:"无法打开诊断",details,variant:"danger",dedupeKey:"diagnostics-open"}));
    },
    openArchiveSettings: () => {
      workbench.navigation.getState().openSettingsTab("archive", projectView.isActive);
    },
    workbench,
  };
  const ConversationPage = withProjectPreferences(
    createConversationPage(pageDeps),
    project.preferences,
  );
  /** 插件页面上的主会话视图：会话页本身，只是把“当前所在页”看成这个工作区的会话页。 */
  function ConversationView({
    workspacePath,
    extension: override,
    draftPrompts,
    lead,
    tail,
    inserts,
    isPlain,
    files,
    draftOwner,
    placeholder,
    composerDecoration,
    approvalNote,
  }: ProjectConversationViewProps) {
    const page = useMemo(
      () => createSnapshotView(workbench.navigation, (state) => Object.freeze({
        contextPath: workspacePath,
        conversationPage: true,
        overlayOpen: state.overlay !== null,
      })),
      [workspacePath],
    );
    useEffect(() => () => page.dispose(), [page]);
    const binding = useMemo(
      () => ({
        ...projectView,
        navigation: {
          ...projectView.navigation,
          page: page.snapshot,
          ...(files
            ? {
                openFiles: (path: string) =>
                  projectView.navigation.openFiles(files.projectFor(path)),
              }
            : {}),
        },
      }),
      [page, files],
    );
    const props: ConversationPageProps = {
      ...(override === undefined ? {} : { extension: override }),
      ...(draftPrompts ? { draftPrompts } : {}),
      ...(lead ? { lead } : {}),
      ...(tail ? { tail } : {}),
      ...(inserts ? { inserts } : {}),
      ...(isPlain ? { isPlain } : {}),
      ...(files ? { files } : {}),
      ...(draftOwner === undefined ? {} : { draftOwner }),
      ...(placeholder === undefined ? {} : { placeholder }),
      ...(composerDecoration === undefined ? {} : { composerDecoration }),
      ...(approvalNote === undefined ? {} : { approvalNote }),
    };
    return createElement(
      ProjectViewContext.Provider,
      { value: binding },
      createElement(ConversationPage, props),
    );
  }
  const pendingDeps = {
    composer: project.drafts.composer,
    annotationDrafts: project.drafts.annotationDrafts,
  };
  const PendingPage = withProjectPreferences(
    PendingConversation,
    project.preferences,
  );
  const PendingView = (props: PendingConversationProps) =>
    createElement(PendingPage, { ...props, ...pendingDeps });
  ctx.provide("projectViews", {
    ConversationView,
    PendingConversation: PendingView,
    Reconnect: withProjectView(SessionReconnect, projectView),
  });
  for (const page of createProjectPages(pageDeps))
    ctx.effect(() =>
      workbench.register("pages", {
        ...page,
        View: withProjectView(page.View, projectView),
      }),
    );
  ctx.effect(() =>
    workbench.register("overlays", {
      ...projectOverlay,
      View: withProjectView(projectOverlay.View, projectView),
    }),
  );
  const explorerProject = createExplorerProjectEntry(project, workbench, ctx.host);
  ctx.effect(() =>
    workbench.register("overlays", {
      id: "explorer-project",
      scope: "window",
      View: explorerProject.View,
    }),
  );
  if (ctx.host.notifications.isAvailable())
    ctx.effect(explorerProject.attach, "project:explorer-open");
  const LegacyAgentData = createLegacyAgentDataView(agents, project.projects);
  if (ctx.host.storage.managed?.available()) ctx.effect(() =>
    workbench.register("settings", createUsageSettingsEntry(
      agents.listBuiltins().filter((agent) => agent.promptUsage),
      wrappedEntry,
    )),
  );
  for (const settings of createProjectSettings(LegacyAgentData, skillsSettings, agents))
    ctx.effect(() =>
      workbench.register("settings", {
        ...settings,
        View: withProjectView(settings.View, projectView),
      }),
    );
  ctx.effect(() =>
    workbench.register("settingsReset", {
      id: "project",
      label: "会话与审批偏好",
      reset: () => project.preferences.reset(),
    }),
  );
  ctx.effect(() => registerProjectExit(workbench, project));
}
