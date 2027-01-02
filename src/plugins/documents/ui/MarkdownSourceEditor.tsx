import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { usePanelLocation } from "../../../shared/ui/panelLocation.ts";
import { bindEditorLocation } from "./editorLocation.ts";
import { useDocumentControls } from "../editor/workbenchBindings.ts";
import { historyField, redoDepth, undoDepth } from "@codemirror/commands";
import { openHistory } from "../editor/history.ts";
import {
  bindSourceCommands,
  managedCommands,
  separateHistory,
  sourcePreferences,
} from "./sourceCommands.ts";
import { indentation, inferIndent } from "../editor/indentation.ts";
import { editorFocusChanged } from "../editor/chatContext.ts";
import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import {
  Compartment,
  EditorState,
  Text,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import {
  markdownFindExtension,
  markdownFindView,
  type MarkdownFind,
} from "./markdownFind.ts";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { isRemoteProjectPath, pathKey } from "../../../shared/panelPaths.ts";
import { useStore } from "zustand";
import type { DocumentEditor } from "../types.ts";
export interface MarkdownEditorApi {
  readonly contextView?: {view: EditorView; path:string};
  readonly readOnly?: boolean;
  reveal: (line: number) => void;
  find: MarkdownFind;
  selection: () => {
    from: number;
    to: number;
    startLine: number;
    endLine: number;
  } | null;
  select: (from: number, to: number) => void;
  range: (from: number, to: number) => Range | null;
}

/** CodeMirror creates its own fold and search hints outside React. */
function connectEditorHints(root: HTMLElement) {
  const translate = () => {
    for (const element of root.querySelectorAll<HTMLElement>("[title]")) {
      const label = element.getAttribute("title");
      if (label) element.dataset.hint = label;
      element.removeAttribute("title");
    }
  };
  translate();
  const observer = new MutationObserver(translate);
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["title"],
  });
  return () => observer.disconnect();
}
const lineNumbers = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged)
        this.decorations = this.build(update.view);
    }
    build(view: EditorView) {
      const lines = new Set<number>();
      for (const range of view.visibleRanges)
        for (let at = range.from; at <= range.to;) {
          const line = view.state.doc.lineAt(at);
          lines.add(line.from);
          at = line.to + 1;
        }
      return Decoration.set(
        [...lines]
          .sort((a, b) => a - b)
          .map((at) =>
            Decoration.line({
              attributes: {
                "data-file-line": String(view.state.doc.lineAt(at).number),
                id: `panel-line-${view.state.doc.lineAt(at).number}`,
              },
            }).range(at),
          ),
      );
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
const editorTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "var(--color-ink)",
    backgroundColor: "var(--color-base)",
    fontSize: "var(--text-ui-base)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)",
    lineHeight: "1.75",
  },
  ".cm-content": { caretColor: "var(--color-ink)", padding: "8px 0" },
  ".cm-line": { padding: "0 12px" },
  ".cm-gutters": {
    backgroundColor: "var(--color-base)",
    color: "var(--color-ink-subtlest)",
    borderRight: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    minWidth: "3ch",
    padding: "0 8px 0 12px",
    fontSize: "var(--text-ui-sm)",
    lineHeight: "calc(var(--text-ui-base) * 1.75)",
    fontVariantNumeric: "tabular-nums",
  },
  ".cm-foldGutter": { width: "max(20px, calc(var(--ui-icon-unit) * 20))" },
  ".cm-foldGutter .cm-gutterElement": { textAlign: "center" },
  // Opacity keeps the fold target and its width stable while the pointer moves.
  ".cm-foldGutter span[data-hint]": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "max(16px, calc(var(--ui-icon-unit) * 16))",
    height: "max(16px, calc(var(--ui-icon-unit) * 16))",
    padding: "0",
    borderRadius: "var(--radius-control)",
    verticalAlign: "middle",
    fontSize: "0",
    color: "var(--color-ink-subtle)",
    opacity: "0",
  },
  ".cm-foldGutter span[data-hint]::before": {
    content: '""',
    width: "calc(var(--ui-icon-unit) * 4)",
    height: "calc(var(--ui-icon-unit) * 4)",
    borderRight: "1.5px solid currentColor",
    borderBottom: "1.5px solid currentColor",
    transform: "translateY(-1px) rotate(45deg)",
  },
  '.cm-gutters:hover .cm-foldGutter span[data-hint], .cm-foldGutter span[data-hint="展开此处"]':
    { opacity: "1" },
  '.cm-foldGutter span[data-hint="展开此处"]::before': {
    transform: "translateX(-1px) rotate(-45deg)",
  },
  ".cm-foldGutter span[data-hint]:hover": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-selected)",
  },
  "@media (hover: none)": {
    ".cm-foldGutter span[data-hint]": { opacity: "1" },
  },
  ".cm-cursor": { borderLeftColor: "var(--color-ink)" },
  // CodeMirror draws selection rectangles behind the text and line decorations.
  // An opaque active line masks the selection in the light theme.
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--color-ink) 6%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--color-ink)",
    fontWeight: "500",
  },
  ".cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--color-accent-ink) 25%, var(--color-base))",
  },
  // Match the focused drawSelection layer, including its built-in light theme.
  "&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--color-accent-ink) 30%, var(--color-base))",
  },
  ".cm-selectionMatch": {
    backgroundColor: "color-mix(in srgb, var(--color-ok-ink) 12%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "transparent",
    outline: "1px solid var(--color-accent-ink)",
    outlineOffset: "-1px",
  },
  ".cm-panels": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-surface)",
    borderColor: "var(--color-line)",
  },
  // CM derives the drag auto-scroll boundary from the top of the panel.
  // Keep its rect at the viewport bottom even when the find UI is external.
  ".cm-panels:has(> .aaw-markdown-find-anchor:only-child)": {
    height: "0",
    border: "0",
    overflow: "hidden",
  },
  ".cm-textfield": {
    color: "var(--color-ink)",
    backgroundColor: "var(--color-base)",
    borderColor: "var(--color-line)",
  },
  ".cm-button": {
    color: "var(--color-ink)",
    backgroundImage: "none",
    backgroundColor: "var(--color-raised)",
    borderColor: "var(--color-line)",
  },
});
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, color: "var(--color-accent-ink)", fontWeight: "600" },
    {
      tag: tags.link,
      color: "var(--color-accent-ink)",
      textDecoration: "underline",
    },
    { tag: tags.monospace, color: "var(--color-ok-ink)" },
    { tag: tags.emphasis, fontStyle: "italic" },
    { tag: tags.strong, fontWeight: "bold" },
  ]),
);
export function MarkdownSourceEditor({
  editor,
  ownerProject,
  contextTab,
  path,
  wrap,
  active,
  onReady,
  onView,
  sourceExtensions,
  navigationSeed,
}: {
  editor: DocumentEditor;
  ownerProject?: string;
  contextTab?: string;
  onView?: (view: EditorView | null) => void;
  sourceExtensions?: Extension;
  navigationSeed?: string;
  path: string;
  wrap: boolean;
  active: boolean;
  onReady: (api: MarkdownEditorApi | null) => void;
}) {
  const root = useRef<HTMLDivElement>(null),
    viewRef = useRef<EditorView | null>(null);

  const {
    preferences: { fontSize, fontFamily, tabSize },
    shortcuts,
  } = useDocumentControls();
  const preferences = useMemo(() => new Compartment(), []);
  const isSource = !!sourceExtensions;
  const readOnly = isSource && isRemoteProjectPath(path);
  const source = useMemo(() => new Compartment(), []);
  const wrapping = useMemo(() => new Compartment(), []);
  // A jump may set selection and scroll as soon as onView runs. Build the
  // first layout with the final extensions; keep subsequent changes in place.
  const wrappingMode = useMemo(() => wrap ? EditorView.lineWrapping : [], [wrap]);
  const sourceMode = useMemo(() => sourceExtensions ?? [], [sourceExtensions]);
  const modes = useRef({ wrappingMode, sourceMode, tabSize, fontSize, fontFamily });
  const applied = useRef<{
    tabSize: number; unit: string; fontSize: number; fontFamily: string;
  } | null>(null);
  const firstIndent = useRef<ReturnType<typeof inferIndent> | null>(null);
  useLayoutEffect(() => {
    modes.current = { wrappingMode, sourceMode, tabSize, fontSize, fontFamily };
  }, [wrappingMode, sourceMode, tabSize, fontSize, fontFamily]);
  const text = useStore(editor.state, state => state.documents[pathKey(path)]?.text);
  const value = text ?? "";
  const waiting = navigationSeed !== undefined && text === undefined;
  // A verified navigation handoff is display-only until disk and draft recovery finish.
  // Keep one view so the first paint already has the gutter, wrapping and selection.
  const seed = useRef(navigationSeed);
  const barrier = useMemo(() => new Compartment(), []);
  const historyOwner = useRef<ReturnType<typeof openHistory>>(undefined);
  const location = usePanelLocation();
  useLayoutEffect(() => {
    const initial = editor.snapshot(path);
    const owner = initial && !readOnly && ownerProject
      ? openHistory(editor, initial, ownerProject, contextTab)
      : undefined;
    historyOwner.current = owner;
    const history = owner?.history;
    // Initialise the first layout before onView can reveal a navigation target.
    const doc = Text.of((initial?.text ?? seed.current ?? "").split(/\r\n?|\n/));
    const { tabSize, fontSize, fontFamily } = modes.current;
    firstIndent.current = inferIndent(doc);
    const indent = indentation({}, firstIndent.current, tabSize);
    applied.current = { ...indent, fontSize, fontFamily };
    const view = new EditorView({
      parent: root.current!,
      state: EditorState.create({
        doc,
        extensions: [
          readOnly
            ? [
                EditorState.readOnly.of(true),
                EditorView.editable.of(false),
                EditorView.contentAttributes.of({
                  "aria-readonly": "true",
                  tabindex: "0",
                }),
                EditorState.changeFilter.of(
                  (tr) =>
                    !tr.docChanged ||
                    tr.annotation(Transaction.remote) === true,
                ),
              ]
            : [],
          barrier.of(!initial && seed.current !== undefined ? [
            EditorState.readOnly.of(true),
            EditorView.contentAttributes.of({ "aria-readonly": "true" }),
            EditorState.changeFilter.of(tr => !tr.docChanged || tr.annotation(Transaction.remote) === true),
          ] : []),
          preferences.of(sourcePreferences(
            path, indent.tabSize, fontSize, fontFamily, indent.unit,
          )),
          source.of(modes.current.sourceMode),
          shortcuts ? managedCommands : [],
          basicSetup,
          history === undefined ? [] : historyField.init(() => history),
          markdownFindExtension,
          EditorState.phrases.of({
            "Go to line": "跳转到行",
            go: "跳转",
            Find: "查找",
            Replace: "替换",
            next: "下一个",
            previous: "上一个",
            all: "全部",
            "match case": "区分大小写",
            regexp: "正则表达式",
            "by word": "全词匹配",
            replace: "替换",
            "replace all": "全部替换",
            close: "关闭",
            "Fold line": "折叠此处",
            "Unfold line": "展开此处",
          }),
          isSource ? [] : [markdown(), highlight],
          editorTheme,
          lineNumbers,
          wrapping.of(modes.current.wrappingMode),
          EditorView.contentAttributes.of({
            "aria-label": isSource ? "文件源码" : "Markdown 源码编辑器",
            "aria-multiline": "true",
          }),
          shortcuts || readOnly
            ? []
            : keymap.of([
                {
                  key: "Mod-s",
                  preventDefault: true,
                  run: () => {
                    void editor.save(path);
                    return true;
                  },
                },
              ]),
          EditorView.updateListener.of((update) => {
            if (!update.startState.readOnly && update.docChanged)
              editor.edit(path, update.state.doc.toString());
            if (update.docChanged || update.selectionSet) {
              // 恢复光标也会触发 selectionSet，不能因此重复发送上次引用。
              editorFocusChanged(update.view, !update.docChanged &&
                update.transactions.some((tr) => {
                  const event = tr.annotation(Transaction.userEvent);
                  return event === "select" || event === "select.pointer";
                }));
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    const savePosition = bindEditorLocation(view, path, location);
    if (isSource) view.scrollDOM.dataset.codeScroll = "";
    const unbind = editor.bindTransactions(path, (changes, origin) => {
      if (
        view.state.readOnly ||
        view.composing ||
        view.state.doc.toString() !== editor.snapshot(path)?.text
      )
        return false;
      view.dispatch({
        changes,
        userEvent: "input." + origin,
        annotations: origin === "format" ? separateHistory : undefined,
      });
      return true;
    });
    const unbindCommands = shortcuts
      ? bindSourceCommands(shortcuts, view)
      : undefined;
    onView?.(view);
    view.scrollDOM
      .querySelector(".cm-gutters")
      ?.setAttribute("data-annotation-gutter", "");
    const disconnectHints = connectEditorHints(view.dom);
    onReady({
      contextView: {view,path},
      get readOnly() { return view.state.readOnly; },
      find: view.plugin(markdownFindView)!,
      selection: () => {
        const selected = view.state.selection.main;
        return selected.empty
          ? null
          : {
              from: selected.from,
              to: selected.to,
              startLine: view.state.doc.lineAt(selected.from).number,
              endLine: view.state.doc.lineAt(selected.to).number,
            };
      },
      select: (from, to) => {
        view.dispatch({
          selection: { anchor: from, head: to },
          effects: EditorView.scrollIntoView(from, { y: "center" }),
        });
        view.focus();
      },
      range: (from, to) => {
        if (
          !view.visibleRanges.some(
            (range) => from >= range.from && to <= range.to,
          )
        )
          return null;
        try {
          const start = view.domAtPos(from),
            end = view.domAtPos(to),
            range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          return range;
        } catch {
          return null;
        }
      },
      reveal: (line) => {
        const target = view.state.doc.line(
          Math.max(1, Math.min(view.state.doc.lines, line)),
        );
        view.dispatch({
          selection: { anchor: target.from },
          effects: EditorView.scrollIntoView(target.from, { y: "center" }),
        });
        view.focus();
      },
    });
    return () => {
      savePosition?.();
      const doc = editor.snapshot(path);
      const activeOwner = historyOwner.current;
      if (
        activeOwner &&
        doc &&
        (undoDepth(view.state) || redoDepth(view.state)) &&
        doc.text === view.state.doc.toString()
      )
        activeOwner.park(doc, view.state.field(historyField));
      unbindCommands?.();
      unbind();
      onView?.(null);
      disconnectHints();
      onReady(null);
      viewRef.current = null;
      view.destroy();
    };
  }, [
    editor,
    ownerProject,
    contextTab,
    path,
    onReady,
    barrier,
    location,
    wrapping,
    isSource,
    readOnly,
    source,
    onView,
    shortcuts,
    preferences,
  ]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const inferred = firstIndent.current ?? inferIndent(view.state.doc);
    firstIndent.current = null;
    let current = true;
    function configure(options: Parameters<typeof indentation>[0]) {
      if (!current || !view || view !== viewRef.current) return;
      const indent = indentation(options, inferred, tabSize);
      const prior = applied.current;
      if (prior && prior.tabSize === indent.tabSize && prior.unit === indent.unit &&
          prior.fontSize === fontSize && prior.fontFamily === fontFamily) return;
      applied.current = { ...indent, fontSize, fontFamily };
      view.dispatch({
        effects: preferences.reconfigure(
          sourcePreferences(path, indent.tabSize, fontSize, fontFamily, indent.unit),
        ),
      });
    }
    configure({});
    if (!readOnly) void editor.indentOptions?.(path).then(configure, () => {});
    return () => { current = false; };
  }, [preferences, ownerProject, contextTab, path, tabSize, fontSize, fontFamily, shortcuts, editor, readOnly, onReady, onView, isSource]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && source.get(view.state) !== sourceMode)
      view.dispatch({ effects: source.reconfigure(sourceMode) });
  }, [source, sourceMode]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (waiting || !view || seed.current === undefined) return;
    const doc = editor.snapshot(path);
    if (!doc) return;
    seed.current = undefined;
    if (!historyOwner.current && ownerProject && !readOnly)
      historyOwner.current = openHistory(editor, doc, ownerProject, contextTab);
    // A recovered draft may differ from the disk handoff. Replace before
    // unlocking, never turning that replacement into an edit or undo entry.
    const changed = view.state.doc.toString() !== doc.text;
    view.dispatch({
      effects: barrier.reconfigure([]),
      ...(changed ? {
        changes: { from: 0, to: view.state.doc.length, insert: doc.text },
        selection: { anchor: 0 },
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      } : {}),
    });
  }, [waiting, editor, path, ownerProject, contextTab, readOnly, barrier]);
  useEffect(() => {
    const view = viewRef.current;
    if (!waiting && view && view.state.doc.toString() !== value)
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [
          Transaction.addToHistory.of(false),
          Transaction.remote.of(true),
        ],
      });
  }, [waiting, value]);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && wrapping.get(view.state) !== wrappingMode)
      view.dispatch({ effects: wrapping.reconfigure(wrappingMode) });
  }, [wrapping, wrappingMode]);
  useEffect(() => {
    if (active) {
      viewRef.current?.requestMeasure();
      viewRef.current?.focus();
    }
  }, [active, ownerProject]);
  return (
    <div
      ref={root}
      className="h-full min-h-0 min-w-0 flex-1 overflow-hidden"
      data-shortcut-scope="editor"
      data-source-editor={isSource || undefined}
      data-markdown-editor={!isSource || undefined}
    />
  );
}
