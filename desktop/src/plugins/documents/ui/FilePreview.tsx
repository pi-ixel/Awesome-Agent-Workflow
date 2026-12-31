import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import { webviewStorage } from "../../host/service.ts";
import { IndexIndicator } from "./IndexIndicator.tsx";
import { ArrowLeftIcon, ArrowRightIcon, FileTreeIcon } from "../../../shared/ui/icons.tsx";
import { codeOptions, isMapperXml } from "../../../shared/codeOptions.ts";
import { pendingCodeVisit } from "../search/textLocation.ts";
import {useOutline} from "../codeNavigation/useOutline.tsx";
import type {CandidatePage} from "../../host/types.ts";
import { FileStructure } from "../codeNavigation/FileStructure.tsx";
import { RouteCommand, useRouteMarkers } from "../codeNavigation/useRouteMarkers.tsx";
import { useGrant } from "../codeNavigation/useGrant.ts";
import { WindowPreview } from "./WindowPreview.tsx";
import { completeNavigationText, navigationRead, editableSource, preferSegments, utf8Bytes, sourceContents, inspect, imagePath, type WindowInfo } from "../files/textWindow.ts";
import { MarkdownImageFallback } from "../../../shared/ui/markdown/MarkdownImage.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { UiIcon } from "../../../shared/ui/UiIcon.tsx";
import { Breadcrumb } from "../../../shared/ui/Breadcrumb.tsx";
import { ActionButton } from "../../../shared/ui/controls.tsx";
import type { FilePreview as Preview } from "../../host/types.ts";
import { describeUnknownError } from "../../../shared/errors.ts";
import {
  MarkdownSourceEditor,
  type MarkdownEditorApi,
} from "./MarkdownSourceEditor.tsx";
import { isRemoteProjectPath } from "../../../shared/panelPaths.ts";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import { useEditorIntelligence } from "../editor/intelligenceHost.ts";
import { MarkdownConflictActions } from "./MarkdownDocumentDialogs.tsx";
import { useStore } from "zustand";
import type { DocumentsService } from "../service.ts";
import { markdownDirty, markdownUnsaved } from "../editor/editor.ts";
import { FileDocumentTools } from "./FileDocumentTools.tsx";
/**
 * 右栏文件预览（ZCode PreviewPane 的 desktop 移植，独立外壳形态）：
 *
 * - aside h-full：头部 h-10（bg-surface/30 + border-b）= 面包屑 + 更多菜单 +
 *   编辑器打开按钮；面包屑横向滚动、左右渐隐 mask 按滚动位置切换、首次打开
 *   自动滚到最右露出文件名；独占形态头部内联，文件树内联形态经 headerPortalTo
 *   把同一头部 portal 到面板级全宽行（ZCode FileManagerPane headerContainer）；
 * - Markdown/SVG 在标题栏切换预览和源码，窄面板把选项收进更多菜单。
 * - 更多菜单：「自动换行」（仅纯代码或 md/svg 源码模式出现）、
 *   复制绝对/相对路径；
 * - 内容路由：图片居中、SVG 双模式、markdown 双模式（本地图片回源）、
 *   mermaid 走 MermaidBlock、代码（hljs + sticky 行号 + 行锚点聚焦）；
 * - 错误文案把消息里的绝对路径脱敏成文件名；文件缺失用弱色、其余用
 *   destructive 色（ZCode getPreviewPaneErrorTextClass 规则）。
 */
import {
  useCallback,
  useContext,
  useId,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore, useState,
} from "react";
import { createPortal } from "react-dom";
import type { Peek } from "../codeNavigation/useCodeNavigation.ts";
import type { CodeOpener } from "../codeNavigation/navigationHistory.ts";
import { SearchContext } from "../search/SearchContext.tsx";
import type { EditorView } from "@codemirror/view";
import { contextBindings } from "../editor/chatContext.ts";
import { formatMenu } from "./editorAssistance.ts";
import { useFileProblems } from "./fileProblems.tsx";
import { SourceEditor } from "./SourceEditor.tsx";
import { CopyIcon, EllipsisIcon, WrapTextIcon } from "../../../shared/ui/icons.tsx";
import { ContextMenu, type ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import { MermaidBlock } from "../../../shared/ui/markdown/MermaidBlock.tsx";
import { FileMarkdownPreview } from "./FileMarkdownPreview.tsx";
import { replaceTaskMarker } from "../../../shared/ui/markdown/readingMarkup.ts";
import { MarkdownAppearance } from "../../../shared/ui/markdown/theme.ts";
import { LocationButton, NavigationPopup } from "../codeNavigation/NavigationPopup.tsx";
import { definitionReason } from "../codeNavigation/candidateWindow.ts";
import { typeDefinitionMenu } from "./javaDefinition.ts";
import { useCodeNavigation } from "../codeNavigation/useCodeNavigation.ts";
import { useFeedback } from "../../../shared/ui/feedback.ts";
import {
  projectFolderPath,
  insidePath,
  normalizePath,
  pathKey,
  parentPath,
  pathName,
  resolveFileReference,
} from "../../../shared/panelPaths.ts";
import { formatCopyablePath } from "../../../shared/workspaceText.ts";
import { FileDisplayIcon } from "../../../shared/ui/file-icons/fileDisplay.tsx";
import { resolveIconName } from "../../../shared/ui/file-icons/fileDisplayHelpers.ts";
import { SegmentedControl } from "../../../shared/ui/controls/SegmentedControl.tsx";
import { copyTextToClipboard } from "./file-tree/helpers.ts";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";

const fileViewOptions = [
  { value: "preview", label: "预览" },
  { value: "code", label: "源码" },
] as const;
const MIN_FILE_VIEW_HEADER_WIDTH = 360;

/** 错误消息里的绝对路径脱敏成文件名（ZCode getPreviewPaneSafeErrorMessage）。 */
function getSafeErrorMessage(message: string, sourcePath: string): string {
  if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath)) return message;
  const leaf = pathName(sourcePath);
  const variants = new Set([
    sourcePath,
    sourcePath.replaceAll("\\", "/"),
    sourcePath.replaceAll("/", "\\"),
  ]);
  let safe = message;
  for (const variant of variants) {
    if (variant !== leaf) safe = safe.split(variant).join(leaf);
  }
  return safe;
}

/** 文件缺失（ENOENT）错误用弱色呈现（ZCode isPreviewPaneMissingFileError）。 */
function isMissingFileError(message: string): boolean {
  return (
    /\bENOENT\b/i.test(message) ||
    /no such file or directory/i.test(message) ||
    /文件不存在/.test(message)
  );
}

interface BreadcrumbSegment {
  label: string;
  path: string;
}

interface Breadcrumb {
  rootLabel: string;
  rootPath: string;
  parentSegments: BreadcrumbSegment[];
  file: { label: string; iconName: string };
}

function buildBreadcrumb(path: string, project: string): Breadcrumb {
  const normalized = normalizePath(path);
  const rootPath = insidePath(project, path) ? project : parentPath(path);
  const rootLabel = pathName(rootPath) || rootPath || normalized;
  const normalizedRoot = normalizePath(rootPath).replace(/\/+$/, "");
  const prefix = `${normalizedRoot}/`;
  const relative = normalized.startsWith(prefix)
    ? normalized.slice(prefix.length)
    : (pathName(normalized) ?? normalized);
  const segments = relative.split("/").filter(Boolean);
  const parents = segments.slice(0, -1);
  return {
    rootLabel,
    rootPath,
    parentSegments: parents.map((segment, index) => ({
      label: segment,
      path: `${normalizedRoot}/${parents.slice(0, index + 1).join("/")}`,
    })),
    file: {
      label: segments.at(-1) ?? pathName(normalized),
      iconName: resolveIconName(
        segments.at(-1) ?? pathName(normalized) ?? normalized,
      ),
    },
  };
}

function LocalImage({
  documents,
  root,
  base,
  src,
  alt,
}: {
  documents: DocumentsService;
  root: string;
  base: string;
  src: string;
  alt: string;
}) {
  const target = resolveFileReference(root, src, base)?.path;
  const [value, setValue] = useState<string | null>(null);
  useEffect(() => {
    if (!target) return;
    let current = true;
    void documents
      .preview(target)
      .then((result) => {
        if (current) {
          if (result.kind === "image")
            setValue(`data:${result.mime};base64,${result.content}`);
          else if (/\.svg$/i.test(target))
            setValue(
              `data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.content)}`,
            );
        }
      })
      .catch(() => {
        if (current) setValue(null);
      });
    return () => {
      current = false;
    };
  }, [documents, target]);
  return value ? (
    <img src={value} alt={alt} className="max-w-full" />
  ) : (
    <MarkdownImageFallback alt={alt} source={src} local />
  );
}

export type BlameReader=(root:string,file:string)=>Promise<{id:string;author:string;text:string}[]>;
type PreviewContent = Pick<Preview, "kind" | "content" | "mime">;
function PreviewBody({
  intelligence, shortcuts, onDiagnostics,
  gutter,mapper,peek,choosing,restoring,onView,
  readBlame,onCommit,
  contextTab,ownerProject,
  documents,
  toolbar,
  scope,
  data,
  path,
  project,
  line,
  onOpen,
  openExternal,
  mode,
  wrap,
  canEditTasks,
}: {
  intelligence?: ReturnType<typeof useEditorIntelligence>;
  onDiagnostics: ReturnType<typeof useFileProblems>["report"];
  shortcuts?: ReturnType<typeof useDocumentControls>["shortcuts"];
  documents: DocumentsService;
  readBlame?:BlameReader;
  contextTab?:string;
  ownerProject:string;
  onView:(view:EditorView|null)=>void;
  gutter?:(line:number)=>React.ReactNode;
  mapper:boolean;
  peek?:Peek;
  choosing?:boolean;
  restoring?:boolean;
  onCommit:(id:string)=>void;
  toolbar: HTMLElement | null;
  scope: string;
  data: PreviewContent;
  path: string;
  project: string;
  line?: number;
  onOpen: (path: string, line?: number, anchor?: HTMLElement) => void;
  openExternal?: (url: string) => Promise<void>;
  mode: "preview" | "code";
  wrap: boolean;
  canEditTasks: boolean;
}) {
  const [editor, setEditor] = useState<MarkdownEditorApi | null>(null);
  const [sourceMounted, setSourceMounted] = useState(mode === "code");
  if (mode === "code" && !sourceMounted) setSourceMounted(true);
  const [imageFailed, setImageFailed] = useState(false);
  const markdown = /\.(md|markdown)$/i.test(path);
  const svg = /\.svg$/i.test(path);
  const mermaid = /\.(mermaid|mmd)$/i.test(path);
  const { theme } = useContext(MarkdownAppearance);
  const [result,setBlame]=useState<{content:string;rows?:Awaited<ReturnType<BlameReader>>;error?:string}>();
  useEffect(()=>{
    if(!readBlame)return;
    let active=true;
    const content=data.content;
    void readBlame(project,path).then(rows=>{
      if(!active)return;
      const text=content.replaceAll("\r\n","\n").replace(/\n$/,"");
      setBlame(rows.map(r=>r.text.replace(/\r$/,"")).join("\n")===text?{rows,content}:{content,error:"文件已变化，请刷新后重新追溯"});
    },e=>{if(active)setBlame({content,error:describeUnknownError(e)})});
    return ()=>{active=false};
  },[readBlame,path,project,data.content]);
  const blame=readBlame&&result?.content===data.content?result:undefined;
  // A history visit restores both axes in the parent layout effect.
  useLayoutEffect(() => {
    if (line && !restoring)
      document
        .getElementById(`panel-line-${line}`)
        ?.scrollIntoView?.({ block: "center" });
  }, [line, mode, restoring]);
  const reveal = useCallback(
    (target: number) => {
      if (editor) editor.reveal(target);

    },
    [editor],
  );
  useEffect(() => {
    if (line && editor && !restoring && (!markdown || mode === "code")) editor.reveal(line);
  }, [line, editor, mode, restoring, markdown]);
  const base = parentPath(path);
  const root = insidePath(project, path) ? project : base;
  const renderLocalImage = useCallback(
    (src: string, alt: string) => (
      <LocalImage documents={documents} key={src} root={root} base={base} src={src} alt={alt} />
    ),
    [documents, root, base],
  );
  const toggleTask = useCallback(
    (line: number, source: string, checked: boolean) => {
      const document =
        documents.editor.state.getState().documents[pathKey(path)];
      if (!document || document.saving) return;
      const next = replaceTaskMarker(document.text, line, source, checked);
      if (next === null) return;
      const saveNow = !markdownDirty(document) && !document.conflict;
      documents.editor.edit(path, next);
      if (saveNow) void documents.editor.save(path);
    },
    [documents, path],
  );
  const showModeToggle = markdown || svg;
  // 布局只依赖同步的路径与偏好。声明可见性和授权仍由 gutter 回调决定。
  const { gutter: showMarkers } = useSyncExternalStore(codeOptions.subscribe,codeOptions.read);
  const markerRoot = projectFolderPath(project);
  const reserve = mapper || isMapperXml(markerRoot, path);
  const markerWidth = showMarkers && (reserve ? codeOptions.allows(path, markerRoot) : /\.(java|rs|[jt]sx?|vue)$/i.test(path)) ? 22 : 0;
  const marker = (index: number) => {
    if (!markerWidth) return null;
    const actions = gutter?.(index);
    if (reserve && !actions) return null;
    return <span data-annotation-gutter className="sticky left-0 z-10 flex shrink-0 items-start bg-base select-none code-gutter" style={{width:markerWidth}}>{actions}</span>;
  };
  const isSource = !markdown && !mermaid && (!svg || mode === "code") && data.kind === "text";
  const sharing = !restoring && (isSource || (markdown && mode === "code"));
  useLayoutEffect(()=>{
    const source=editor?.contextView;
    if(!sharing || !source || !contextTab || source.path!==path || editor?.readOnly)return;
    return contextBindings(documents.editorContext)?.attach({project:ownerProject,tab:contextTab,path,view:source.view});
  },[sharing,editor,documents,contextTab,ownerProject,path]);
  // Resolve against the document pane. The gutter itself sizes to its content.
  const attributionWidth = "min(10rem, 30cqw)";
  const body = (
    <div data-code-scroll={isSource ? undefined : ""}
      className={`flex min-h-0 flex-1 flex-col ${(isSource || (markdown && mode === "preview")) ? "overflow-hidden" : "overflow-auto"}`}
    >
      {blame?.error&&<p role="alert" className="p-2 text-warn-ink">{blame.error}</p>}
      {markdown && sourceMounted ? (
        <div
          hidden={mode !== "code"}
          aria-hidden={mode !== "code"}
          className="min-h-0 flex-1 overflow-hidden"
        >
          <MarkdownSourceEditor
            contextTab={contextTab}
            ownerProject={ownerProject}
            editor={documents.editor}
            path={path}
            wrap={wrap}
            active={mode === "code"}
            onReady={setEditor}
          />
        </div>
      ) : null}
      {imageFailed &&
      (data.kind === "image" || (showModeToggle && mode === "preview")) ? (
        <p role="alert" className="p-3 text-sm text-warn-ink">
          暂时无法显示这张图片。
        </p>
      ) : data.kind === "image" ? (
        <div className="flex h-full items-center justify-center p-6">
          <img
            src={`data:${data.mime};base64,${data.content}`}
            alt={pathName(path)}
            onError={() => setImageFailed(true)}
            className="max-h-full max-w-full object-contain"
          />
        </div>
      ) : showModeToggle && mode === "preview" ? (
        svg ? (
          <img
            alt={pathName(path)}
            onError={() => setImageFailed(true)}
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.content)}`}
            className="h-full w-full object-contain p-6"
          />
        ) : (
          <FileMarkdownPreview
            path={path}
            text={data.content}
            fileRoot={root}
            fileBase={base}
            onOpenFile={onOpen}
            onOpenExternal={openExternal}
            assetUrl={documents.assetUrl}
            renderLocalImage={renderLocalImage}
            onToggleTask={canEditTasks ? toggleTask : undefined}
          />
        )
      ) : markdown && mode === "code" ? null : mermaid ? (
        <div className="p-4">
          <div className="min-h-full overflow-hidden rounded-popover border border-line">
            <MermaidBlock code={data.content} theme={theme} />
          </div>
        </div>
      ) : documents.editor.snapshot(path) || restoring ? (
        <SourceEditor
          contextTab={contextTab}
          ownerProject={ownerProject}
          intelligence={intelligence} shortcuts={shortcuts} onDiagnostics={onDiagnostics}
          editor={documents.editor} path={path} wrap={wrap} onReady={onView} onTools={setEditor}
          markerWidth={blame?.rows ? `calc(${attributionWidth} + ${/\.java$/i.test(path) ? 22 : markerWidth}px)` : markerWidth}
          gutterLane={(index, docAction)=><>{blame?.rows&&<span style={{width:attributionWidth}} className="shrink-0 truncate border-r border-line text-ink-faint select-none">
                {blame.rows[index]?.id?<ActionButton tone="ghost" size="compact" labelOverflow="truncate" onClick={()=>onCommit(blame.rows![index]!.id)}>{blame.rows[index].author} · {blame.rows[index].id.slice(0,8)}</ActionButton>:blame.rows[index]?.author}
              </span>}
              {docAction ?? marker(index)}
</>}
          restoring={restoring}
          navigationSeed={restoring && !documents.editor.snapshot(path) ? data.content : undefined}
          peekLine={peek?.line}
          peek={peek && <section aria-label="行内定义" className="sticky left-0 flex h-64 max-h-[42vh] w-full min-w-0 flex-col border-y border-focus-ring bg-surface">
              <div className="flex shrink-0 items-center gap-2 border-b border-line bg-raised px-3 py-1 text-ui-sm">
                <span className="min-w-0 flex-1 truncate" data-hint={peek.target.path}>↳ {peek.target.path.split(/[\\/]/).at(-1)} · {peek.target.range.start.line+1}</span>
                <ActionButton tone="ghost" size="compact" onClick={peek.open}>打开文件 ↗</ActionButton>
                <ActionButton tone="ghost" size="compact" onClick={peek.close}>关闭</ActionButton>
              </div>
              <SearchContext target={peek.target}/>
            </section>}
        />
      ) : <pre className="whitespace-pre-wrap">{data.content}</pre>}
    </div>
  );
  return data.kind === "text" ? (
    <FileDocumentTools
      navigating={!!peek || choosing}
      documents={documents}
      toolbar={toolbar}
      editor={isSource || (markdown && mode === "code") ? editor : null}
      project={ownerProject}
      scope={scope}
      path={path}
      text={data.content}
      markdown={markdown}
      source={!markdown || mode === "code"}
      reveal={reveal}
    >
      {body}
    </FileDocumentTools>
  ) : (
    body
  );
}

export function FilePreview({
  openCode,pinTab,
  openGitHistory,readBlame,
  documents,
  path,
  project,
  contextTab,
  ownerProject = project,
  line,
  onOpen,
  openExternal,
  onNavigate,
  headerPortalTo,
}: {
  readBlame?:BlameReader;
  openGitHistory?:(root:string,path:string,blame?:boolean,hash?:string)=>void;
  documents: DocumentsService;
  path: string;
  project: string;
  openCode?:CodeOpener;
  pinTab?:()=>void;
  contextTab?:string;
  ownerProject?: string;
  line?: number;
  onOpen: (path: string, line?: number, anchor?: HTMLElement) => void;
  openExternal?: (url: string) => Promise<void>;
  /** 面包屑层级点击（项目名/目录链）→ 跳转回调（文件树内联形态接线；
   *  独占形态不传则层级不可点）。 */
  onNavigate?: (path: string) => void;
  /** 文件树内联形态（ZCode FileManagerPane headerContainer 同款）：h-10
   *  面包屑头部 portal 到宿主容器（面板级全宽行），aside 只留正文。 */
  headerPortalTo?: HTMLElement | null;
}) {
  const scope = useId();
  const notify = useFeedback();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [revision, refreshWindow] = useState(0);
  const [fullSource, setFullSource] = useState<{
    path: string;
    project: string;
    owner: string;
    controller: AbortController;
    version: string;
    bytes: number;
  }>();
  if (
    fullSource &&
    (fullSource.path !== path ||
      fullSource.project !== project ||
      fullSource.owner !== ownerProject)
  )
    setFullSource(undefined);
  const grant = useGrant(documents);
  const pending = pendingCodeVisit(grant,path);
  // 接收选区后通道会立即清空。后续加载完成时不能再按裸行号覆盖选区和滚动位置。
  const [initialVisit] = useState(() => pending ? {path, line, grant} : undefined);
  const restoring = !!initialVisit && initialVisit.path === path &&
    initialVisit.line === line && initialVisit.grant === grant;
  const [result, setResult] = useState<{
    path: string;
    seedGrant?: typeof grant;
    data?: Preview;
    windowInfo?: WindowInfo;
    error?: string;
  }>({ path });
  const cancelFull = () => {
    fullSource?.controller.abort();
    setFullSource(undefined);
    setResult({path});
  };
  const currentResult: { data?: Preview; windowInfo?: WindowInfo; error?: string } =
    result.path === path && (!result.seedGrant || (result.seedGrant === grant && grant?.current())) ? result : {};
  // Keep the verified frame on screen while normal preview/watch setup revalidates it.
  if (
    pending &&
    !currentResult.data &&
    !currentResult.error &&
    !currentResult.windowInfo
  ) {
    const bytes = utf8Bytes(pending.text);
    if (!preferSegments(bytes))
      setResult({
        path,
        seedGrant: grant,
        data: { kind: "text", mime: "text/plain", content: pending.text, bytes },
      });
  }
  const snapshot = useStore(
    documents.editor.state,
    (state) => state.documents[pathKey(path)],
  );
  // 干净快照可能只因撤销历史仍在内存。回访先核对磁盘，再挂载编辑器。
  // 已展示的草稿在等待读取期间即使撤销到干净状态，也要保持编辑器和焦点。
  const [initialDraft] = useState(() => snapshot && markdownUnsaved(snapshot) ? snapshot.docId : undefined);
  const verified = currentResult.data?.kind === "text" && (!result.seedGrant || currentResult.data.content === snapshot?.base);
  const document = snapshot && (verified || snapshot.docId === initialDraft || markdownUnsaved(snapshot))
    ? snapshot : undefined;
  const navigationText = document ? markdownDirty(document) ? document.text : document.base : currentResult.data?.content;
  const [sourceView,setSourceView] = useState<EditorView|null>(null);
  const { bindRelations, hint: jumpHint, element, relation, openRoute, previous, next, back, forward, preview:peek, view: navigationRef, candidates: navigationCandidates, turn: turnCandidates, close: closeCandidates, canAdd, choose: chooseCandidate } = useCodeNavigation(
    documents, project, path,
    codeOptions.allows(path, grant?.root) && !currentResult.windowInfo && currentResult.data?.kind === "text" ? navigationText : undefined,
    onOpen, () => notify?.({ message: "暂无可确认的导航目标", variant: "danger" }),openCode, sourceView,
  );
  const initialAnnotation =
    documents.annotationNavigation.getState()?.annotation;
  const location = usePanelLocation();
  const [mode, setMode] = useState<"preview" | "code">(() =>
    initialAnnotation?.path === path && initialAnnotation.project === ownerProject
      ? initialAnnotation.source
        ? "code"
        : "preview"
      : line || location?.read("mode/" + path) === "code"
        ? "code"
        : "preview",
  );
  useEffect(() => {
    location?.save("mode/" + path, mode);
  }, [location, path, mode]);
  const annotationRequest = useStore(documents.annotationNavigation);
  const [lastAnnotationRequest, setLastAnnotationRequest] =
    useState(annotationRequest);
  const requestedMode = annotationRequest?.annotation.source
    ? "code"
    : "preview";
  if (annotationRequest !== lastAnnotationRequest) {
    setLastAnnotationRequest(annotationRequest);
    if (
      annotationRequest?.annotation.path === path &&
      annotationRequest.annotation.project === ownerProject
    )
      setMode(requestedMode);
  }
  const dirty = document ? markdownDirty(document) : false;
  useLayoutEffect(()=>{if(dirty||currentResult.windowInfo?.dirty)pinTab?.();},[dirty,currentResult.windowInfo?.dirty,pinTab]);
  const editor = documents.editor;
  const remoteSource = isRemoteProjectPath(path) && !/\.(md|markdown)$/i.test(path);
  const hasDocument = !!document && !remoteSource;
  const fileType=pathName(path).split(".").at(-1)?.toLowerCase()??"text";

  const preferenceRoot=isRemoteProjectPath(path) ? path : ownerProject;
  const { preferences, preferenceService, shortcuts } = useDocumentControls(preferenceRoot,fileType);

  // 输入法候选会触发 CM 文档更新，但候选尚未提交，计时器和失焦都不能把它写回文件。
  const composing = useRef<string | null>(null);
  const [compositionEnd, resumeAutoSave] = useState(0);
  const canAutoSave = hasDocument && preferences.autoSave && insidePath(project, path);
  const confirming = useStore(editor.state, state => state.confirmation);
  const flush = useCallback(() => {
    // 关闭确认框抢先获得焦点，不能让失焦、旧计时器或卸载替用户做保存决定。
    const pending = editor.state.getState();
    if (pending.confirmation && (!pending.confirmationPaths ||
      pending.confirmationPaths.some(file => pathKey(file) === pathKey(path)))) return;
    if (composing.current === path) return;
    // 用户关闭自动保存时，旧 effect 的清理不能触发一次额外写盘。
    if (preferenceService && !preferenceService.read(preferenceRoot,fileType).autoSave) return;
    const current = editor.snapshot(path);
    if (canAutoSave && current && !current.saving && !current.recovered && !current.conflict && !current.error && markdownDirty(current))
      void editor.save(path);
  },[canAutoSave,editor,path,preferenceService,preferenceRoot,fileType]);
  useEffect(()=>{
    if(confirming || !canAutoSave || !dirty || document?.saving || document?.recovered || document?.conflict || document?.error) return;
    const timer = setTimeout(flush,preferences.autoSaveDelayMs);
    return ()=>clearTimeout(timer);
  },[confirming,dirty,canAutoSave,compositionEnd,document?.saving,document?.bufferVersion,document?.recovered,document?.conflict,document?.error,flush,preferences.autoSaveDelayMs]);
  useEffect(()=>{
    if(!canAutoSave || !preferences.saveOnBlur) return;
    window.addEventListener("blur",flush);
    return ()=>{
      window.removeEventListener("blur",flush);
      flush();
    };
  },[canAutoSave,flush,preferences.saveOnBlur]);
  const [localWrap, setWrap] = useState<boolean>();
  const wrap=localWrap ?? preferences.softWrap;
  const { menu, open: openMenu, dismiss: dismissMenu } = useMenuController();

  useEffect(() => {
    let current = true,
      fullLoaded = false,
      generation = 0;
    const load = () => {
      const request = ++generation;
      const navigation = documents.annotationNavigation.getState();
      const nonce =
        navigation?.annotation.path === path &&
        navigation.annotation.project === ownerProject
          ? navigation.nonce
          : null;
      const fetchPreview = async () => {
        if (documents.textWindow && !imagePath.test(path)) {
          const action = navigationRead(path);
          const navigating = request === 1 && !fullSource && initialVisit?.path === path &&
            initialVisit.grant?.current() && action.navigation;
          const chunk = await documents.textWindow(path, navigating ? action : { op: "read", offset: 0 });
          if (!current || request !== generation) return;
          if (chunk) {
            const content = navigating ? completeNavigationText(chunk) : undefined;
            if (content !== undefined)
              return { kind: "text" as const, content, mime: "text/plain", bytes: chunk.bytes };
            const info = inspect(path, chunk);
            const open = documents.editor.snapshot(path);
            const full = fullSource && !fullSource.controller.signal.aborted;
            if (fullSource && !fullLoaded && (chunk.version !== fullSource.version || chunk.bytes !== fullSource.bytes))
              throw Error("文件已变化，请重新确认完整编辑");
            // Do not strand an existing unsaved editor when the disk version grows.
            if (!info || (!remoteSource && editableSource(path,info) &&
              (!preferSegments(info.bytes) || full || (open && markdownDirty(open))))) {
              try {
                if(info){
                  const read=documents.textWindow;
                  const content=await sourceContents(chunk,offset=>read(path,{op:"read",offset}),()=>current&&request===generation&&!fullSource?.controller.signal.aborted);
                  return {kind:"text" as const,content,mime:"text/plain",bytes:chunk.bytes};
                }
                return await documents.preview(path);
              } catch (e) {
                if (!/UTF-8|二进制|编码/.test(describeUnknownError(e))) throw e;
                if (current && request === generation)
                  setResult({path,windowInfo:{bytes:chunk.bytes,version:chunk.version,encoding:"gb18030",dirty:false,binary:/二进制/.test(describeUnknownError(e))}});
                return;
              }
            }
            if (info) {
              setResult(previous => previous.path === path && previous.windowInfo
                ? previous : {path,windowInfo:info});
              return;
            }
          }
        }
        return documents.preview(path);
      };
      void fetchPreview()
        .then(async (data) => {
          if (!data || fullSource?.controller.signal.aborted) return;
          if (current && request === generation) {
            if (data.kind === "text" && !/\.(mermaid|mmd)$/i.test(path))
              await documents.editor.openFile(path,data.content,ownerProject,()=>current && request===generation);
            if(!current || request!==generation)return;
            fullLoaded = true;
            setResult({ path, data });
            if (nonce !== null) documents.finishAnnotation(nonce);
          }
        })
        .catch((error: unknown) => {
          if (current && request === generation && !fullSource?.controller.signal.aborted) {
            const message = describeUnknownError(error);
            documents.editor.fail(path, message);
            if (nonce !== null) documents.clearAnnotation(nonce);
            setResult({ path, error: message });
          }
        });
    };
    const releaseDocument = documents.editor.retain(path, ownerProject);
    load();
    let timer: ReturnType<typeof setTimeout>;
    let stopWatch: (() => void) | null = null;
    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 100);
    };
    if (!imagePath.test(path)) {
      void documents
        .watch(
          ownerProject,
          [{ path: parentPath(path), recursive: false }],
          reload,
          (message) =>
            documents.editor.fail(path, `文件监听失败：${message}`),
        )
        .then((stop) => {
          if (current) stopWatch = stop;
          else stop();
        })
        .catch((error) => {
          if (current)
            documents.editor.fail(path, `文件监听失败：${describeUnknownError(error)}`);
        });
      window.addEventListener("focus", reload);
    }
    const unsubscribe = documents.annotationNavigation.subscribe((state, previous) => {
      if (
        state?.nonce !== previous?.nonce &&
        state?.annotation.path === path &&
        state.annotation.project === ownerProject
      )
        load();
    });
    return () => {
      current = false;
      clearTimeout(timer);
      stopWatch?.();
      releaseDocument();
      window.removeEventListener("focus", reload);
      unsubscribe();
    };
  }, [documents, path, project, ownerProject, revision, remoteSource, fullSource, initialVisit]);

  const safeError = currentResult.error
    ? getSafeErrorMessage(currentResult.error, path)
    : null;
  const fileMissing = safeError !== null && isMissingFileError(safeError);

  const markdown =
    /\.(md|markdown)$/i.test(path) &&
    (currentResult.data?.kind === "text" || !!document);
  const svg = /\.svg$/i.test(path) && currentResult.data?.kind === "text";
  const pureCode =
    currentResult.data?.kind === "text" &&
    !markdown &&
    !svg &&
    !/\.(mermaid|mmd)$/i.test(path);
  useEffect(() => {
    if (!hasDocument) return;
    if (shortcuts) {
      const save=shortcuts.bind("editor.save",event=>{
        if(documents.fileFind.owner(event)!==scope) return false;
        void editor.save(path);
        return true;
      });
      return save;
    }
    const handle = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s" &&
        !event.isComposing && composing.current !== path &&
        documents.fileFind.owner(event) === scope
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        void documents.editor.save(path);
      }
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [documents, hasDocument, path, scope, shortcuts, editor,ownerProject]);
  // 「自动换行」只在存在可换行文本时出现：纯代码，或 md/svg 的源码模式。
  const canToggleWrap = pureCode || ((markdown || svg) && mode === "code");
  const canSwitchView = markdown || svg;
  const [headerRow, setHeaderRow] = useState<HTMLDivElement | null>(null);
  const [compactHeader, setCompactHeader] = useState(false);
  useLayoutEffect(() => {
    if (!headerRow || !canSwitchView) return;
    const measure = () => {
      const width = headerRow.clientWidth;
      if (width > 0) setCompactHeader(width < MIN_FILE_VIEW_HEADER_WIDTH);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(headerRow);
    return () => observer.disconnect();
  }, [headerRow, canSwitchView]);
  // 路径始终存在 → 复制项常在，更多按钮常驻（ZCode hasMoreMenu || source.path）。

  const breadcrumb = useMemo(
    () => buildBreadcrumb(path, project),
    [path, project],
  );

  const copyPath = useCallback(async (text: string): Promise<void> => {
    const ok = await copyTextToClipboard(text);
    notify?.({
      message: ok ? "已复制" : "复制失败",
      variant: ok ? "ok" : "danger",
      dedupeKey: "file-preview-copy",
    });
  }, [notify]);

  const relativePath = insidePath(project, path)
    ? normalizePath(path).slice(
        normalizePath(project).replace(/\/+$/, "").length + 1,
      )
    : path;

  const [blameFile,toggleBlame]=useState<string>();
  const menuEntries = useMemo<ContextMenuEntry[]>(() => {
    const entries: ContextMenuEntry[] = [];
    if (canSwitchView && compactHeader) {
      for (const option of fileViewOptions) {
        entries.push({
          id: `file-view-${option.value}`,
          label: option.label,
          radio: true,
          selected: mode === option.value,
          onSelect: () => setMode(option.value),
        });
      }
    }
    if (canToggleWrap) {
      if (entries.length > 0) entries.push({ type: "separator" });
      entries.push({
        id: "wrap-lines",
        label: "自动换行",
        icon: <WrapTextIcon className="ui-icon-16" />,
        radio: true,
        selected: wrap,
        onSelect: () => preferenceService ? preferenceService.setSoftWrap(fileType,!wrap) : setWrap(!wrap),
      });
    }
    if (entries.length > 0) entries.push({ type: "separator" });
    entries.push(
      {
        id: "copy-absolute-path",
        label: "复制绝对路径",
        icon: <CopyIcon className="ui-icon-16" />,
        onSelect: () => void copyPath(formatCopyablePath(path)),
      },
      {
        id: "copy-relative-path",
        label: "复制相对路径",
        icon: <CopyIcon className="ui-icon-16" />,
        onSelect: () => void copyPath(relativePath),
      },
    );
    if(openGitHistory)entries.push({type:"separator"},{id:"history",label:"文件历史",onSelect:()=>openGitHistory(project,relativePath)},{id:"blame",label:"逐行追溯",onSelect:()=>openGitHistory(project,relativePath,true)});
    if(readBlame&&openGitHistory&&pureCode)entries.push({id:"inline-blame",label:"行内追溯",checked:blameFile===path,onSelect:()=>toggleBlame(blameFile===path?undefined:path)});
    return entries;
  }, [preferenceService,fileType,readBlame,pureCode,blameFile,project,openGitHistory,canSwitchView, canToggleWrap, compactHeader, copyPath, mode, path, relativePath, wrap]);

  // 头部内片段（面包屑视口 + 动作钮）：独占形态包 h-10 壳内联；portal 形态
  // 只传片段，壳（h-10/border-b/bg）由宿主头部行提供，避免双层壳。
  const effectiveData: PreviewContent | undefined = document
    ? {
        kind: "text",
        content: document.text,
        mime: "text/plain",
      }
    : snapshot && result.seedGrant ? undefined : currentResult.data;

  const options=useSyncExternalStore(codeOptions.subscribe,codeOptions.read);
  const mapper = !!grant && isMapperXml(grant.root, path);
  const structureText = codeOptions.allows(path, grant?.root) && pureCode && (!dirty || documents.navigationScope?.provideDrafts) && !currentResult.windowInfo && effectiveData?.kind === "text" &&
    (mapper || /\.(java|rs|[jt]sx?|vue)$/i.test(path)) && grant && insidePath(grant.root,path) ? navigationText : undefined;
  // Mapper 仅开放 H1 定义与文档符号，不向 Java 编辑、HTTP 或富结构接口投送 XML。
  const richText = mapper ? undefined : structureText;
  const routes = useRouteMarkers(documents,grant,path,options.gutter && codeOptions.http()?richText:undefined,element,openRoute,canAdd);
  const structure=useOutline(documents,grant,path,structureText,element,relation,routes.discovery,routes.registerPause,sourceView);
  const intelligence = useEditorIntelligence(documents,path,richText === undefined ? undefined : grant,structure.page?.epoch);
  const problems = useFileProblems(intelligence, shortcuts, element, documents.editor, path, onOpen);
  useLayoutEffect(() => { bindRelations(structure.relations); }, [bindRelations, structure.relations]);
  const [outline,setOutline] = useState<{grant:typeof grant;path:string;text:string;owner?:CandidatePage["items"][number]}>();
  const openOutline = useCallback(() => {
    if (grant?.current() && structureText !== undefined) setOutline({grant,path,text:structureText});
  },[grant,path,structureText]);
  useEffect(()=>shortcuts?.bind("editor.structure",event=>{
    if (documents.fileFind.owner(event)!==scope || !structureText || outline || navigationCandidates || peek) return false;
    openOutline();
    return true;
  }),[shortcuts,documents,scope,structureText,outline,navigationCandidates,peek,openOutline]);
  if (outline && (outline.grant !== grant || outline.path !== path || outline.text !== structureText)) setOutline(undefined);
  const shortcutHint=(action:string,fallback:string) => {
    const label=shortcuts?.label("editor."+action)??fallback;
    return label ? " ("+label+")" : "";
  };
  const headerInner = (
    <div
      ref={setHeaderRow}
      className="@container/preview flex min-w-0 flex-1 items-center overflow-x-auto"
      data-shortcut-scope="editor"
      data-file-search-scope={scope}
    >
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
        {grant && <div className="code-history">
          {([["后退","←",back,previous],["前进","→",forward,next]] as const).map(([label,arrow,move,dest])=>
            <IconButton iconSize="compact" type="button" key={label} aria-label={label} disabled={!move} onClick={move}
              data-hint={label+(dest?" · "+pathName(dest.path)+" 第 "+(dest.range.start.line+1)+" 行":"")+shortcutHint(arrow==="←"?"back":"forward","Ctrl+Alt+"+arrow)}>
              {label==="前进" ? <ArrowRightIcon className="ui-icon-16" /> : <ArrowLeftIcon className="ui-icon-16" />}
            </IconButton>)}
        </div>}
        <Breadcrumb
          scroll
          label="文件路径"
          className="min-w-0 flex-1 px-3 text-sm"
          items={[
            ...(breadcrumb.rootLabel
              ? [{ key: breadcrumb.rootPath, label: breadcrumb.rootLabel, onSelect: onNavigate ? () => onNavigate(breadcrumb.rootPath) : undefined }]
              : []),
            ...breadcrumb.parentSegments.map((segment) => ({
              key: segment.path,
              label: segment.label,
              onSelect: onNavigate ? () => onNavigate(segment.path) : undefined,
            })),
            {
              key: path,
              current:true,
              label: breadcrumb.file.label,
              icon: <FileDisplayIcon name={breadcrumb.file.iconName} className="shrink-0" />,
            },
            ...structure.crumbs(owner=>{
              if(grant?.current()&&structureText!==undefined)setOutline({grant,path,text:structureText,owner});
            }),
          ]}
        />
        <div className="flex shrink-0 items-center gap-2 @max-[360px]/preview:gap-0">
          {jumpHint && <span role="status" className="inline-flex items-center gap-2 text-ui-sm text-ink-subtle">
            <span className="max-w-[28vw] truncate">{jumpHint.message}</span>
            {jumpHint.returnable && previous && <ActionButton tone="ghost" type="button" className="cursor-pointer rounded-control px-1 text-ink hover:bg-surface-hover" onClick={back}>返回</ActionButton>}
          </span>}
          {canSwitchView && !compactHeader && (
            <SegmentedControl
              groupLabel="文件视图"
              value={mode}
              options={fileViewOptions}
              onChange={setMode}
            />
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 pl-2 pr-1.5 @max-[360px]/preview:gap-0 @max-[360px]/preview:px-0">
        {grant?.current() && insidePath(grant.root, path) && <IndexIndicator root={grant.root} command={grant.indexProgress} />}
        {/* Keep the save button anchored through dirty, saving and clean states. */}
        {dirty || (document && !remoteSource) ? (
          <span
            className="inline-flex w-[3em] shrink-0 whitespace-nowrap text-ui-xs text-warn-ink"
            data-hint={dirty ? "修改尚未写入磁盘" : undefined}
            aria-hidden={dirty ? undefined : true}
          >
            {dirty ? "未保存" : null}
          </span>
        ) : null}
        {/* Reserve the diagnostic slot while the provider binds. Otherwise the
            index control moves out from under the pointer during calibration. */}
        {problems.button ?? (richText !== undefined && (
          <span aria-hidden="true" className="inline-flex w-10 shrink-0" />
        ))}
        {structureText !== undefined && <IconButton iconSize="compact" type="button" className="code-tree" data-hint={"文件结构"+shortcutHint("structure","Ctrl+F12")} aria-label="文件结构" onClick={openOutline}>
          <FileTreeIcon className="ui-icon-16" />
        </IconButton>}
        {remoteSource && document ? (
          <span className="text-ui-xs text-ink-subtle" data-hint="SSH 普通源码仅支持浏览">只读</span>
        ) : document ? (
          <IconButton
            type="button"
            aria-label={markdown ? "保存 Markdown" : "保存文件"}
            data-hint={"保存"+shortcutHint("save","Ctrl+S")}
            disabled={!dirty || document?.saving}
            className="flex items-center justify-center rounded-control text-ink-subtle hover:bg-surface-hover disabled:opacity-40"
            onClick={() => {
              void documents.editor.save(path);
            }}
          >
            <UiIcon
              className="ui-icon-14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z" />
              <path d="M17 21v-8H7v8M7 3v5h8" />
            </UiIcon>
          </IconButton>
        ) : null}
        <div ref={setToolbar} className="flex items-center gap-1" />
        <IconButton
          type="button"
          aria-label="更多"
          data-hint="更多"
          aria-haspopup="menu"
          aria-expanded={menu !== null && !menu.closing}
          className="flex items-center justify-center rounded-control text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
          onClick={(event) => {
            if (menu && !menu.closing) {
              dismissMenu();
              return;
            }
            const format = formatMenu(sourceView, path, shortcuts?.label("editor.format") ?? "Ctrl+Alt+L");
            const type = typeDefinitionMenu(sourceView, path, shortcuts?.label("editor.typeDefinition"));
            const commands: ContextMenuEntry[] = [];
            if (type) commands.push(type);
            if (format) commands.push(format);
            const entries: ContextMenuEntry[] = commands.length ? [...commands, { type: "separator" }, ...menuEntries] : menuEntries;
            openMenu("preview-more", "更多", entries, { trigger: event.currentTarget });
          }}
        >
          <EllipsisIcon className="ui-icon-14" />
        </IconButton>
      </div>
    </div>
  );
  const header = (
    <div className="file-preview-tools flex h-10 min-w-0 shrink-0 items-center gap-2 border-b border-line bg-surface/30">
      {headerInner}
    </div>
  );
  return (
    <aside
      ref={navigationRef}
      onFocusCapture={event => {
        if (!notify || !event.target.closest(".cm-content") ||
            !shortcuts?.keys("editor.deleteLine").includes("Ctrl+Y")) return;
        const key = "aaw-desktop/idea-keymap-notice-v1";
        try {
          if (webviewStorage.getItem(key)) return;
          webviewStorage.setItem(key, "1");
        } catch { /* Storage may be unavailable. Deduplicate within the workbench. */ }
        const redo = shortcuts.label("editor.redo");
        notify({variant:"info",dedupeKey:key,
          message:"编辑器快捷键已更新。Ctrl+Y 删除当前行" + (redo ? "，" + redo + " 重做。" : "。")});
      }}
      onContextMenu={(event)=>routes.context(event)}
      tabIndex={-1}
      data-shortcut-scope="editor"
      onCompositionStartCapture={event=>{
        if(event.target instanceof Element && event.target.closest(".cm-content")) composing.current = path;
      }}
      onCompositionEndCapture={event=>{
        if(composing.current !== path || !(event.target instanceof Element) || !event.target.closest(".cm-content")) return;
        composing.current = null;
        resumeAutoSave(value => value + 1);
      }}
      onBlur={event => {
        if(preferences.saveOnBlur && event.target instanceof Element && event.target.closest(".cm-content") && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) flush();
      }}
      data-file-search-scope={scope}
      onKeyDown={(event) => {
        if (!shortcuts && structureText !== undefined && !event.defaultPrevented && !event.nativeEvent.isComposing &&
          event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && event.key === "F12" &&
          !outline && !navigationCandidates && !peek && !(event.target as Element).closest("input,textarea,[role=dialog]")) {
          event.preventDefault();
          event.stopPropagation();
          openOutline();
          return;
        }
        if (
          !shortcuts && hasDocument && !event.nativeEvent.isComposing && composing.current !== path &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s"
        ) {
          event.preventDefault();
          void documents.editor.save(path);
        }
      }}
      className="file-preview flex h-full flex-col overflow-hidden bg-base"
    >
      {outline && element && grant && outline.grant === grant && outline.path === path && outline.text === structureText &&
        <FileStructure provided={structure.page} owner={outline.owner} selectedId={structure.active?.symbolId} documents={documents} grant={grant} path={path} text={outline.text} view={element} close={()=>setOutline(undefined)} />}
      {navigationCandidates && <NavigationPopup
        view={element} editor={sourceView} close={closeCandidates} page={navigationCandidates.page}
        previewSource={{documents,request:navigationCandidates}}
        turn={turnCandidates} loading={navigationCandidates.loading}
        anchor={{line:navigationCandidates.line,gutter:navigationCandidates.op==="relations"}}
        label={navigationCandidates.op==="definition"
          ? navigationCandidates.previewOnly ? "预览定义" : "选择定义"
          : navigationCandidates.op==="typeDefinition"?"选择类型定义"
          : navigationCandidates.op==="relations"?"选择关联声明":navigationCandidates.op==="routes"?"HTTP 双向导航":navigationCandidates.op==="references"?"查找引用":"查找实现"}
        reason={navigationCandidates.op==="definition" || navigationCandidates.op==="typeDefinition" ? definitionReason(navigationCandidates.page) : undefined}
      >
        {candidateGroups(navigationCandidates.page).map(({path: file, rows}) =>
          <section key={rows[0]!.index} role="group" aria-label={file}>
            <div className="truncate px-2 py-1 text-ui-sm text-ink-subtle" data-hint={file}>
              {pathName(file)}
              <span className="ml-2 text-ink-faint">{file.slice(0, -pathName(file).length)}</span>
            </div>
            {rows.map(({item,index})=>{
                const add=canAdd&&!navigationCandidates.loading&&!item.dirty&&item.range&&insidePath(projectFolderPath(project),item.path);
                return <div key={index} className="route-hit" data-candidate={index}>
                  <LocationButton aria-description={item.path} disabled={item.dirty || navigationCandidates.loading}
                    onClick={event => event.currentTarget.focus({preventScroll:true})}
                    onDoubleClick={()=>chooseCandidate(item)}
                    onKeyDown={event=>{
                      if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                      event.preventDefault();
                      event.stopPropagation();
                      chooseCandidate(item);
                    }}>
                    <span className="route-file">{item.line}</span>
                    <code>{item.name}</code>
                    {item.dirty || item.draft ? <small>未保存</small> : item.exact===false && <small data-hint="当前代码无法唯一确认该声明关系">候选</small>}
                  </LocationButton>
                  {add&&<IconButton iconSize="compact" type="button" aria-label={"加入当前会话 "+item.name} data-hint="加入当前会话" onClick={()=>chooseCandidate(item,true)}>＋</IconButton>}
                </div>;
            })}
          </section>
        )}
      </NavigationPopup>}
      {headerPortalTo ? createPortal(headerInner, headerPortalTo) : header}
      {routes.layer}
      {document ? <MarkdownConflictActions documents={documents} path={path} /> : null}
      {currentResult.windowInfo && !dirty ? (
        <WindowPreview pinTab={pinTab} key={path} documents={documents} path={path} info={currentResult.windowInfo}
          grant={grant}
          openFull={!remoteSource && editableSource(path,currentResult.windowInfo) && preferSegments(currentResult.windowInfo.bytes) ? () => {
            const info=currentResult.windowInfo;
            if (!info) return;
            setResult({path});
            setFullSource({path,project,owner:ownerProject,controller:new AbortController(),
              version:info.version,bytes:info.bytes});
          } : undefined}
          reload={() => {setFullSource(undefined);setResult({path});refreshWindow(n=>n+1)}} />
      ) : fullSource && !currentResult.data && !dirty ? (
        <div className="flex flex-wrap items-center gap-2 p-3 text-ui-sm text-ink-subtle">
          <span role={safeError ? "alert" : "status"}>{safeError ?? "正在读取完整源码…"}</span>
          <ActionButton size="regular" tone="secondary" onClick={cancelFull}>{safeError ? "返回分段浏览" : "取消加载"}</ActionButton>
        </div>
      ) : safeError && !document ? (
        <p
          role="alert"
          className={`break-words p-3 text-sm ${fileMissing ? "text-ink-subtlest" : "text-danger-ink"}`}
        >
          {safeError}
          <ActionButton tone="secondary" size="compact" onClick={()=>{
            setResult({path});
            refreshWindow(n=>n+1);
          }}>重试</ActionButton>
        </p>
      ) : effectiveData ? (
        <RouteCommand.Provider value={routes.command}>
        <PreviewBody contextTab={contextTab} ownerProject={ownerProject} intelligence={intelligence} shortcuts={shortcuts} onDiagnostics={problems.report}
          mapper={mapper && options.gutter && structureText !== undefined}
          onView={setSourceView} restoring={restoring} choosing={!!navigationCandidates || routes.active}
          gutter={structure.page || structure.hasMappers || routes.hasMarkers ? index => {
            const route = routes.gutter(index);
            const actions = structure.gutter(index);
            return route && actions ? <>{route}{actions}</> : route ?? actions;
          } : undefined} peek={peek}
          readBlame={blameFile===path?readBlame:undefined} onCommit={id=>openGitHistory?.(project,relativePath,false,id)}
          documents={documents}
          openExternal={openExternal}
          toolbar={toolbar}
          key={path}
          scope={scope}
          data={effectiveData}
          path={path}
          project={project}
          line={line}
          onOpen={onOpen}
          mode={mode}
          wrap={wrap}
          canEditTasks={!!document && !document.saving}
        />
        </RouteCommand.Provider>
      ) : (
        <p className="p-3 text-sm text-ink-subtle">正在读取文件...</p>
      )}
      {menu !== null && (
        <ContextMenu
          entries={menu.entries}
          placement={menu.placement}
          trigger={menu.trigger}
          label={menu.label}
          closing={menu.closing}
          onDismiss={dismissMenu}
        />
      )}
    </aside>
  );
}

// Keep page and candidate order intact, including non-adjacent runs of the same file.
function candidateGroups(page: CandidatePage) {
  type Row = { item: CandidatePage["items"][number]; index: number };
  const groups: { path: string; rows: Row[] }[] = [];
  page.items.forEach((item,index) => {
    const previous = groups.at(-1);
    if (previous?.path === item.path) previous.rows.push({ item, index });
    else groups.push({ path: item.path, rows: [{ item, index }] });
  });
  return groups;
}
