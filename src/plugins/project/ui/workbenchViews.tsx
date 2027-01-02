import type { WorkbenchService } from "../../workbench/service.ts";
import { useApprovalValue } from "./bindings/conversationView.ts";
import { useWorkspaceValue } from "./bindings/workspaceView.ts";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type {
  ProjectViewProps,
  WorkbenchContributions,
} from "../../workbench/types.ts";
import type { ConversationFiles, ConversationInsert, ProjectConversation, ProjectService, ProjectSessions, ProjectWorkspace } from "../service.ts";
import type { SkillsService } from "../../skills/service.ts";
import type { GitService } from "../../git/service.ts";
import type { GitReviewNavigation } from "../../git/types.ts";
import type { ProjectExtension } from "./extension.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { useStore } from "zustand";
import { ElicitationModal } from "../interactions/ui/ElicitationModal.tsx";
import { ApprovalModal } from "../interactions/ui/ApprovalModal.tsx";
import {
  SessionView,
  type DraftPrompt,
} from "../conversation/ui/SessionView.tsx";
import type { ProjectResume, ProjectResumeRef } from "../conversation/ui/sessionResume.ts";
import { ConversationDocumentContext, type ConversationDocumentView } from "../conversation/ui/documentView.ts";
import { ArchiveNotice } from "./ArchiveNotice.tsx";
import ProjectOverview from "./ProjectOverview.tsx";
import { ProjectTree } from "./ProjectTree.tsx";
import {
  projectConversationPageId,
  projectOverviewPageId,
} from "../workspace/pageIds.ts";
import { isPrivateWorkspace } from "../workspace/knownPaths.ts";
import { useDiffAnnotationReview } from "../conversation/changes/DiffAnnotationReview.tsx";

function ProjectDialogs() {
  const pending = useApprovalValue((state) => state.pending);
  const activeId = useApprovalValue((state) => state.activeId);
  const active = pending.find((item) => item.id === activeId);
  return (
    <>
      {active?.kind === "permission" && (
        <ApprovalModal key={active.id} item={active} />
      )}
      <ElicitationModal />
    </>
  );
}

export interface ProjectPageDeps {
  readonly skills: ReadonlySnapshot<
    Pick<Partial<SkillsService>, "candidates" | "resolveSlashSkills">
  >;
  readonly gitReview: ReadonlySnapshot<{
    readonly query?: GitService["query"];
    readonly open?: GitReviewNavigation["open"];
    readonly annotationView?: GitReviewNavigation["annotationView"];
  }>;
  readonly extension: ReadonlySnapshot<{ readonly view?: ProjectExtension }>;
  readonly documentView: ReadonlySnapshot<{ readonly view?: ConversationDocumentView }>;
  readonly costume: ProjectConversation["costume"];
  readonly watchActivity: ProjectWorkspace["subscribeWorkspaceActivity"];
  readonly openDiagnostics: () => void;
  readonly openArchiveSettings: () => void;
  readonly workbench: WorkbenchService;
}

/** 会话视图的可选替换：在项目页以外（例如 Supervisor 页面）显示时用自己的扩展位。 */
export interface ConversationPageProps {
  readonly projectResume?: ProjectResumeRef;
  /** 给了就用它代替项目界面共用的扩展；null 表示不显示扩展位。 */
  readonly extension?: ProjectExtension | null;
  /** 空会话下方的建议；不给时用项目会话的默认建议。 */
  readonly draftPrompts?: readonly DraftPrompt[];
  /** 接在第一条消息前面的内容。 */
  readonly lead?: React.ReactNode;
  /** 接在最后一条消息后面的内容。 */
  readonly tail?: React.ReactNode;
  /** 按时间插在对话中间的内容。 */
  readonly inserts?: readonly ConversationInsert[];
  /** 附给 Agent 的说明不显示，说了话就回到最下面。 */
  readonly isPlain?: boolean;
  /** 会话不在用户的项目里时，文件从哪些项目找、用哪个项目打开。 */
  readonly files?: ConversationFiles;
  /** 草稿归在谁名下；不给时跟着会话。 */
  readonly draftOwner?: string;
  /** 输入框平时的提示文字。 */
  readonly placeholder?: string;
  /** 输入框上沿的装饰；不给时是项目会话的小狐狸，null 不显示。 */
  readonly composerDecoration?: React.ReactNode;
  /** 每次询问时，这里和平常的会话有什么不同。 */
  readonly approvalNote?: string;
}

/** 主会话视图（项目会话页用的就是它）。 */
export function createConversationPage({
  skills,
  gitReview,
  extension,
  documentView,
  costume,
  watchActivity,
  openDiagnostics,
  openArchiveSettings,
  workbench,
}: ProjectPageDeps) {
  return function SessionPage({
    projectResume,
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
  }: ConversationPageProps) {
    const { candidates, resolveSlashSkills } = useStore(skills);
    const git = useStore(gitReview);
    const { worn } = useStore(costume);
    const sharedExtension = useStore(extension, (state) => state.view);
    const projectExtension =
      override === undefined ? sharedExtension : (override ?? undefined);
    const documents = useStore(documentView, (state) => state.view);
    const { open: openDiffAnnotation, review: diffReview } = useDiffAnnotationReview(git.annotationView);
    const resolvers = useSyncExternalStore(
      (listener) => workbench.subscribe(listener),
      () => workbench.getSnapshot().pathResolvers,
    );
    const links = useMemo(
      () =>
        ({
          fileReferences: documents?.fileReferences,
          showToast: workbench.showToast,
          assetUrl: documents?.assetUrl,
          project: files?.projects[0],
          openAnnotation: (annotation, draft) => {
            files?.show(annotation.project);
            return annotation.diff
              ? openDiffAnnotation(annotation)
              : documents?.openAnnotation(annotation, draft);
          },
          openPath: files
            ? (_project, path, ...rest) =>
                workbench.openPath(files.projectFor(path), path, ...rest)
            : workbench.openPath,
          canOpenUrl: (path: string) =>
            workbench.canOpen({ kind: "url", path }),
          createReferenceInspector: resolvers.length
            ? workbench.createReferenceInspector
            : undefined,
        }) satisfies NonNullable<
          React.ContextType<typeof ConversationDocumentContext>
        >,
      [openDiffAnnotation, documents, resolvers, files],
    );
    return (
      <ConversationDocumentContext.Provider value={links}>
        <SessionView
          projectResume={projectResume}
          fileCandidates={documents?.fileCandidates}
          ownsFindShortcut={documents?.ownsFindShortcut}
          skillCandidates={candidates}
          resolveSlashSkills={resolveSlashSkills}
          queryGit={git.query}
          openGitReview={git.open}
          watchActivity={watchActivity}
          extension={projectExtension}
          openDiagnostics={openDiagnostics}
          openArchiveSettings={openArchiveSettings}
          draftPrompts={draftPrompts}
          lead={lead}
          tail={tail}
          inserts={inserts}
          isPlain={isPlain}
          fileProjects={files?.projects}
          draftOwner={draftOwner}
          placeholder={placeholder}
          composerDecoration={composerDecoration}
          costume={worn}
          approvalNote={approvalNote}
        />
        {diffReview}
      </ConversationDocumentContext.Provider>
    );
  };
}

export function createProjectPages(
  deps: ProjectPageDeps,
): readonly WorkbenchContributions["pages"][] {
  const { extension, openArchiveSettings } = deps;
  const ConversationPage = createConversationPage(deps);
  function SessionPage() {
    const projectResume = useRef<ProjectResume | null>(null);
    const isPrivate = useWorkspaceValue((state) => isPrivateWorkspace(state, state.activePath));
    // 私有工作区由插件自己的会话页显示，项目页只保留归还时的阅读位置。
    return isPrivate ? null : <ConversationPage projectResume={projectResume} />;
  }
  function OverviewPage({ project }: ProjectViewProps) {
    const ExtensionOverview = useStore(extension, (state) => state.view?.Overview);
    return (
      <div className="relative h-full overflow-y-auto p-3">
        <ArchiveNotice openSettings={openArchiveSettings} />
        <ProjectOverview path={project} ExtensionOverview={ExtensionOverview} />
      </div>
    );
  }
  return [
    { id: projectOverviewPageId, default: true, View: OverviewPage },
    { id: projectConversationPageId, fullView: true, View: SessionPage },
  ];
}

export const projectOverlay: WorkbenchContributions["overlays"] = {
  id: "project-dialogs",
  scope: "workspace",
  View: ProjectDialogs,
};

export function ProjectExitDetails({ activity }: { readonly activity: ProjectSessions["activity"] }) {
  const pending = useRegisteredSnapshot(activity, (value) =>
    Object.values(value?.entries ?? {}).reduce((total, entry) => total + entry.pending, 0),
  );
  return pending > 0 ? <>与 {pending} 项挂起的审批/提问</> : null;
}

export function createProjectSidebar(project: ProjectService) {
  return function ProjectSidebar() {
    return <ProjectTree project={project} />;
  };
}
