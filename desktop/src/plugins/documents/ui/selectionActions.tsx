import { RouteCommand } from "../codeNavigation/useRouteMarkers.tsx";
import { useContext, useLayoutEffect } from "react";
import { ContextMenu, type ContextMenuEntry } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import { contextBindings } from "../editor/chatContext.ts";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import type { DocumentsService } from "../service.ts";
import type { MarkdownEditorApi } from "./MarkdownSourceEditor.tsx";
import { selectionNavigation } from "./javaDefinition.ts";
import { formatMenu } from "./editorAssistance.ts";

export function SelectionActions({documents, editor, annotate, report}: {
  documents: DocumentsService;
  editor: MarkdownEditorApi;
  annotate?: () => void;
  report: (message:string) => void;
}) {
  const {menu, open, dismiss} = useMenuController();
  const {shortcuts} = useDocumentControls();
  const routeCommand = useContext(RouteCommand);
  const view = editor.contextView?.view;
  const port = contextBindings(documents.editorContext);
  useLayoutEffect(() => {
    const context = editor.contextView;
    if (!view || !context) return;
    const content = view.contentDOM;
    const quote = () => {
      if (!port?.quote(view)) report("无法引用该选区，请检查当前会话、文件权限与忽略规则");
    };
    const drag = (e: DragEvent) => {
      if (!e.dataTransfer || !editor.selection()) return;
      const id = port?.startDrag(view);
      e.dataTransfer.setData("application/x-aaw-editor-quote", id ?? "unavailable");
    };
    const end = () => port?.endDrag();
    const isBody = (target: EventTarget | null) =>
      target === view.scrollDOM || (target instanceof Node && content.contains(target));
    // WebView2 的右键默认操作可能先改写选区，让编辑器统一按命中位置定位。
    const down = (e: MouseEvent) => {
      if (e.button === 2 && !view.composing && isBody(e.target)) e.preventDefault();
    };
    const contextMenu = (e: MouseEvent) => {
      // 原生工作台已在捕获阶段阻止系统菜单，仍须展示编辑器自己的菜单。
      if (view.composing || !isBody(e.target)) return;
      if (e.button === 2) {
        const pos = view.posAtCoords({x: e.clientX, y: e.clientY}, false);
        const {main} = view.state.selection;
        // 行末空白和最后一个字符可能映射到同一偏移，不能误用之前的选区。
        const edge = pos === main.from || pos === main.to;
        const boundary = !main.empty && edge ? view.coordsAtPos(pos, pos === main.from ? 1 : -1) : null;
        // 浏览器派发的右键坐标为整数，折行或缩放时字形边界可能落在小数像素上。
        const outside = boundary && (e.clientY < Math.floor(boundary.top) ||
          e.clientY > Math.ceil(boundary.bottom) ||
          (pos === main.to ? e.clientX > Math.ceil(boundary.right) : e.clientX < Math.floor(boundary.left)));
        if (main.empty || pos < main.from || pos > main.to || outside) {
          view.dispatch({selection: {anchor:pos}, userEvent:"select.pointer"});
        }
      }
      view.focus();
      const {doc, selection} = view.state;
      const selected = !selection.main.empty;
      const valid = () => content.isConnected && view.state.doc === doc &&
        view.state.selection.eq(selection);
      const edit = (command:string) => () => {
        if (!valid()) return;
        view.focus();
        if (!document.execCommand(command)) report("无法访问剪贴板，请使用键盘快捷键");
      };
      const entries: ContextMenuEntry[] = [];
      entries.push({id:"cut",disabled:editor.readOnly || !selected,label:"剪切",shortcut:"Ctrl+X",onSelect:edit("cut")});
      entries.push({id:"copy",disabled:!selected,label:"复制",shortcut:"Ctrl+C",onSelect:edit("copy")});
      entries.push({id:"paste",disabled:editor.readOnly,label:"粘贴",shortcut:"Ctrl+V",onSelect:edit("paste")});
      entries.push({id:"all",label:"全选",shortcut:"Ctrl+A",onSelect:()=>{
        if (valid()) { view.focus(); view.dispatch({selection:{anchor:0,head:doc.length},userEvent:"select"}); }
      }});
      const format = !editor.readOnly && formatMenu(view, context.path, shortcuts?.label("editor.format"));
      if (format) entries.push(format);
      const navigation = selectionNavigation(view, context.path, shortcuts);
      const route = routeCommand?.(e);
      if (navigation.length || route) entries.push({type:"separator"}, ...navigation);
      if (route) entries.push({...route, onSelect: () => { if (valid()) route.onSelect(); }});
      if (port || (selected && annotate)) entries.push({type:"separator"});
      if (port) entries.push({id:"quote", label:"引用到聊天",disabled:!selected,
        onSelect:()=>{if(valid())quote();}});
      if (selected && annotate) entries.push({id:"annotation",label:"添加批注",onSelect:()=>{if(valid())annotate();}});
      e.preventDefault();
      e.stopPropagation();
      open("editor-selection","选区操作",entries,{x:e.clientX,y:e.clientY,side:"bottom"});
    };
    view.scrollDOM.addEventListener("mousedown",down);
    view.scrollDOM.addEventListener("contextmenu",contextMenu);
    content.addEventListener("dragstart",drag);
    content.addEventListener("dragend",end);
    return () => {
      view.scrollDOM.removeEventListener("mousedown",down);
      view.scrollDOM.removeEventListener("contextmenu",contextMenu);
      content.removeEventListener("dragstart",drag);
      content.removeEventListener("dragend",end);
    };
  },[view,editor,port,open,annotate,report,shortcuts,routeCommand]);
  return menu && <ContextMenu variant="editor" entries={menu.entries} placement={menu.placement}
    label={menu.label} trigger={menu.trigger} closing={menu.closing} onDismiss={dismiss} />;
}
