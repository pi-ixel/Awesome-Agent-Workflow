import { useLayoutEffect, useState } from "react";
import { gitAssistant } from "../repository/assist.ts";
import type { Context } from "cordis";
import { createStore } from "zustand";
import type {
  PanelTab,
  WorkbenchContributions,
} from "../../workbench/types.ts";
import { useRegisteredSnapshot } from "../../../shared/state/useRegisteredSnapshot.ts";
import type {
  ProjectService,
  ProjectAnnotationEditor,
  ProjectWorkspace,
} from "../../project/service.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import type { GitService } from "../service.ts";
import { GitDiffView } from "./GitDiffView.tsx";
import { GitPanel } from "./GitPanel.tsx";
import {
  changeKey,
  createGitRevealCursor,
  reviewModel,
} from "../review/review.ts";
import {
  pathKey,
  pathName,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import { FileDiffIcon, FileSearchIcon } from "../../../shared/ui/icons.tsx";
import activeCodeReviewIcon from "../../../shared/assets/activity-rail/code-review.webp";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { readDiffReference } from "../review/diffReference.ts";
import {
  createGitReviewNavigation,
  type GitReviewReveal,
} from "./reviewNavigation.ts";
import {
  ToolProjectSelector,
  useToolProject,
  type ToolProjectSource,
} from "../../../shared/ui/ToolProjectSelector.tsx";
import { GitReviewDiff } from "./GitReviewDiff.tsx";
import { gitAnnotationRevision } from "../review/annotationRevision.ts";
import type { GitReviewNavigation } from "../types.ts";
import { includesDiffLine } from "../../../shared/annotations/diffSelection.ts";
import {
  CodeReviewSidebar,
  CodeReviewWorkArea,
  type CodeReviewProjectBinding,
  type CodeReviewSelection,
} from "./CodeReview.tsx";

/** Diff tabs from existing layouts remain readable after review moved into its own panel. */
function readDiffTab(tab: PanelTab | undefined) {
  return tab?.kind === "diff" && tab.data
    ? readDiffReference(tab.data)
    : undefined;
}

export function gitPanels(
  git: GitService,
  activity?: ReadonlySnapshot<{
    readonly sessions?: ProjectService["sessions"];
    readonly assist?: ReturnType<typeof gitAssistant>;
    readonly busy?: (path: string) => boolean;
    readonly watch?: ProjectWorkspace["subscribeWorkspaceActivity"];
    readonly scope?: ToolProjectSource;
    readonly annotationEditor?: ProjectAnnotationEditor;
  }>,
  requests?: ReadonlySnapshot<Readonly<Record<string, GitReviewReveal>>>,
  notify?: (
    message: string,
    error: boolean,
    recovery?: { label: string; run: () => void },
  ) => void,
  locate?:(project:string,path:string,line:number)=>void,
): readonly WorkbenchContributions["panels"][] {
  const reveal = createGitRevealCursor();
  return [
    {
      id: "git",
      keepMounted: "while-open",
      launcher: {
        label: "Git",
        description: "审查工作区更改",
        Icon: FileDiffIcon,
        searchHint: "git diff 审查 变更 分支",
        hideWhenOpen: true,
        order: 10,
      },
      key: ({ project }) => project,
      View: function GitReviewPanel({ project, visible }) {
        const watchActivity = useRegisteredSnapshot(
          activity,
          (state) => state?.watch,
        );
        const scope = useRegisteredSnapshot(activity, (state) => state?.scope);
        const editor = useRegisteredSnapshot(
          activity,
          (state) => state?.annotationEditor,
        );
        const sessions = useRegisteredSnapshot(
          activity,
          (state) => state?.sessions,
        );
        const assist = useRegisteredSnapshot(
          activity,
          (state) => state?.assist,
        );
        const busy = useRegisteredSnapshot(activity, (state) => state?.busy);
        const selection = useToolProject(project, scope);
        const [tree, showTree] = useState<string>();
        const target = tree ?? selection.project ?? project;
        const paths = tree && !selection.projects.includes(tree) ? [...selection.projects,tree] : selection.projects;
        const pending = useRegisteredSnapshot(requests, (state) => state?.[pathKey(project)]);
        const [request, setRequest] = useState<GitReviewReveal>();
        const select = selection.select;
        const primary = projectFolderPath(project);
        useLayoutEffect(() => {
          if (!pending || !visible || (pending.take && !pending.take())) return;
          select(primary);
          showTree(pending.worktree);
          setRequest(pending);
        }, [pending, visible, select, primary]);
        function selectDirectory(next: string) {
          setRequest(undefined);
          showTree(undefined);
          select(next);
        }
        return (
          <GitPanel
            key={target}
            visible={visible}
            project={target}
            viewChanges={(path) => {
              setRequest(undefined);
              showTree(path);
            }}
            sessions={sessions}
            assist={assist}
            busy={busy}
            notify={notify}
            git={git}
            reveal={reveal}
            revealRequest={request}
            annotations={!tree && editor ? { project, editor } : undefined}
            watchActivity={
              watchActivity &&
              ((_, listener) => watchActivity(tree ?? project, listener))
            }
            directories={{
              paths,
              select: selectDirectory,
              query: git.query,
            }}
            projectSelector={
              paths.length > 1 ? (
                <ToolProjectSelector
                  label="Git 项目"
                  paths={paths}
                  value={target}
                  onChange={selectDirectory}
                />
              ) : undefined
            }
          />
        );
      },
    },
    {
      id: "diff",
      present(tab) {
        const entry = readDiffTab(tab);
        if (!entry) return undefined;
        const { path, change } = entry;
        const sourceLabel = change.source === "staged" ? "已暂存" : "工作区";
        return {
          title: pathName(path),
          tooltip: `${sourceLabel} · ${path}`,
          searchHint: `${change.path} ${sourceLabel}`,
          typeLabel: "Diff",
          badge: "Diff",
          icon: change.path ? (
            <FileDisplayIcon
              name={resolveIconName(change.path)}
              className="shrink-0"
            />
          ) : (
            <FileDiffIcon className="ui-icon-14 shrink-0" />
          ),
        };
      },
      View: function GitPatchPanel({ project, tab, openPath }) {
        const watchActivity = useRegisteredSnapshot(
          activity,
          (state) => state?.watch,
        );
        const entry = readDiffTab(tab);
        return (
          entry && (
            <GitDiffView
              project={project}
              gitService={git}
              repoRoot={entry.repoRoot}
              change={entry.change}
              onFile={openPath}
              onLine={locate ? (path,line)=>locate(project,path,line):undefined}
              watchActivity={watchActivity}
            />
          )
        );
      },
    },
  ];
}

export const name = "git-workbench";
export const inject = ["git", "workbench", "agents", "agentRuntime", "host"];

export function apply(ctx: Context): void {
  const { git, workbench } = ctx;
  const review = createGitReviewNavigation(workbench);
  ctx.effect(() => () => review.dispose(), "git:review-navigation");
  const activity = createStore<
    CodeReviewProjectBinding & {
      readonly assist?: ReturnType<typeof gitAssistant>;
      sessions?: ProjectService["sessions"];
      busy?: (path: string) => boolean;
    }
  >(() => ({}));
  const selection = createStore<CodeReviewSelection>(() => ({ kind: "idle" }));
  ctx.effect(() => {
    const binding = ctx.inject(["account"], function reviewAccount(scoped) {
      const { state } = scoped.account;
      scoped.effect(() => {
        const sync = () => {
          const accountId = state.getState().currentUser?.id;
          if (activity.getState().accountId === accountId) return;
          git.githubReview?.resetInbox();
          selection.setState({ kind: "idle" }, true);
          activity.setState({ accountId });
        };
        const unsubscribe = state.subscribe(sync);
        sync();
        return () => {
          unsubscribe();
          git.githubReview?.resetInbox();
          selection.setState({ kind: "idle" }, true);
          activity.setState({ accountId: undefined });
        };
      });
    });
    return () => binding.dispose();
  }, "git:review-account");
  const annotationView: NonNullable<
    GitReviewNavigation["annotationView"]
  > = async (annotation) => {
    const anchor = annotation.diff;
    if (anchor?.kind !== "git") return null;
    const { scope, annotationEditor } = activity.getState();
    if (!scope) return null;
    const related =
      scope.getState().projectFolders?.[pathKey(annotation.project)]
        ?.relatedPaths ?? [];
    if (
      ![projectFolderPath(annotation.project), ...related].some(
        (root) => pathKey(root) === pathKey(anchor.target),
      )
    )
      return null;
    const snapshot = await git.status(anchor.target);
    if (
      !snapshot.repoRoot ||
      pathKey(snapshot.repoRoot) !== pathKey(anchor.root)
    )
      return null;
    const change = snapshot.changes.find(
      (item) => item.path === anchor.file && changeKey(item) === anchor.change,
    );
    if (!change) return null;
    const diff = await git.diff(anchor.target, change);
    if (
      (await gitAnnotationRevision(change, diff)) !== annotation.revision ||
      scope !== activity.getState().scope
    )
      return null;
    const model = reviewModel(diff);
    if (
      !model.rows.some((row) =>
        includesDiffLine(
          anchor,
          anchor.side,
          anchor.side === "old" ? row.old : row.next,
        ),
      )
    )
      return null;
    return (
      <GitReviewDiff
        model={model}
        location={anchor}
        annotations={
          annotationEditor
            ? {
                editor: annotationEditor,
                project: annotation.project,
                origin: anchor,
                oldPath: change.oldPath ?? undefined,
                revision: () => Promise.resolve(annotation.revision),
              }
            : undefined
        }
      />
    );
  };
  ctx.provide("gitUi", { ...review.navigation, annotationView });
  function gitWorkspaceActivity(scoped: Context) {
    const { subscribeWorkspaceActivity } = scoped.project.projects;
    scoped.effect(() =>
      workbench.register("sidebar", {
        id: "code-review",
        label: "代码审查",
        order: 40,
        Icon: FileSearchIcon,
        activeIconSrc: activeCodeReviewIcon,
        keepMounted: true,
        View: ({ project }) => (
          <CodeReviewSidebar
            project={project}
            selection={selection}
            git={git}
            binding={activity}
          />
        ),
        WorkArea: ({ project }) => (
          <CodeReviewWorkArea
            project={project}
            git={git}
            workbench={workbench}
            selection={selection}
            binding={activity}
          />
        ),
      }),
    );
    scoped.effect(() => {
      activity.setState({
        sessions: scoped.project.sessions,
        assist: gitAssistant(
          scoped,
          () => scoped.project.projects.workspace.getState().toolPaths,
        ),
        busy: (path) =>
          scoped.project.sessions.busySessionIds(undefined, path).size > 0,
        watch: subscribeWorkspaceActivity,
        scope: scoped.project.projects.workspace,
        annotationEditor: scoped.project.drafts.annotationEditor,
      });
      return () =>
        activity.setState({ accountId: activity.getState().accountId }, true);
    });
  }
  ctx.effect(() => {
    const binding = ctx.inject(["project"], gitWorkspaceActivity);
    return () => binding.dispose();
  }, "git:workspace-activity");
  for (const panel of gitPanels(
    git,
    activity,
    review.requests,
    (message, error, action) =>
      workbench.showToast(
        error
          ? {
              message: message.includes("结果未知")
                ? "Git 操作结果待核对"
                : "Git 操作失败",
              variant: "danger",
              details: message,
              action,
              durationMs: 8000,
            }
          : { message, variant: "ok" },
      ),
  (project,path,line)=>{
 const grant=ctx.host.files.navigationScope?.getSnapshot();
 if(!grant||pathKey(projectFolderPath(project))!==pathKey(grant.root))return;
 void grant.location(path).then(target=>{if(target&&grant.current())void workbench.openPath(project,target,line,grant.current)});
 },
 ))
    ctx.effect(() => workbench.register("panels", panel));
}
