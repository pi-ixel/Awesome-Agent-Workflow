import { fileActions } from "./fileActions.ts";
import {useNavigationOnce} from "../../../shared/state/navigationOnce.ts";
import type { Context } from "cordis";
import { useCallback, useEffect, useSyncExternalStore, type ComponentProps } from "react";
import { createStore, useStore } from "zustand";
import type { WorkbenchContributions } from "../../workbench/types.ts";
import type { WorkbenchService } from "../../workbench/service.ts";
import type { GitService } from "../../git/service.ts";
import type { ProjectAnnotationEditor, ProjectWorkspace } from "../../project/service.ts";
import type { ReadonlySnapshot } from "../../../shared/state/readonlySnapshot.ts";
import { insidePath, isRemoteProjectPath, pathKey, projectFolderPath } from "../../../shared/panelPaths.ts";
import { FileIcon, FolderGlyph } from "../../../shared/ui/icons.tsx";
import {
  useToolProject,
  type ToolProjectSource,
} from "../../../shared/ui/ToolProjectSelector.tsx";
import type { DocumentNavigation, DocumentsService } from "../service.ts";
import { FilePreview,type BlameReader } from "./FilePreview.tsx";
import { FileTree } from "./FileTree.tsx";
import { MarkdownDocumentDialogs } from "./MarkdownDocumentDialogs.tsx";
import { DocumentAnnotationContext } from "./annotationView.ts";
import { documentTab, presentDocumentTab, readDocumentTab } from "./documentTabs.tsx";

type GitTools={blame?:BlameReader;read?:GitService["status"];history?:(root:string,path:string,blame?:boolean,hash?:string,fileAction?:"head"|"branch"|"commit"|"discard")=>void};
type GitReader=ReadonlySnapshot<GitTools>;
type DocumentProjectView = {
  readonly annotations?: ProjectAnnotationEditor;
  readonly watchActivity?: ProjectWorkspace["subscribeWorkspaceActivity"];
  readonly scope?: ToolProjectSource;
};
const noSubscription = () => () => {};
const noView = () => undefined;
const fileTreeId = "files";

export function registerDocumentPaths(workbench: WorkbenchService, documents: Pick<DocumentsService, "stat" | "openInFileManager">,
  projectRoots?: (project: string) => readonly string[] | undefined) {
  const pending = new Map<string, ReturnType<DocumentsService["stat"]>>();
  const releaseInspector = workbench.register("pathInspectors", {
    id: "filesystem",
    async inspect(path) {
      let request = pending.get(path);
      if (!request) {
        request = documents.stat(path).finally(() => pending.delete(path));
        pending.set(path, request);
      }
      const entry = await request;
      return { kind: entry.directory ? "directory" : "file", path: entry.path };
    },
  });
  const releaseSystem = workbench.register("pathResolvers", {
    id: "documents-system",
    label: "使用系统默认应用打开",
    supports: (target) => target.kind === "file" && !isRemoteProjectPath(target.path) &&
      /\.(?:docx|xlsx|pptx|pdf)$/i.test(target.path),
    resolve: (target) => documents.openInFileManager(target.path, "open-document"),
  });
  const releaseSource = workbench.register("pathResolvers", {
    id: "documents-html-source",
    label: "查看源码",
    Icon: FileIcon,
    supports: (target) => target.kind === "file" && /\.html$/i.test(target.path),
    resolve: (target, _project, line) => documentTab(target.path, false, line),
  });
  const releaseResolver = workbench.register("pathResolvers", {
    id: "documents",
    label: "文件预览与文件树",
    supports: (target) => target.kind === "directory" || (target.kind === "file" &&
      !/\.(?:html|pdf|docx?|xlsx?|xlsm|pptx?|mp4|mp3|wav|zip|exe)$/i.test(target.path)),
    resolve(target, project, line) {
      if (target.kind === "directory") {
        const root = [projectFolderPath(project), ...(projectRoots?.(project) ?? [])]
          .filter((candidate) => insidePath(candidate, target.path))
          .sort((a, b) => b.length - a.length)[0];
        if (root) return { id: fileTreeId, kind: fileTreeId, data: { root, directory: target.path } };
      }
      return documentTab(target.path, target.kind === "directory", line);
    },
  });
  return () => { releaseResolver(); releaseSystem(); releaseSource(); releaseInspector(); };
}

export function documentPanels(
  documents: DocumentsService,
  { panels, openPath, appearance, navigation }: Pick<
    WorkbenchService,
    "panels" | "openPath" | "appearance" | "navigation"
  >,
  git?: GitReader,
  projectView?: ReadonlySnapshot<DocumentProjectView>,
): readonly WorkbenchContributions["panels"][] {
  function WorkbenchFileTree(props: ComponentProps<typeof FileTree>) {
    const { fileTreePosition } = useSyncExternalStore(
      appearance.subscribe,
      appearance.getSnapshot,
    );
    const view = useSyncExternalStore(
      projectView?.subscribe ?? noSubscription,
      projectView?.getState ?? noView,
    );
    const selection = useToolProject(
      props.root,
      props.ownerProject ? undefined : view?.scope,
    );
    const owner = props.ownerProject ?? props.root;
    const openUrl = useCallback(async (url: string) => { await openPath(owner, url); }, [owner]);
    const select = selection.select;
    useEffect(() => {
      const root = props.revealDirectory?.data?.root;
      if (typeof root === "string") select(root);
    }, [props.revealDirectory, select]);
    const root = selection.project ?? props.root;
    const watchActivity = view?.watchActivity;
    const latestFileTabPath = useStore(panels, (state) => {
      const tabs =
        state.projects[pathKey(props.ownerProject ?? props.root)]?.tabs;
      if (!tabs) return undefined;
      for (let index = tabs.length - 1; index >= 0; index -= 1) {
        const entry = readDocumentTab(tabs[index], "file");
        if (entry && insidePath(root, entry.path)) return entry.path;
      }
      return undefined;
    });
    const gitStatus = useSyncExternalStore(
      git?.subscribe ?? noSubscription,
      git?.getState ?? noView,
    );
    return (
      <DocumentAnnotationContext.Provider value={view?.annotations}>
        <FileTree
          {...props}
          root={root}
          ownerProject={props.ownerProject ?? props.root}
          projectSelection={{
            paths: selection.projects,
            onSelect: selection.select,
          }}
          latestFileTabPath={latestFileTabPath}
          readBlame={gitStatus?.blame} readGitStatus={gitStatus?.read} openGitHistory={gitStatus?.history}
          watchActivity={watchActivity && ((_, listener) => watchActivity(props.ownerProject ?? props.root, listener))}
          navigate={(path, line, preview, anchor) => openPath(props.ownerProject ?? props.root, path, line, undefined, {
            anchor,
            present(tab) {
              const file = readDocumentTab(tab, "file");
              if (!file || !insidePath(root, file.path)) return false;
              preview(file.path, file.line);
              return true;
            },
          })}
          openExternal={openUrl}
          treePosition={fileTreePosition}
          onOpenTreeSettings={() =>
            navigation.getState().openFileTreeSettings(() => documents.isActive())
          }
        />
      </DocumentAnnotationContext.Provider>
    );
  }
  function WorkbenchFilePreview(props: ComponentProps<typeof FilePreview>) {
    const view = useSyncExternalStore(
      projectView?.subscribe ?? noSubscription,
      projectView?.getState ?? noView,
    );
    const tools=useSyncExternalStore(git?.subscribe??noSubscription,git?.getState??noView);
    const openUrl = useCallback(async (url: string) => { await openPath(props.project, url); }, [props.project]);
    return (
      <DocumentAnnotationContext.Provider value={view?.annotations}>
        <FilePreview {...props} readBlame={tools?.blame} openGitHistory={!isRemoteProjectPath(props.path)&&insidePath(props.project,props.path)?tools?.history:undefined} openExternal={openUrl} />
      </DocumentAnnotationContext.Provider>
    );
  }
  return [
    {
      id: fileTreeId,
      launcher: {
        label: "文件",
        description: "从目录中选择一个文件",
        Icon: FolderGlyph,
        order: -10,
      },
      key: ({ project }) => project,
      View: function FilesPanel({project,openPath,tab}){
        const reveal=useNavigationOnce(typeof tab?.data?.directory==="string"?tab.data:undefined)
        return <WorkbenchFileTree documents={documents} revealDirectory={reveal?tab:undefined} root={project} onOpen={entry=>openPath(entry.path)}/>
      },
    },
    {
      id: "file",
      present(tab) {
        const presentation = presentDocumentTab(tab);
        const entry = readDocumentTab(tab, "file");
        if (!presentation || !entry) return undefined;
        return {
          ...presentation,
          menuActions: (project, notify) => [
            { type: "separator" },
            ...fileActions(documents, project, { type: "file", path: entry.path, name: presentation.title }, notify),
          ],
        };
      },
      key: ({ tab }) => `${tab?.id ?? "file"}:${readDocumentTab(tab, "file")?.line ?? 0}`,
      View: function FilePanel({ project, tab, openPath }) {
        const entry = readDocumentTab(tab, "file");
        const reveal=useNavigationOnce(entry?.line?tab?.data:undefined)
        return entry && (
          <WorkbenchFilePreview
            documents={documents}
            path={entry.path}
            line={reveal?entry.line:undefined}
            project={project}
            onOpen={openPath}
          />
        );
      },
    },
    {
      id: "directory",
      present: presentDocumentTab,
      View: ({ project, tab, openPath }) => {
        const entry = readDocumentTab(tab, "directory");
        return entry && (
          <WorkbenchFileTree
            documents={documents}
            root={entry.path}
            ownerProject={project}
            external={!insidePath(project, entry.path)}
            onOpen={(entry) => openPath(entry.path)}
          />
        );
      },
    },
  ];
}

export const name = "documents-workbench";
export const inject = ["documents", "workbench"];

export function apply(ctx: Context): void {
  const { documents, workbench } = ctx;
  let active = true;
  const isActive = () => active && documents.isActive() && workbench.navigationGuard.isActive();
  const navigation: DocumentNavigation = {
    openFileTree(project, onOpened) {
      if (!isActive()) return;
      workbench.panels.getState().openTab(project, { id: fileTreeId, kind: fileTreeId }, isActive, onOpened);
    },
    openPath: (project, path, line, isCurrent) =>
      isActive()
        ? workbench.openPath(project, path, line, () => isActive() && (isCurrent?.() ?? true))
        : Promise.resolve(false),
  };
  ctx.provide("documentsUi", navigation);
  // 请求可能仍在等待读文件，不能只依靠高亮组件卸载时清理。
  ctx.effect(() => workbench.panels.subscribe(({projects}) => {
    const request = documents.annotationNavigation.getState();
    if (!request) return;
    const panel = projects[pathKey(request.annotation.project)];
    if (!panel?.open || panel.active !== fileTreeId) documents.clearAnnotation(request.nonce);
  }), "documents:annotation-navigation");
  ctx.effect(() => () => { active = false; }, "documents:workbench-navigation");
  const gitStatus = createStore<GitTools>(() => ({}));
  const projectView = createStore<DocumentProjectView>(() => ({}));
  ctx.effect(() => {
    const binding = ctx.inject(["project"], function documentProjectView(scoped) {
      const { project } = scoped;
      scoped.effect(() => {
        projectView.setState({
          annotations: project.drafts.annotationEditor,
          watchActivity: project.projects.subscribeWorkspaceActivity,
          scope: project.projects.workspace,
        });
        return () => projectView.setState({}, true);
      });
      scoped.effect(() =>
        project.projects.registerProjectClose({
          id: "documents",
          check: (path) => documents.editor.confirm(path),
          closed: (path) => documents.releaseProject(path),
        }),
      );
    });
    return () => binding.dispose();
  }, "documents:project-view");
  ctx.effect(() => {
    const binding = ctx.inject(["git"], function documentGitStatus(scoped) {
      const git = scoped.git;
      scoped.effect(() => {
        gitStatus.setState({ read: (project) => git.status(project),blame:async(root,file)=>{const read=git.query(root).inlineBlame;if(!read)throw new Error("当前项目不支持行内追溯");return read(file)} });
        return () => gitStatus.setState({ read: undefined,blame:undefined });
      });
    });
    return () => binding.dispose();
  }, "documents:git-status");
  ctx.effect(()=>{
    const binding=ctx.inject(["gitUi"],function documentHistory(scoped){
      const navigation=scoped.gitUi;
      scoped.effect(()=>{
        gitStatus.setState({history:(root,path,blame,hash,action)=>navigation.open(root,action?"branch":"history",path,blame,hash,undefined,action)});
        return ()=>gitStatus.setState({history:undefined});
      });
    });
    return ()=>binding.dispose();
  },"documents:git-history");
  ctx.effect(
    () => registerDocumentPaths(workbench, documents, (project) =>
      projectView.getState().scope?.getState().projectFolders?.[pathKey(project)]?.relatedPaths),
    "documents:workbench-paths",
  );
  ctx.effect(() => {
    if (typeof window === "undefined") return () => {};
    const confirmBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!documents.editor.unsaved().length) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmBeforeUnload);
    return () =>
      window.removeEventListener("beforeunload", confirmBeforeUnload);
  }, "documents:beforeunload");
  ctx.effect(
    () =>
      workbench.navigationGuard.register({
        pending: () => documents.editor.unsaved().length > 0,
        confirm: () => documents.editor.confirm(),
        guard: (action, path) => documents.editor.guard(action, path),
      }),
    "documents:navigation-check",
  );
  for (const panel of documentPanels(documents, workbench, gitStatus, projectView))
    ctx.effect(() => workbench.register("panels", panel));
  ctx.effect(() =>
    workbench.register("overlays", {
      id: "documents-dialogs",
      scope: "window",
      View: () => <MarkdownDocumentDialogs editor={documents.editor} />,
    }),
  );
  ctx.effect(() =>
    workbench.registerExit({
      id: "documents",
      describeWork: (reason) => reason === "idle-update" && documents.editor.unsaved().length ? "有文件尚未保存" : null,
      subscribeWork: documents.editor.state.subscribe,
      check: () => documents.editor.confirm(),
    }),
  );
}
