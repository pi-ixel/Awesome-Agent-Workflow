import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  deleteLine,
  moveLineDown,
  moveLineUp,
  redo,
  toggleLineComment,
  undo,
  indentWithTab,
  isolateHistory,
} from "@codemirror/commands";
import {
  gotoLine,
  selectNextOccurrence,
  SearchCursor,
} from "@codemirror/search";
import { EditorView, keymap, type Command } from "@codemirror/view";
import { Prec, EditorState, EditorSelection } from "@codemirror/state";
import { indentService, indentUnit } from "@codemirror/language";
import {
  duplicate,
  extendSelection,
  shrinkSelection,
  selectionHistory,
} from "./selectionCommands.ts";
import type { Shortcuts } from "../../workbench/service.ts";

export const separateHistory = isolateHistory.of("full");

const commands: Readonly<Record<string, Command>> = {
  undo,
  redo,
  duplicate,
  extendSelection,
  shrinkSelection,
  goToLine: gotoLine,
  toggleComment: toggleLineComment,
  moveLineUp,
  deleteLine,
  splitLine(view) {
    if (view.state.readOnly) return false;
    // Ctrl+Enter 曾用于引用选区。拆行只插入换行，不能删除选中的代码。
    const change = view.state.changeByRange(({ head }) => ({
      changes: { from: head, insert: view.state.lineBreak },
      range: EditorSelection.cursor(head),
    }));
    view.dispatch({
      ...change,
      scrollIntoView: true,
      userEvent: "input",
      annotations: separateHistory,
    });
    return true;
  },
  moveLineDown,
  copyLineUp,
  copyLineDown,
  selectNext: selectNextOccurrence,
  selectAllMatches(view) {
    const state = view.state;
    const selection = state.selection.main;
    const word = selection.empty ? state.wordAt(selection.head) : selection;
    if (!word) return false;
    const cursor = new SearchCursor(
      state.doc,
      state.sliceDoc(word.from, word.to),
    );
    const ranges = [];
    let main = 0;
    for (let match = cursor.next(); !match.done; match = cursor.next()) {
      const { from, to } = match.value;
      if (selection.empty) {
        const whole = state.wordAt(from);
        if (whole?.from !== from || whole.to !== to) continue;
      }
      if (from === word.from) main = ranges.length;
      ranges.push(EditorSelection.range(from, to));
    }
    if (!ranges.length) return false;
    view.dispatch({
      selection: EditorSelection.create(ranges, main),
      userEvent: "select.search.matches",
    });
    return true;
  },
  cursorAbove: addCursorAbove,
  cursorBelow: addCursorBelow,
};

export function bindSourceCommands(shortcuts: Shortcuts, view: EditorView) {
  const unbind = Object.entries(commands).map(([action, run]) =>
    shortcuts.bind("editor." + action, (event) => {
      if (
        view.composing ||
        !(event.target instanceof Node) ||
        !view.contentDOM.contains(event.target)
      )
        return false;
      run(view);
      return true;
    }),
  );
  return () => unbind.forEach((stop) => stop());
}

// 工作台在捕获阶段优先分发。已清除或重绑的旧键不能再落到 CM6 内置动作。
const fallbackKeys = new Set([
  "Ctrl+z",
  "Ctrl+y",
  "Ctrl+Shift+z",
  "Ctrl+d",
  "Ctrl+enter",
  "Ctrl+Shift+k",
  "Ctrl+Shift+w",
  "Ctrl+w",
  "Ctrl+r",
  "Ctrl+ ",
  "Alt+j",
  "Ctrl+Alt+Shift+j",
  "Ctrl+f",
  "Ctrl+h",
  "Ctrl+g",
  "Ctrl+s",
  "Ctrl+/",
  "Ctrl+Shift+l",
  "Alt+arrowup",
  "Alt+arrowdown",
  "Alt+Shift+arrowup",
  "Alt+Shift+arrowdown",
  "Ctrl+Alt+arrowup",
  "Ctrl+Alt+arrowdown",
]);
export const managedCommands = Prec.highest([
  selectionHistory,
  // 同一位置的复制和删除连续发生时，仍应每次撤销一个动作。
  EditorState.transactionExtender.of((tr) =>
    tr.isUserEvent("input.copyline") || tr.isUserEvent("delete.line")
      ? { annotations: separateHistory }
      : null,
  ),
  EditorView.domEventHandlers({
    keydown(event, view) {
      if (
        view.composing ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.metaKey ||
        event.getModifierState("AltGraph")
      )
        return false;
      const chord =
        (event.ctrlKey ? "Ctrl+" : "") +
        (event.altKey ? "Alt+" : "") +
        (event.shiftKey ? "Shift+" : "") +
        event.key.toLowerCase();
      return fallbackKeys.has(chord);
    },
  }),
]);

export function sourcePreferences(
  path: string,
  tabSize: number,
  fontSize: number,
  fontFamily: string,
  unit = " ".repeat(tabSize),
) {
  const line = /\.(py|sh|rb|ya?ml|toml|pl|ps1)$/i.test(path)
    ? "#"
    : /\.(java|rs|[jt]sx?|go|kts?|c|cc|cpp|cs|h|hpp|swift|scala|php|dart)$/i.test(
          path,
        )
      ? "//"
      : undefined;
  return [
    EditorState.tabSize.of(tabSize),
    indentUnit.of(unit),
    indentService.of((context, pos) => {
      if (
        context.simulatedBreak !== pos ||
        pos === 0 ||
        pos === context.state.doc.length
      )
        return undefined;
      const pair = context.state.sliceDoc(pos - 1, pos + 1);
      if (pair !== "{}" && pair !== "[]" && pair !== "()") return undefined;
      const line = context.state.doc.lineAt(pos);
      return context.lineIndent(line.from, -1) + context.unit;
    }),
    keymap.of([indentWithTab]),
    EditorView.clickAddsSelectionRange.of(
      (event) => event.altKey && !event.shiftKey,
    ),
    line
      ? EditorState.languageData.of(() => [{ commentTokens: { line } }])
      : [],
    EditorView.theme({
      // 只在源码与行号共用的滚动区应用编辑器字号。查找框和浮层保留工作台缩放。
      ".cm-scroller": {
        "--aaw-source-font-size":
          Number.isFinite(fontSize) && fontSize > 0
            ? `${fontSize}px`
            : "initial",
        fontSize: "var(--aaw-source-font-size, var(--text-ui-base))",
        fontFamily,
      },
      ".cm-lineNumbers .cm-gutterElement": {
        fontSize: "var(--aaw-source-font-size, var(--text-ui-base))",
        lineHeight: "1.75",
      },
    }),
  ];
}
