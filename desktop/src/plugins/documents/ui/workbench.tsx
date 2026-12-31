import { enableDocumentControls } from "../editor/workbenchBindings.ts";
import { historyTabs } from "./historyTabs.ts";
import type { CodeOpener } from "../codeNavigation/navigationHistory.ts";
import { codeOptions } from "../../../shared/codeOptions.ts";
import { readQueries,saveQueries } from "../codeNavigation/historyStorage.ts";
import { trailFor } from "../codeNavigation/navigationHistory.ts";
import { navigationPreference } from "../../../shared/navigationPreference.ts";
import {useGrant} from "../codeNavigation/useGrant.ts";
import { GlobalSearch } from "../search/GlobalSearch.tsx";
import { searchSurface, useSearchSurface } from "../search/searchSurface.ts";
import { fileActions } from "./fileActions.ts";
import {useNavigationOnce} from "../../../shared/state/navigationOnce.ts";
import type { Context } from "cordis";
import { useCallback, useEffect, useSyncExternalStore, type ComponentProps } from "react";
import { createStore, useStore } from "zustand";
import type {
  WorkbenchContributions,
  PanelClosing,
} from "../../workbench/types.ts";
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

function containingRoot(roots: readonly string[], path: string) {
  return roots
    .filter((candidate) => insidePath(candidate, path))
    .sort((a, b) => b.length - a.length)[0];
}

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
        const root = containingRoot(
          [projectFolderPath(project), ...(projectRoots?.(project) ?? [])],
          target.path,
        );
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
  function codeOpener(project:string): CodeOpener {
    return (path,line,temporary,valid,accepted) => openPath(project,path,line,valid,{
      present(tab) {
        const file=readDocumentTab(tab,"file");
        if(!file || pathKey(file.path)!==pathKey(path) || !valid())return true;
        panels.getState().openTab(project,{...tab,temporary:codeOptions.read().temp?temporary:undefined},valid,accepted);
        return true;
      },
    });
  }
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
    const request = useStore(documents.annotationNavigation);
    const annotationRoot =
      request && pathKey(request.annotation.project) === pathKey(owner)
        ? containingRoot(selection.projects, request.annotation.path)
        : undefined;
    useEffect(() => {
      if (annotationRoot) select(annotationRoot);
    }, [annotationRoot, request, select]);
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
          key={pathKey(root)}
          {...props}
          root={root}
          ownerProject={props.ownerProject ?? props.root}
          projectSelection={{
            paths: selection.projects,
            onSelect: selection.select,
          }}
          openCode={codeOpener(owner)}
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
    useSearchSurface(documents, props.project, props.contextTab);
    const view = useSyncExternalStore(
      projectView?.subscribe ?? noSubscription,
      projectView?.getState ?? noView,
    );
    const tools=useSyncExternalStore(git?.subscribe??noSubscription,git?.getState??noView);
    const openUrl = useCallback(async (url: string) => { await openPath(props.project, url); }, [props.project]);
    return (
      <DocumentAnnotationContext.Provider value={view?.annotations}>
        <FilePreview {...props} openCode={codeOpener(props.project)}
          pinTab={()=>panels.getState().pinTab?.(props.project,documentTab(props.path,false).id)} readBlame={tools?.blame} openGitHistory={!isRemoteProjectPath(props.path)&&insidePath(props.project,props.path)?tools?.history:undefined} openExternal={openUrl} />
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
        return <WorkbenchFileTree contextTab={tab?.id} documents={documents} revealDirectory={reveal?tab:undefined} root={project} onOpen={entry=>openPath(entry.path)}/>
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
            contextTab={tab?.id}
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
            contextTab={tab?.id}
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
  const history = historyTabs(documents.editor, workbench.panels);
  ctx.effect(() => history.attach());
  ctx.effect(() => enableDocumentControls(workbench, documents.editorContext));
  let active = true;
  const isActive = () => active && documents.isActive() && workbench.navigationGuard.isActive();
  const navigation: DocumentNavigation = {
    openFileTree(project, onOpened) {
      if (!isActive()) return;
      workbench.panels.getState().openTab(project, { id: fileTreeId, kind: fileTreeId }, isActive, onOpened);
    },
    openPath: (project, path, line, isCurrent, onFileOpened) => {
      const valid = () => isActive() && (isCurrent?.() ?? true);
      if (!valid()) return Promise.resolve(false);
      // 只有正式文件标签真正激活后才能交付选区，不能绕过未保存编辑保护。
      if (!onFileOpened) return workbench.openPath(project, path, line, valid);
      return workbench.openPath(project, path, line, valid, {
        present(tab) {
          const file = readDocumentTab(tab, "file");
          if (!file || pathKey(file.path) !== pathKey(path)) return false;
          workbench.panels.getState().openTab(project, tab, valid, onFileOpened);
          return true;
        },
      });
    },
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
      const workspace = project.projects.workspace;
      const currentProject = () => workbench.navigation.getState().contextPath
        ?? workspace.getState().selectedPath ?? workspace.getState().activePath;
      const shortcuts = workbench.shortcuts;
      if (shortcuts) {
        scoped.effect(() => shortcuts.enable("editor.closeTab"));
        scoped.effect(() => shortcuts.bind("editor.closeTab", event => {
          const root = currentProject();
          if (!root || !isActive()) return false;
          const panels = workbench.panels.getState();
          const panel = panels.projects[pathKey(root)];
          if (!panel?.active || !searchSurface(documents, root, panel)) return false;
          // Follow the tab strip close path, including dirty inline previews.
          if (!event.repeat) panels.closeTab(root, panel.active);
          return true;
        }));
      }
      scoped.effect(() => {
        const binding = documents.navigationScope;
        if (!binding) return () => {};
        // 切换项目或撤权时，旧临时文件留在原工作区，但不再允许被替换。
        let previousGrant=binding.getSnapshot();
        const stopTemporary=binding.subscribe(()=>{
          const prior=previousGrant;
          previousGrant=binding.getSnapshot();
          if(!prior||prior===previousGrant)return;
          const token=trailFor(prior).temporary;
          const panels=workbench.panels.getState();
          for(const [project,panel] of Object.entries(panels.projects)){
            const tab=panel.tabs.find(item=>item.temporary===token);
            if(tab)panels.pinTab?.(project,tab.id);
          }
        });
        const update = () => {
          const path = currentProject();
          if (navigationPreference.read() !== "on" || !path || isRemoteProjectPath(path)) {
            binding.select();
            return;
          }
          const folders = workspace.getState().projectFolders?.[pathKey(path)];
          const related = folders?.relatedPaths.filter(p => !isRemoteProjectPath(p)) ?? [];
          binding.select({ related, project: path, root: projectFolderPath(path) });
        };
        const detach=codeOptions.attach({
          run:binding.settings,
          queries(next){
            const grant=binding.getSnapshot();
            if(next)saveQueries(grant,next);
            return readQueries(grant);
          },
          async rebuild(){
            const grant=binding.getSnapshot();
            if(!grant?.current())throw Error("失效");
            const result=await grant.rebuild();
            if(!grant.current())throw Error("失效");
            return result;
          }
        });
        let attached = true;
        const available = async (restore: boolean) => {
          if (!(await binding.available()) || !attached) return false;
          // 只在重启恢复已启用的偏好时同步语言。关闭时打开设置只需确认功能可用。
          return !restore || codeOptions.syncEnabled(true);
        };
        const unregister=navigationPreference.register(available, (publish) => {
          const refresh = () => {
            const path = currentProject();
            const grant = binding.getSnapshot();
            publish(path && isRemoteProjectPath(path) ? "ssh" :
              path && grant?.current() && pathKey(grant.root) === pathKey(projectFolderPath(path)) ? "ready" : "unbound");
          };
          const changed = () => {
            const grant = binding.getSnapshot();
            const path = currentProject();
            const command = navigationPreference.read() === "on" && path &&
              !isRemoteProjectPath(path) && grant?.current() &&
              pathKey(grant.root) === pathKey(projectFolderPath(path)) ? grant.indexProgress : undefined;
            codeOptions.changed(command);
            refresh();
          };
          const offBinding = binding.subscribe(changed);
          const offWorkspace = workspace.subscribe(refresh);
          const offPage = workbench.navigation.subscribe(refresh);
          changed();
          return () => { offBinding(); offWorkspace(); offPage(); };
        });
        const stopPreference=navigationPreference.subscribe(update);
        const stopPage = workbench.navigation.subscribe(update);
        const stopWorkspace = workspace.subscribe(update);
        update();
        return () => { attached = false; stopPreference();detach();unregister();stopPage(); stopWorkspace(); binding.select(); stopTemporary(); };
      });
      scoped.effect(() => workbench.register("overlays", {
        id: "documents-global-search",
        scope: "window",
        View: function SearchOverlay() {
          const context = useStore(workbench.navigation, state => state.contextPath);
          const selected = useStore(workspace, state => state.selectedPath ?? state.activePath);
          const root = context ?? selected;
          const grant = useGrant(documents);
          const session = project.conversation.foreground.session;
          const sessionId = useSyncExternalStore(session.subscribe, () => session.getState().openingSessionId ? undefined : session.getState().activeSessionId);
          const summary = useSyncExternalStore(session.subscribe, () => session.getState().sessionChanges);
          const panel = useStore(workbench.panels, state => root ? state.projects[pathKey(root)] : undefined);
          const shortcutScope = useCallback(() => {
            if (!root || !isActive() || currentProject() !== root) return;
            return searchSurface(documents, root, workbench.panels.getState().projects[pathKey(root)]);
          }, [root]);
          if (!root || !documents.openFileSearch) return null;
          const owner = sessionId && project.sessions.foregroundSessionSource?.(root);
          const changes = owner && owner.sessionId === sessionId && summary?.sessionId === sessionId &&
            !session.getState().openingSessionId && pathKey(owner.cwd) === pathKey(projectFolderPath(root))
            ? summary.files.filter(f => f.status !== "deleted").map(f => f.file) : [];
          const recent = panel ? [
            ...panel.tabs.map(tab => ({tab, time: tab.id === panel.active ? Infinity : tab.openedAt ?? 0})),
            ...(panel.recentlyClosed ?? []).map(({tab,closedAt})=>({tab,time:closedAt})),
          ].sort((a,b)=>b.time-a.time).flatMap(({tab})=>readDocumentTab(tab,"file")?.path ?? []) : [];
          return <DocumentAnnotationContext.Provider value={project.drafts.annotationEditor}><GlobalSearch key={JSON.stringify([root,grant?.id])} root={root}
            shortcutScope={shortcutScope}
            current={() => isActive() && currentProject() === root}
            recentFiles={recent} changedFiles={changes} documents={documents} navigation={navigation} /></DocumentAnnotationContext.Provider>;
        },
      }));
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
          closed: (path) => {
            if (currentProject() === path) documents.navigationScope?.select();
            history.close(path);
            documents.releaseProject(path);
          },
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
  const closingPaths = (closing: PanelClosing) => {
    if (!documents.editor.unsaved().length) return [];
    const viewed = (tab: PanelClosing["tabs"][number]) => {
      const file = readDocumentTab(tab, "file");
      if (file) return [file.path];
      if (tab.kind !== fileTreeId && tab.kind !== "directory") return [];
      return Object.entries(tab.locations ?? {})
        .filter(([name]) => name.startsWith("preview/"))
        .map(([, file]) => file);
    };
    const paths = closing.tabs.flatMap(viewed);
    if (!paths.length) return [];
    const kept = new Set(closing.remaining.flatMap(viewed).map(pathKey));
    return paths.filter((file) => !kept.has(pathKey(file)));
  };
  ctx.effect(
    () =>
      workbench.navigationGuard.register({
        hasUnsaved(read) {
          const dirty = documents.editor.unsaved();
          if (!dirty.length) return false;
          const { project, tabs } = read();
          const paths = new Set(
            closingPaths({ project, tabs, remaining: [] }).map(pathKey),
          );
          return dirty.some((doc) => paths.has(pathKey(doc.path)));
        },
        pending: () => documents.editor.state.getState().confirmation,
        confirm: (closing) =>
          documents.editor.confirm(undefined, closing && closingPaths(closing)),
        guard: (action, path, closing) => {
          const { editor } = documents;
          if (path !== undefined) return editor.guard(action, path);
          if (editor.state.getState().confirmation) return false;
          // Navigation unmounts views but retains dirty buffers. Only a removed tab
          // transfers responsibility for its unsaved contents to the close dialog.
          if (!closing) return true;
          const paths = closingPaths(closing);
          return !paths.length || editor.guard(action, undefined, paths);
        },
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
