import { codeOptions, isMapperXml } from "../../../shared/codeOptions.ts";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
import { EditorView } from "@codemirror/view";
import type { Shortcuts } from "../../workbench/service.ts";
import type { CandidatePage } from "../../host/types.ts";
import { sourceCoordinates } from "../codeNavigation/sourceCoordinates.ts";
import { watchScope } from "../codeNavigation/watch.ts";
import type { DocumentsService } from "../service.ts";

type Point = { line: number; character: number };
export type DefinitionTarget = {
  path: string;
  text: string;
  range: { start: Point; end: Point };
};
export interface JavaDefinitionHost {
  editor?: EditorView | null;
  shortcuts?: Shortcuts;
  related?: readonly string[];
  // Scope is bound by the host, never derived from a returned workspace id.
  current: () => boolean;
  resolve: (
    path: string,
    source: string,
    position: Point,
  ) => Promise<DefinitionTarget | null>;
  resolveOrList?: (
    path: string,
    source: string,
    position: Point,
  ) => Promise<DefinitionTarget | CandidatePage | null>;
  candidates?: (
    op: "implementation" | "typeDefinition" | "references" | "routes",
    path: string,
    source: string,
    position: Point,
  ) => Promise<CandidatePage>;
  begin?: (range: DefinitionTarget["range"], returnRange?: DefinitionTarget["range"]) => void;
  inspect?: (
    target: DefinitionTarget,
    valid: () => boolean,
    line: number,
  ) => void;
  dismiss?: () => void;
  show?: (
    operation: "definition" | "implementation" | "typeDefinition" | "references" | "routes",
    page: CandidatePage,
    valid: () => boolean,
    line: number,
    previewOnly?: boolean,
  ) => void;
  canRefresh?: boolean;
  cancel: () => void;
  invalidate: () => void;
  // The host must check the ticket again after any await before changing tabs.
  open: (
    target: DefinitionTarget,
    current: () => boolean,
    line: number,
  ) => void;
  unavailable: () => void;
}

function boundary(view: HTMLElement, p: Point): [Text, number] | null {
  const code = view.querySelector(`[data-file-line="${p.line + 1}"] code`);
  if (!code) return null;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let offset = p.character;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n as Text;
    if (offset <= text.length) return [text, offset];
    offset -= text.length;
  }
  return null;
}

// DOM text offsets and H1 positions are both UTF-16 code units. Never count the gutter.
export function revealJavaTarget(view: HTMLElement, target: DefinitionTarget, center = true, editor?: EditorView | null) {
  const { start, end } = target.range;
  const current = editor ?? editors.get(view);
  if (current && view.contains(current.dom)) {
    const positions = sourceCoordinates(target.text,current.state.doc);
    const anchor = positions?.offset(start), head = positions?.offset(end);
    if (anchor === undefined || head === undefined || head < anchor) return false;
    // CM6 的布尔滚动只保证可见。跳转随选区一次居中，历史返回由调用方恢复视口。
    current.dispatch({
      selection: { anchor, head },
      effects: center ? EditorView.scrollIntoView(anchor, { y: "center" }) : undefined,
    });
    current.focus();
    // Resolve the pending CM scroll measurement in the receiving layout
    // pass, before the browser can paint an uncentred target.
    if (center && current.scrollDOM.clientHeight) current.lineBlockAtHeight(current.scrollDOM.scrollTop);
    return true;
  }
  const from = boundary(view, start),
    to = boundary(view, end);
  if (!from || !to) return false;
  const selected = document.createRange();
  selected.setStart(...from);
  selected.setEnd(...to);
  if (selected.collapsed) return false;
  const lines = target.text.split("\n");
  for (let i = start.line; i <= end.line; i++) {
    if (
      view
        .querySelector(`[data-file-line="${i + 1}"] code`)
        ?.textContent?.replace(/(\r\n?|\n)$/, "") !==
      (lines[i]?.replace(/(\r\n?|\n)$/, "") || " ")
    )
      return false;
  }
  const selection = window.getSelection();
  if (!selection) return false;
  selection.removeAllRanges();
  selection.addRange(selected);
  if (center) from[0].parentElement?.scrollIntoView({ block: "center" });
  return true;
}

const editors = new WeakMap<HTMLElement,EditorView>();
type Action = "definition" | "implementation" | "typeDefinition" | "references" | "quickDefinition";
type Operation = Exclude<Action, "quickDefinition">;
const navigationOwners = new WeakMap<EditorView, {
  root: string;
  related: boolean;
  path: string;
  epoch: () => number;
  active: () => boolean;
  locate: (operation: Operation, from: number, to: number) => void;
}>();

type MapperLookup = {
  path: string;
  source: string;
  range: DefinitionTarget["range"];
  valid: () => boolean;
  confirm: () => Promise<boolean>;
};
const mapperActions = new WeakMap<EditorView, (lookup: MapperLookup) => void>();

// 复用快捷键绑定持有的视图、请求序号及历史记录，不移动光标或模拟输入。
export function findMapper(editor: EditorView, lookup: MapperLookup) {
  mapperActions.get(editor)?.(lookup);
}

// Re-enabling a language or returning to a project must not revive old actions.
function typeScope(path: string, root?: string) {
  const { binding, revision } = codeOptions.read();
  return () => codeOptions.allows(path, root) && codeOptions.read().binding === binding &&
    codeOptions.read().revision === revision;
}

export function typeDefinitionMenu(editor: EditorView | null, path: string, shortcut?: string) {
  return navigationItem(editor, path, "typeDefinition", "转到类型定义", shortcut);
}

export function selectionNavigation(editor: EditorView, path: string, shortcuts?: Shortcuts) {
  const entries = [];
  for (const [operation, label] of [
    ["definition", "转到定义"],
    ["implementation", "转到实现"],
    ["references", "查找引用"],
    ["typeDefinition", "转到类型定义"],
  ] as const) {
    const item = navigationItem(editor, path, operation, label, shortcuts?.label("editor." + operation));
    if (item) entries.push(item);
  }
  return entries;
}

function navigationItem(editor: EditorView | null, path: string, operation: Operation, label: string, shortcut?: string) {
  if (!editor) return;
  const owner = navigationOwners.get(editor);
  if (!owner || owner.path !== path || !owner.active()) return;
  const { doc, selection } = editor.state;
  if (selection.ranges.length !== 1) return;
  if (operation !== "definition" && !owner.related) return;
  if (doc.lineAt(selection.main.from).number !== doc.lineAt(selection.main.to).number) return;
  const current = typeScope(path, owner.root);
  const epoch = owner.epoch();
  return {
    id: operation === "typeDefinition" ? "type-definition" : operation,
    label,
    shortcut,
    onSelect() {
      if (navigationOwners.get(editor) !== owner || !owner.active() || !current() || owner.epoch() !== epoch ||
          editor.state.doc !== doc || !editor.state.selection.eq(selection)) return;
      owner.locate(operation, selection.main.from, selection.main.to);
    },
  };
}

export function bindJavaDefinition(
  view: HTMLElement,
  documents: Pick<DocumentsService, "watch">,
  root: string,
  path: string,
  source: string,
  host: JavaDefinitionHost,
) {
  const mapper = path.endsWith(".xml");
  let epoch = 0,
    live = true,
    ready = false,
    stop: (() => void) | undefined;
  let broken = false;
  const invalidate = (failed = false) => {
    if (live) {
      broken ||= failed;
      ready = !broken && !!host.canRefresh;
      epoch++;
      host.invalidate();
    }
  };
  // Reuse the panel event stream. An id-only notification cannot certify a new snapshot.
  void Promise.allSettled(
    [root, ...(host.related ?? [])].map((r) =>
      watchScope(documents, r, invalidate),
    ),
  )
    .then((results) => {
      const close = () => {
        for (const r of results) if (r.status === "fulfilled") r.value();
      };
      if (results.some((r) => r.status === "rejected")) {
        close();
        throw Error("无法监听关联目录");
      }
      return close;
    })
    .then((release) => {
      if (!live) {
        release();
        return;
      }
      stop = release;
      if (epoch === 0) ready = true;
    })
    .catch(() => {
      invalidate();
      ready = false;
    });
  let inspecting = false;
  if (host.editor) editors.set(view, host.editor);
  function key(event: KeyboardEvent, requested?: Action) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      event.metaKey ||
      view.closest('[hidden],[inert],[aria-hidden="true"]') ||
      (event.target instanceof Element &&
        event.target.closest(
          "input,textarea,[contenteditable=true]:not(.cm-content),[role=dialog],.xterm,[data-browser-viewport]",
        ))
    )
      return;
    if (
      event.target instanceof Element &&
      event.target !== view.ownerDocument.body &&
      !view.contains(event.target)
    )
      return;
    if (event.key === "Escape" && inspecting) {
      event.preventDefault();
      event.stopPropagation();
      inspecting = false;
      epoch++;
      host.cancel();
      host.dismiss?.();
      return;
    }
    if (host.shortcuts && !requested) return;
    const peek = requested ? requested === "quickDefinition" : event.ctrlKey &&
      event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "i";
    if (peek && (!codeOptions.read().inline || !host.inspect)) return;
    if (!requested && event.shiftKey && !peek) return;
    const operation = peek
      ? "definition"
      : requested && requested !== "quickDefinition" ? requested
      : event.altKey && event.key === "F7" && !event.ctrlKey
          ? "references"
          : event.ctrlKey && event.key.toLowerCase() === "b"
            ? event.altKey
              ? "implementation"
              : "definition"
            : null;
    if (!operation || (mapper && operation !== "definition")) return;
    const cm = host.editor;
    if (operation === "typeDefinition" && (!cm || !typeAction?.active() ||
        cm.state.selection.ranges.length !== 1 ||
        !(event.target instanceof Node && (cm.contentDOM.contains(event.target) ||
          (event.target === view.ownerDocument.body && cm.hasFocus))))) return;
    if (cm && event.target instanceof Node &&
        (cm.contentDOM.contains(event.target) || (event.target === view.ownerDocument.body && cm.hasFocus))) {
      if (cm.composing || !view.contains(cm.dom)) return;
      let {from,to}=cm.state.selection.main;
      // 键盘焦点在可编辑根节点时，CM 的光标是唯一依据。嵌套元素发出事件时只接受该元素中的显式选区。
      if (event.target !== cm.contentDOM && cm.contentDOM.contains(event.target)) {
        const selected = view.ownerDocument.getSelection();
        if (selected?.rangeCount && !selected.isCollapsed) {
          const range = selected.getRangeAt(0);
          if (event.target.contains(range.startContainer) && event.target.contains(range.endContainer)) {
            from=cm.posAtDOM(range.startContainer,range.startOffset);
            to=cm.posAtDOM(range.endContainer,range.endOffset);
          }
        }
      }
      event.preventDefault();
      if (peek || event.ctrlKey) event.stopPropagation();
      fromEditor(cm,operation,peek,from,to);
      return;
    }
    const selected = window.getSelection();
    if (!selected?.rangeCount) return;
    const range = selected.getRangeAt(0);
    const row = (
      range.startContainer instanceof Element
        ? range.startContainer
        : range.startContainer.parentElement
    )?.closest<HTMLElement>("[data-file-line]");
    const code = row?.matches(".cm-line") ? row : row?.querySelector("code");
    if (
      !code ||
      !row ||
      !view.contains(row) ||
      !code.contains(range.endContainer)
    )
      return;
    event.preventDefault();
    // Tauri debug builds also toggle DevTools in a document bubble listener.
    // Only consume the shortcut after a code selection has been verified.
    if (peek || event.ctrlKey) event.stopPropagation();
    const line = Number(row.dataset.fileLine) - 1;
    if (
      !ready ||
      !host.current() ||
      source.split("\n")[line]?.replace(/(\r\n?|\n)$/, "") !==
        code.textContent?.replace(/(\r\n?|\n)$/, "")
    ) {
      host.unavailable();
      return;
    }
    const before = document.createRange();
    before.selectNodeContents(code);
    before.setEnd(range.startContainer, range.startOffset);
    const character = before.toString().length;
    run(operation, peek, line, character, range.toString().length);
  }
  function fromEditor(cm:EditorView,operation:Exclude<Action,"quickDefinition">,peek:boolean,from:number,to:number) {
    const positions = sourceCoordinates(source,cm.state.doc);
    const start=positions?.point(from), end=positions?.point(to);
    if (!ready || !host.current() || !start || !end || start.line !== end.line) {
      host.unavailable();
      return;
    }
    run(operation,peek,start.line,start.character,end.character-start.character);
  }
  function run(operation: Exclude<Action,"quickDefinition">, peek:boolean, line:number, character:number, length:number, lookup?:MapperLookup & { selection: DefinitionTarget["range"] }) {
    const type = operation === "typeDefinition";
    const scope = type || mapper || lookup ? typeScope(path, root) : undefined;
    if ((scope && !scope()) || (type && !typeAction?.active())) return;
    inspecting = peek;
    const range = {
      start: { line, character },
      end: { line, character: character + length },
    };
    if (lookup) host.begin?.(range, lookup.selection);
    else host.begin?.(range);
    const ticket = ++epoch;
    const current = () => live && ready && epoch === ticket && host.current() &&
      (!scope || scope()) && (!type || !!typeAction?.active()) && (!lookup || lookup.valid());
    if (operation !== "definition") {
      if (!host.candidates || !host.show) {
        host.unavailable();
        return;
      }
      void host
        .candidates(operation, path, source, {
          line,
          character,
        })
        .then((page) => {
          if (current()) host.show?.(operation, page, current, line + 1);
        })
        .catch(() => {
          if (current()) host.unavailable();
        });
      return;
    }
    const position = { line, character };
    const query = () => host.resolveOrList
      ? host.resolveOrList(path, source, position)
      : host.resolve(path, source, position);
    const result = lookup
      ? lookup.confirm().then((ok) => ok && current() ? query() : null)
      : query();
    void result
      .then((target) => {
        if (!current()) return;
        if (!target || ("items" in target && !host.show)) {
          inspecting = false;
          host.unavailable();
          return;
        }
        if ("items" in target) {
          host.show?.("definition", target, current, line + 1, peek);
          return;
        }
        // Mapper 不能越过主根，也不能把当前 XML 的声明本身当作一次跳转。
        const { start, end } = target.range;
        if ((lookup && !(mapper ? target.path.endsWith(".java") : isMapperXml(root, target.path))) ||
            (/\.xml$/i.test(target.path) && !isMapperXml(root, target.path)) ||
            (mapper && (!insidePath(root, target.path) ||
              (pathKey(target.path) === pathKey(path) && start.line === line && end.line === line &&
               start.character <= character && character < end.character)))) {
          inspecting = false;
          host.unavailable();
          return;
        }
        if (peek) host.inspect?.(target, current, line + 1);
        else host.open(target, current, line + 1);
      })
      .catch(() => {
        if (current()) host.unavailable();
      });
  }
  const dismiss = () => {
    if (inspecting) {
      inspecting = false;
      epoch++;
      host.cancel();
      host.dismiss?.();
    }
  };
  const captureNavigation = (event: KeyboardEvent) => {
    if ((event.key === "Escape" && inspecting) || (event.ctrlKey && (event.shiftKey ? event.key.toLowerCase() === "i" : event.key.toLowerCase() === "b")))
      key(event);
  };
  const cm = host.editor;
  const owner = cm ? {
    root,
    related: !!(!mapper && host.candidates && host.show),
    path,
    epoch: () => epoch,
    active: (): boolean => live && ready && host.current() && codeOptions.allows(path, root) &&
      navigationOwners.get(cm) === owner && editors.get(view) === cm && !cm.composing &&
      view.contains(cm.dom) && !view.closest('[hidden],[inert],[aria-hidden="true"]'),
    locate: (operation: Operation, from: number, to: number) => fromEditor(cm, operation, false, from, to),
  } : undefined;
  const typeAction = owner?.related ? owner : undefined;
  if (cm && owner) navigationOwners.set(cm, owner);
  const locateMapper = (lookup: MapperLookup) => {
    if (!cm || !live || !ready || !host.current() || !lookup.valid() ||
        editors.get(view) !== cm || !view.contains(cm.dom) || cm.composing ||
        lookup.path !== path || lookup.source !== source ||
        view.closest('[hidden],[inert],[aria-hidden="true"]')) return;
    const { start, end } = lookup.range;
    const positions = sourceCoordinates(source, cm.state.doc);
    if (positions?.offset(start) === undefined || positions.offset(end) === undefined) return;
    const { from, to } = cm.state.selection.main;
    const first = positions.point(from), last = positions.point(to);
    if (!first || !last) return;
    run("definition", false, start.line, start.character, end.character - start.character, {
      ...lookup, selection: { start: first, end: last },
    });
  };
  if (cm && host.resolveOrList && (mapper || path.endsWith(".java")))
    mapperActions.set(cm, locateMapper);
  const bindings = (["definition","implementation","references","quickDefinition","typeDefinition"] as const)
    .map(action=>host.shortcuts?.bind("editor."+action, event=>{
      key(event,action);
      return event.defaultPrevented;
    }));
  const click = (event: MouseEvent) => {
    if (!host.editor || !event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0 ||
        event.defaultPrevented || !(event.target instanceof Element) ||
        !host.editor.contentDOM.contains(event.target) || !event.target.closest("[data-file-line]")) return;
    const at = host.editor.posAtCoords({x:event.clientX,y:event.clientY});
    if (at === null) return;
    if (host.editor.composing) return;
    event.preventDefault();
    fromEditor(host.editor,"definition",false,at,at);
  };
  view.addEventListener("click",click,true);
  view.ownerDocument.addEventListener("keydown", captureNavigation, true);
  view.addEventListener("dismiss-code-peek", dismiss);
  view.ownerDocument.addEventListener("keydown", key);
  return () => {
    live = false;
    if (host.editor && editors.get(view) === host.editor) editors.delete(view);
    if (cm && navigationOwners.get(cm) === owner) navigationOwners.delete(cm);
    if (cm && mapperActions.get(cm) === locateMapper) mapperActions.delete(cm);
    bindings.forEach(unbind => unbind?.());
    view.removeEventListener("click",click,true);
    epoch++;
    stop?.();
    host.cancel();
    view.ownerDocument.removeEventListener("keydown", captureNavigation, true);
    view.removeEventListener("dismiss-code-peek", dismiss);
    view.ownerDocument.removeEventListener("keydown", key);
  };
}
