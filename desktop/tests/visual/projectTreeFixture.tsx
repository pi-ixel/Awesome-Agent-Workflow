import { CreateProjectFormBody, type AddRemoteProjectModalProps } from "../../src/plugins/remoteProject/ui/AddRemoteProjectModal.tsx";
import type { Root } from "react-dom/client";
import { createStore } from "zustand";
import { createProjectForeground } from "../../src/plugins/project/conversation/foreground.ts";
import { createSessionStore } from "../../src/plugins/project/conversation/sessionStore.ts";
import { createProjectSessionIndexes } from "../../src/plugins/project/sessions/sessionIndexes.ts";
import {
  createWorkspaceStore,
  workspaceCommands,
} from "../../src/plugins/project/workspace/workspaceStore.ts";
import { createProjectSidebarState } from "../../src/plugins/project/ui/sidebarState.ts";
import { ProjectTree } from "../../src/plugins/project/ui/ProjectTree.tsx";
import { ArchiveNotice } from "../../src/plugins/project/ui/ArchiveNotice.tsx";
import {
  ProjectViewContext,
  type ProjectViewBinding,
} from "../../src/plugins/project/ui/bindings/projectView.tsx";
import type { ProjectPage } from "../../src/plugins/project/ui/bindings/projectPage.ts";
import type { ProjectService } from "../../src/plugins/project/service.ts";
import { sessionPinKey } from "../../src/plugins/project/sessions/sessionPin.ts";
import { ConversationTurnView } from "../../src/plugins/project/conversation/ui/ConversationTurnView.tsx";
import { AssistantMessage } from "../../src/plugins/project/conversation/ui/AssistantMessage.tsx";
import type { AssistantMessageItem } from "../../src/plugins/project/conversation/types.ts";
import { pathKey } from "../../src/shared/panelPaths.ts";

export function renderProjectTree(
  root: Root,
  {
    running = false,
    statuses = false,
    folders = false,
    empty = false,
    fork = false,
    forkProgress = false,
    forkReview = false,
    archiveRows = 0,
  } = {},
) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    setConfigurationItems: (changes: Readonly<Record<string, string>>) => {
      for (const [key, value] of Object.entries(changes))
        values.set(key, value);
      return Promise.resolve();
    },
  };
  const path = "D:/desktop/design-workbench";
  const agentKey = '["chrys",{"command":["icode","acp"],"cwd":null}]';
  const workspace = createWorkspaceStore(storage, () => true);
  workspace.store.setState({
    recentWorkspaces: empty
      ? []
      : [{ path, lastOpenedAt: "2026-10-20T10:00:00Z" }],
    ...(folders && {
      projectFolders: {
        "d:/desktop/design-workbench": {
          name: "Design Workbench",
          relatedPaths: ["D:/desktop/shared-library"],
        },
      },
    }),
    ...(statuses
      ? {
          pinnedSessions: ["failed", "unread"].map((id) =>
            sessionPinKey(path, id, agentKey),
          ),
        }
      : running
        ? { pinnedSessions: [sessionPinKey(path, "notes", agentKey)] }
        : {}),
  });
  const sidebar = createProjectSidebarState(storage);
  sidebar.store.setState({ treeViewMode: "projects", expandedOverrides: { [pathKey(path)]: true } });
  if (archiveRows) sidebar.store.setState({ sessionListLimits: { [path]: archiveRows } });
  const indexes = createProjectSessionIndexes(storage);
  indexes.catalog.store.setState({
    agentKey,
    supportsFork: fork,
    statusByPath: { [pathKey(path)]: { state: "ready" } },
    sessionsByPath: {
      [path]: [
        {
          id: "notes",
          title: "整理部署手册并补充环境与迁移说明",
          updatedAt: "2026-10-20T10:00:00Z",
        },
        { id: "design", title: "设计方案", updatedAt: "2026-10-20T10:01:00Z" },
        {
          id: "review",
          title: "归档前复核",
          updatedAt: "2026-10-20T10:02:00Z",
        },
        ...Array.from({ length: archiveRows }, (_, index) => ({
          id: `archive-sample-${index}`,
          title: `归档测试会话 ${index + 1}`,
          updatedAt: "2026-10-20T09:00:00Z",
        })),
        ...(statuses
          ? [
              {
                id: "failed",
                title: "执行失败的会话",
                updatedAt: "2026-10-20T10:03:00Z",
              },
              {
                id: "unread",
                title: "有未查看结果的会话",
                updatedAt: "2026-10-20T10:04:00Z",
              },
              {
                id: "stopped",
                title: "已取消的会话",
                updatedAt: "2026-10-20T10:05:00Z",
              },
            ]
          : []),
      ],
    },
  });
  const source = { workspacePath: path, agentKey, sessionId: "notes" };
  if (forkReview) {
    const children = ["branch-01", "task-02"].map((sessionId) => ({
      sessionId, title: "相同标题", cwd: path,
    }));
    indexes.forks.observe(source, [{ sessionId: source.sessionId, cwd: path, children }], () => true);
    void indexes.forks.begin(source).then(() => indexes.catalog.refreshVisibility());
  }
  if (running) {
    indexes.activity.getState().update({
      agentKey,
      project: path,
      sessionId: "notes",
      status: "running",
      unread: false,
      pending: 0,
    });
  }
  if (statuses) {
    for (const [sessionId, status, unread, pending] of [
      ["notes", "waiting", false, 1],
      ["failed", "failed", false, 0],
      ["unread", "completed", true, 0],
      ["stopped", "cancelled", false, 0],
    ] as const) {
      indexes.activity.getState().update({
        agentKey,
        project: path,
        sessionId,
        status,
        unread,
        pending,
      });
    }
  }
  const publisher = indexes.groups.register();
  publisher.publish(path, [
    {
      id: "workflow",
      title: "发布准备",
      status: statuses ? "running" : "waiting",
      attention: "等你回复",
      ...(statuses ? { defaultExpanded: true, archive: () => {} } : {}),
      members: [
        {
          sessionId: "design",
          title: "设计方案",
          ...(statuses ? { attention: "等你处理" } : {}),
        },
        { sessionId: "review", title: "归档前复核", done: true },
      ],
    },
  ]);
  const foreground = createProjectForeground();
  const session = createSessionStore();
  foreground.select(session);
  const reply: AssistantMessageItem = {
    kind: "assistant",
    id: "answer",
    messageId: "agent-answer",
    text: "需要我代你修改的话，说一声就行。",
    createdAt: "2026-11-30T18:35:00",
    isStreaming: false,
  };
  if (fork) {
    workspace.store.setState({ activePath: path });
    session.setState({
      isBound: true,
      supportsFork: true,
      supportsForkCursor: true,
      agentKey,
      activeSessionId: "notes",
      items: [reply],
      forkCursors: new Map([["agent-answer", { id: "after-answer", canFork: true }]]),
    });
  }
  const page = createStore<ProjectPage>(() => ({
    contextPath: path,
    conversationPage: false,
    overlayOpen: false,
  }));
  const sessions = {
    catalog: indexes.catalogView,
    activity: indexes.activityView,
    archive: indexes.archiveView,
    groups: indexes.groups.snapshot,
    archiveWithNotice: indexes.archive.getState().archiveWithNotice,
    dismissArchiveNotice: indexes.archive.getState().dismissNotice,
    unarchiveSession: indexes.archive.getState().unarchiveSession,
    busySessionIds: () => new Set(["design"]),
    sessionActions: () => [],
    ...(fork && {
      async forkSession(_target, _title, replyId, progress) {
        progress?.onStage("check");
        progress?.onStage("prepare");
        if (forkProgress)
          await new Promise((resolve) => window.setTimeout(resolve, 450));
        progress?.onStage("fork");
        if (forkProgress)
          await new Promise((resolve) => window.setTimeout(resolve, 2400));
        progress?.onStage("load");
        if (forkProgress)
          await new Promise((resolve) => window.setTimeout(resolve, 350));
        await progress?.beforeOpen();
        document.documentElement.dataset.forkedFrom = replyId ?? "session";
      },
    }),
    startNewSession(path) {
      document.documentElement.dataset.startedProject = path;
      return Promise.resolve({ ok: true });
    },
    openSessionFromEntry(_path, sessionId) {
      session.setState({ agentKey, activeSessionId: sessionId });
      page.setState({ conversationPage: true });
      if (forkReview)
        return Promise.resolve(indexes.forks.opened({ ...source, sessionId }));
      return Promise.resolve();
    },
    async reviewFork(_target, childId) {
      if (childId) await indexes.forks.confirm(source, childId);
      else await indexes.forks.clear(source);
      indexes.catalog.refreshVisibility();
    },
    renameSession(_agent, sessionId, title) {
      indexes.catalog.store.setState((state) => ({
        sessionsByPath: {
          ...state.sessionsByPath,
          [path]: state.sessionsByPath[path]!.map((item) =>
            item.id === sessionId ? { ...item, title } : item,
          ),
        },
      }));
    },
  } satisfies Pick<
    ProjectService["sessions"],
    | "catalog"
    | "activity"
    | "archive"
    | "groups"
    | "archiveWithNotice"
    | "dismissArchiveNotice"
    | "unarchiveSession"
    | "busySessionIds"
    | "sessionActions"
    | "startNewSession"
    | "openSessionFromEntry"
    | "renameSession"
    | "forkSession"
    | "reviewFork"
  >;
  const project = {
    sessions,
    projects: {
      ...workspaceCommands(workspace.store),
      workspace: workspace.view,
    },
    conversation: { foreground: foreground.snapshot },
  } as unknown as ProjectService;
  const binding = {
    project,
    ...(new URLSearchParams(location.search).has("clone") && {
      gitReview: createStore(() => ({
        cloneRepository: () => Promise.reject(new Error("预览环境不写入仓库")),
        cloneLocations: {
          recall: () => "D:\\program",
          remember: () => {},
          host: () => undefined,
          heads: () => Promise.resolve(["main", "develop", "feature/command-menu", "fix/session-sync", "release/0.1.115"]),
        },
      })),
    }),
    sidebar: sidebar.snapshot,
    isActive: () => true,
    navigation: {
      page,
      ...(new URLSearchParams(location.search).has("create-form") && {
        renderAddProjectForm(onClose: () => void, history: React.ReactNode) {
          return <CreateProjectFormBody
            embedded
            service={{ listConnections: () => Promise.resolve([]) } as unknown as AddRemoteProjectModalProps["service"]}
            onClose={onClose}
            onSave={() => false}
            onPickLocalDirectory={() => Promise.resolve(null)}
            history={history}
          />;
        },
      }),
      ...(folders && {
        renderEditProjectForm() {
          return <p role="status">已打开编辑项目</p>;
        },
      }),
    } as unknown as ProjectViewBinding["navigation"],
  };
  root.render(
    <ProjectViewContext.Provider value={binding}>
      <main
        aria-label="项目与会话"
        className="flex h-screen max-w-sm flex-col bg-base text-ink"
      >
        <ProjectTree project={project} />
      </main>
      {archiveRows > 0 && (
        <aside className="fixed inset-y-0 left-96 right-0">
          <ArchiveNotice />
        </aside>
      )}
      {running && (
        <section aria-label="信息流" className="fixed right-4 top-4">
          <ConversationTurnView
            turn={{ id: "running", history: [], running: true }}
            renderItem={() => null}
          />
        </section>
      )}
      {fork && (
        <section aria-label="信息流" className="fixed right-4 top-4">
          <AssistantMessage item={reply} usage={{ inputTokens: 200_000, outputTokens: 2000, totalTokens: 202_000 }} />
        </section>
      )}
    </ProjectViewContext.Provider>,
  );
}
