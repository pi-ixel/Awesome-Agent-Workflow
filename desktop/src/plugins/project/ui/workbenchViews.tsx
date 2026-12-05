import type { WorkbenchService } from "../../workbench/service.ts";
import { useApprovalValue } from "./bindings/conversationView.ts";
import { useMemo, useSyncExternalStore } from "react";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type {
  ProjectViewProps,
  WorkbenchContributions,
} from "../../workbench/types.ts";
import type { ProjectService, ProjectSessions, ProjectWorkspace } from "../service.ts";
import type { SkillsService } from "../../skills/service.ts";
import type { GitService } from "../../git/service.ts";
import type { GitReviewNavigation } from "../../git/types.ts";
import type { ProjectExtension } from "./extension.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { useStore } from "zustand";
import { ElicitationModal } from "../interactions/ui/ElicitationModal.tsx";
import { ApprovalModal } from "../interactions/ui/ApprovalModal.tsx";
import { SessionView } from "../conversation/ui/SessionView.tsx";
import { ConversationDocumentContext, type ConversationDocumentView } from "../conversation/ui/documentView.ts";
import { ArchiveNotice } from "./ArchiveNotice.tsx";
import ProjectOverview from "./ProjectOverview.tsx";
import { ProjectTree } from "./ProjectTree.tsx";
import {
  projectConversationPageId,
  projectOverviewPageId,
} from "../workspace/pageIds.ts";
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

export function createProjectPages({
  skills,
  gitReview,
  extension,
  documentView,
  watchActivity,
  openDiagnostics,
  openArchiveSettings,
  workbench,
}: {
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
  readonly watchActivity: ProjectWorkspace["subscribeWorkspaceActivity"];
  readonly openDiagnostics: () => void;
  readonly openArchiveSettings: () => void;
  readonly workbench: WorkbenchService;
}): readonly WorkbenchContributions["pages"][] {
  function OverviewPage({ project }: ProjectViewProps) {
    const ExtensionOverview = useStore(extension, (state) => state.view?.Overview);
    return (
      <div className="relative h-full overflow-y-auto p-3">
        <ArchiveNotice openSettings={openArchiveSettings} />
        <ProjectOverview path={project} ExtensionOverview={ExtensionOverview} />
      </div>
    );
  }
  function SessionPage() {
    const { candidates, resolveSlashSkills } = useStore(skills);
    const git = useStore(gitReview);
    const projectExtension = useStore(extension, (state) => state.view);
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
          openAnnotation: (annotation, draft) =>
            annotation.diff
            ? openDiffAnnotation(annotation)
              : documents?.openAnnotation(annotation, draft),
          openPath: workbench.openPath,
          canOpenUrl: (path: string) =>
            workbench.canOpen({ kind: "url", path }),
          createReferenceInspector: resolvers.length
            ? workbench.createReferenceInspector
            : undefined,
        }) satisfies NonNullable<
          React.ContextType<typeof ConversationDocumentContext>
        >,
      [openDiffAnnotation, documents, resolvers, workbench],
    );
    return (
      <ConversationDocumentContext.Provider value={links}>
        <SessionView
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
        />
        {diffReview}
      </ConversationDocumentContext.Provider>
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
