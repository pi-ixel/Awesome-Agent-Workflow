import { useDocumentControls } from "../editor/workbenchBindings.ts";
import { docActionsChanged, docAt, docMode, markDocParameters } from "./javaDocs.ts";
import { CodeIcon, FileReadIcon } from "../../../shared/ui/icons.tsx";
import { IconButton } from "../../../shared/ui/IconButton.tsx";
import { ContextMenu } from "../../../shared/ui/ContextMenu.tsx";
import { useMenuController } from "../../../shared/ui/useMenuController.ts";
import type { EditorIntelligence } from "../editor/intelligence.ts";
import type { Shortcuts } from "../../workbench/service.ts";
import { editorAssistance, type DiagnosticReport } from "./editorAssistance.ts";
import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  lineNumbers,
  ViewPlugin,
  WidgetType,
  type ViewUpdate,
} from "@codemirror/view";
import hljs from "highlight.js/lib/common";
import {
  MarkdownSourceEditor,
  type MarkdownEditorApi,
} from "./MarkdownSourceEditor.tsx";
import type { DocumentEditor } from "../types.ts";

// 行号不属于可编辑正文。由 CM 还原实际逻辑行，避免软换行、折叠和滚动时按像素猜行。
const locateNumber = lineNumbers({
  domEventHandlers: {
    pointerdown(view, block, event) {
      if (
        !(event instanceof PointerEvent) ||
        !event.isPrimary ||
        event.button !== 0 ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.defaultPrevented ||
        view.composing ||
        view.state.readOnly ||
        !(event.target instanceof HTMLElement) ||
        !event.target.matches(".cm-gutterElement[data-annotation-line]")
      )
        return false;
      const line = view.state.doc.lineAt(block.from);
      if (String(line.number) !== event.target.dataset.annotationLine)
        return false;
      // 允许批注层继续跟踪跨行拖动。CM 会对已处理的指针事件调用 preventDefault。
      view.dispatch({
        selection: { anchor: line.from },
        userEvent: "select.pointer",
      });
      view.focus();
      return true;
    },
  },
});

// 保持行内的文字归 CM 管理。高亮器只提供可见区的样式区间，绝不挂载其 HTML。
function syntax(language: string): Extension {
  const supported = hljs.getLanguage(language);
  function build(view: EditorView) {
    const marks: Range<Decoration>[] = [];
    const doc = view.state.doc;
    for (const { from, to } of view.visibleRanges) {
      for (let at = from; at <= to;) {
        const line = doc.lineAt(at);
        const start = Math.max(at, line.from);
        const end = Math.min(to, line.to);
        if (end > start)
          marks.push(
            Decoration.mark({ tagName: "code", class: "pl-2" }).range(
              start,
              end,
            ),
          );
        at = line.to + 1;
      }
    }
    return Decoration.set(marks, true);
  }
  function tokens(view: EditorView) {
    const marks: Range<Decoration>[] = [];
    if (!supported) return Decoration.none;
    const template = document.createElement("template");
    const doc = view.state.doc;
    function highlight(from: number, to: number) {
      const text = doc.sliceString(from, to);
      template.innerHTML = hljs.highlight(text, {
        language,
        ignoreIllegals: true,
      }).value;
      if (template.content.textContent !== text) return;
      let offset = from;
      function visit(node: Node) {
        const start = offset;
        if (node.nodeType === Node.TEXT_NODE)
          offset += node.textContent?.length ?? 0;
        else for (const child of node.childNodes) visit(child);
        if (node instanceof HTMLElement && node.className && offset > start) {
          const docComment = language === "java" && node.classList.contains("hljs-comment")
            && node.textContent?.startsWith("/**");
          marks.push(
            Decoration.mark({ class: docComment ? "hljs-comment aaw-javadoc" : node.className }).range(start, offset),
          );
          if (docComment)
            markDocParameters(node.textContent, (a, b) => {
              marks.push(Decoration.mark({ class: "aaw-doc-param" }).range(start + a, start + b));
            });
        }
      }
      visit(template.content);
    }
    for (const { from, to } of view.visibleRanges) {
      // 优先沿行边界切块。单行很长时按 UTF-16 安全边界继续，不能遗漏尾部。
      for (let start = from; start < to;) {
        let end = Math.min(start + 32768, to);
        if (end < to) {
          const boundary = doc.lineAt(end).from;
          if (boundary > start) end = boundary;
          else if (/[\uD800-\uDBFF]/.test(doc.sliceString(end - 1, end))) end--;
        }
        highlight(start, end);
        start = end;
      }
    }
    return Decoration.set(marks, true);
  }
  return [
    EditorView.outerDecorations.of(build),
    EditorView.theme({
      ".aaw-javadoc": { color: "var(--color-ok-ink)" },
      ".aaw-doc-param": { color: "var(--color-ink)" },
      ".aaw-javadoc .hljs-doctag": {
        color: "inherit",
        fontWeight: "600",
        textDecoration: "underline",
        textUnderlineOffset: "0.15em",
      },
    }),
    ViewPlugin.fromClass(
      class {
        decorations;
        constructor(view: EditorView) {
          this.decorations = tokens(view);
        }
        update(update: ViewUpdate) {
          if (update.docChanged || update.viewportChanged)
            this.decorations = tokens(update.view);
        }
      },
      { decorations: (p) => p.decorations },
    ),
  ];
}

class PeekWidget extends WidgetType {
  constructor(readonly target: HTMLElement) {
    super();
  }
  toDOM() {
    return this.target;
  }
  override eq(other: PeekWidget) {
    return other.target === this.target;
  }
}

export function SourceEditor({
  editor,
  ownerProject,
  contextTab,
  path,
  wrap,
  onReady,
  onTools,
  extensions,
  intelligence,
  shortcuts,
  onDiagnostics,
  gutterLane,
  markerWidth,
  peekLine,
  peek,
  restoring,
  navigationSeed,
}: {
  editor: DocumentEditor;
  ownerProject?: string;
  contextTab?: string;
  path: string;
  wrap: boolean;
  onReady: (view: EditorView | null) => void;
  onTools: (api: MarkdownEditorApi | null) => void;
  extensions?: Extension;
  intelligence?: EditorIntelligence;
  shortcuts?: Shortcuts;
  onDiagnostics?: (report: DiagnosticReport | undefined) => void;
  gutterLane?: (index: number, docAction?: ReactNode) => ReactNode;
  markerWidth: number | string;
  peekLine?: number;
  peek?: ReactNode;
  restoring?: boolean;
  navigationSeed?: string;
}) {
  const java = /\.java$/i.test(path);
  const { preferences, preferenceService } = useDocumentControls();
  const all = preferences.renderJavaDocs;
  const { menu, open, dismiss } = useMenuController();
  const [slots, setSlots] = useState<readonly HTMLElement[]>([]);
  if (java && !markerWidth) markerWidth = 22;
  const markerSize =
    typeof markerWidth === "number" ? markerWidth + "px" : markerWidth;
  // 仅请求测量不足以令 CM 复测可见行：展开标记列时滚动容器尺寸可能不变。
  // 通过主题同步预留整列，切换主题时 CM 会重新测量正文，再更新所有边栏行高。
  const markerLayout = useMemo(
    () => EditorView.theme({ ".aaw-source-markers": { width: markerSize } }),
    [markerSize],
  );
  const lane = useMemo(() => {
    const elements = new Set<HTMLElement>();
    const views = new WeakMap<HTMLElement, EditorView>();
    let queued = false;
    const refresh = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        setSlots([...elements]);
      });
    };
    class Marker extends GutterMarker {
      constructor(readonly index: number) {
        super();
      }
      override eq(other: Marker) {
        return other.index === this.index;
      }
      override toDOM(view: EditorView) {
        const row = document.createElement("span");
        row.dataset.codeGutterLine = String(this.index + 1);
        row.dataset.annotationGutter = "";
        row.className = "flex items-start";
        views.set(row, view);
        elements.add(row);
        refresh();
        return row;
      }
      override destroy(dom: Node) {
        elements.delete(dom as HTMLElement);
        refresh();
      }
    }
    return {
      views,
      refresh,
      gutter: gutter({
        class: "aaw-source-markers",
        renderEmptyElements: true,
        lineMarker(view, line) {
          return new Marker(view.state.doc.lineAt(line.from).number - 1);
        },
      }),
    };
  }, []);
  const highlighting = useMemo(
    () => syntax(path.split(".").at(-1)?.toLowerCase() ?? "text"),
    [path],
  );
  const assistance = useMemo(
    () =>
      intelligence
        ? editorAssistance({
            editor,
            path,
            ownerProject,
            provider: intelligence,
            shortcuts,
            onDiagnostics,
          })
        : [],
    [editor, path, ownerProject, intelligence, shortcuts, onDiagnostics],
  );
  const anchor = useMemo(() => document.createElement("div"), []);
  const extra = useMemo(
    () => [
      ViewPlugin.fromClass(
        class {
          constructor(view: EditorView) {
            this.sync(view);
          }
          update(update: ViewUpdate) {
            if (docActionsChanged(update.startState, update.state))
              lane.refresh();
            if (update.docChanged || update.viewportChanged)
              this.sync(update.view);
          }
          sync(view: EditorView) {
            // CM 默认对辅助设备隐藏整个边栏。这里的导航按钮需要保持可访问。
            queueMicrotask(() => {
              const gutters = view.scrollDOM.querySelector(".cm-gutters");
              if (!gutters) return;
              gutters.removeAttribute("aria-hidden");
              const width =
                "calc(" +
                Math.max(2, String(view.state.doc.lines).length) +
                "ch + 10px)";
              for (const el of gutters.querySelectorAll<HTMLElement>(
                ".cm-lineNumbers .cm-gutterElement",
              )) {
                const number = el.textContent ?? "";
                if (!/^\d+$/.test(number)) continue;
                el.dataset.annotationLine = number;
                el.style.width = width;
                el.style.boxSizing = "border-box";
                el.style.paddingLeft = "4px";
                el.style.paddingRight = "6px";
                el.style.left = markerSize;
              }
            });
          }
        },
      ),
      locateNumber,
      markerLayout,
      ...(markerWidth ? [lane.gutter] : []),
      ...(java
        ? [
            docMode(all),
            EditorView.theme({
              ".aaw-doc-card": {
                display: "inline-block",
                background:
                  "color-mix(in srgb,var(--color-ok-ink) 6%,transparent)",
                borderLeft: "3px solid var(--color-ok-ink)",
                padding: "4px 10px",
                color: "var(--color-ink)",
                whiteSpace: "pre-wrap",
                // On narrow panes reclaim indentation before wrapping any text.
                "--card-indent": "clamp(0ch, 100% - 16em, var(--doc-indent))",
                marginLeft: "calc(var(--card-indent) - var(--doc-indent))",
                width: "min(28em, 100% - var(--card-indent) - 0.5rem - 1px)",
                overflowWrap: "anywhere",
              },
              ".aaw-doc-card > .block:first-child": { fontWeight: "600" },
              ".aaw-doc-field": {
                display: "flex",
                flexWrap: "wrap",
              },
              ".aaw-doc-field > :first-child": { width: "4em" },
              ".aaw-doc-field > :last-child": { flex: "1 0 min(8em, 100%)" },
              ".aaw-doc-field .aaw-doc-param": { marginRight: "0.5em" },
            }),
          ]
        : []),
      highlighting,
      assistance,
      extensions ?? [],
      peekLine
        ? EditorView.decorations.compute(["doc"], (state) => {
            if (peekLine > state.doc.lines || peekLine < 1)
              return Decoration.none;
            return Decoration.set([
              Decoration.widget({
                widget: new PeekWidget(anchor),
                block: true,
                side: 1,
              }).range(state.doc.line(peekLine).to),
            ]);
          })
        : [],
    ],
    [
      java,
      all,
      markerWidth,
      markerSize,
      markerLayout,
      lane,
      highlighting,
      assistance,
      extensions,
      peekLine,
      anchor,
    ],
  );
  return (
    <>
      <MarkdownSourceEditor
        editor={editor}
        ownerProject={ownerProject}
        contextTab={contextTab}
        path={path}
        wrap={wrap}
        active={!restoring}
        navigationSeed={navigationSeed}
        onReady={onTools}
        onView={onReady}
        sourceExtensions={extra}
      />
      {markerWidth !== 0 &&
        slots.map((slot) => {
          const view = lane.views.get(slot);
          const line = Number(slot.dataset.codeGutterLine);
          const action =
            java && view && view.dom.isConnected
              ? docAt(view, line)
              : undefined;
          const label = action?.rendered ? "显示注释源码" : "渲染文档注释";
          const docAction = action ? (
            <IconButton
              iconSize="compact"
              type="button"
              aria-label={label}
              data-hint={label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => action.change()}
              onContextMenu={(e) => {
                if (!preferenceService) return;
                e.preventDefault();
                e.stopPropagation();
                open(
                  "java-docs",
                  "文档注释",
                  [
                    {
                      id: "all",
                      label: "渲染全部文档注释",
                      checked: all,
                      onSelect: () => {
                        preferenceService.update({ renderJavaDocs: !all });
                        action.change(!all);
                      },
                    },
                  ],
                  { x: e.clientX, y: e.clientY, side: "bottom" },
                );
              }}
            >
              {action.rendered ? <CodeIcon /> : <FileReadIcon />}
            </IconButton>
          ) : undefined;
          return createPortal(
            gutterLane ? gutterLane(line - 1, docAction) : docAction,
            slot,
            slot.dataset.codeGutterLine,
          );
        })}
      {menu && (
        <ContextMenu
          entries={menu.entries}
          label={menu.label}
          placement={menu.placement}
          trigger={menu.trigger}
          closing={menu.closing}
          onDismiss={dismiss}
        />
      )}
      {peek && createPortal(peek, anchor)}
    </>
  );
}
