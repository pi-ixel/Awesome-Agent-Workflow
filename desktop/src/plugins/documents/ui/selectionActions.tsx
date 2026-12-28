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
  const {shortcuts, addToChat} = useDocumentControls();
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
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || !view.hasFocus ||
        !addToChat(e) || !editor.selection()) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) quote();
    };
    const drag = (e: DragEvent) => {
      if (!e.dataTransfer || !editor.selection()) return;
      const id = port?.startDrag(view);
      e.dataTransfer.setData("application/x-aaw-editor-quote", id ?? "unavailable");
    };
    const end = () => port?.endDrag();
    const contextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented || view.composing) return;
      const {doc, selection} = view.state;
      if (selection.main.empty && !annotate) return;
      const valid = () => content.isConnected && view.state.doc === doc &&
        view.state.selection.eq(selection);
      const edit = (command:string) => () => {
        if (!valid()) return;
        view.focus();
        if (!document.execCommand(command)) report("无法访问剪贴板，请使用键盘快捷键");
      };
      const entries: ContextMenuEntry[] = [];
      if (!editor.readOnly) entries.push({id:"cut",label:"剪切",shortcut:"Ctrl+X",onSelect:edit("cut")});
      entries.push({id:"copy",label:"复制",shortcut:"Ctrl+C",onSelect:edit("copy")});
      if (!editor.readOnly) entries.push({id:"paste",label:"粘贴",shortcut:"Ctrl+V",onSelect:edit("paste")});
      entries.push({id:"all",label:"全选",shortcut:"Ctrl+A",onSelect:()=>{
        if (valid()) { view.focus(); view.dispatch({selection:{anchor:0,head:doc.length},userEvent:"select"}); }
      }});
      const format = !editor.readOnly && formatMenu(view, context.path, shortcuts?.label("editor.format"));
      if (format) entries.push(format);
      const navigation = selectionNavigation(view, context.path, shortcuts);
      const route = routeCommand?.(e);
      if (navigation.length || route) entries.push({type:"separator"}, ...navigation);
      if (route) entries.push({...route, onSelect: () => { if (valid()) route.onSelect(); }});
      if (port || annotate) entries.push({type:"separator"});
      if (port) entries.push({id:"quote", label:"引用到聊天",shortcut:shortcuts?.label("editor.addToChat") ?? "Ctrl+Enter",
        onSelect:()=>{if(valid())quote();}});
      if (annotate) entries.push({id:"annotation",label:"添加批注",onSelect:()=>{if(valid())annotate();}});
      e.preventDefault();
      e.stopPropagation();
      open("editor-selection","选区操作",entries,{x:e.clientX,y:e.clientY,side:"bottom"});
    };
    content.addEventListener("keydown",key,true);
    content.addEventListener("contextmenu",contextMenu);
    content.addEventListener("dragstart",drag);
    content.addEventListener("dragend",end);
    return () => {
      content.removeEventListener("keydown",key,true);
      content.removeEventListener("contextmenu",contextMenu);
      content.removeEventListener("dragstart",drag);
      content.removeEventListener("dragend",end);
    };
  },[view,editor,port,open,annotate,report,shortcuts,addToChat,routeCommand]);
  return menu && <ContextMenu variant="editor" entries={menu.entries} placement={menu.placement}
    label={menu.label} trigger={menu.trigger} closing={menu.closing} onDismiss={dismiss} />;
}
