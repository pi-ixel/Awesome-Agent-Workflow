import { copyLineDown, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type EditorState,
  type SelectionRange,
  StateEffect,
  StateField,
} from "@codemirror/state";
import type { Command } from "@codemirror/view";

// 不保留正文。修改内容或手动重选时，先前的选区层次立即失效。
type Step = { selection: EditorSelection; previous?: Step };
const restore = StateEffect.define<Step | undefined>();
export const selectionHistory = StateField.define<Step | undefined>({
  create: () => undefined,
  update(previous, transaction) {
    if (transaction.docChanged) return;
    for (const effect of transaction.effects)
      if (effect.is(restore)) return effect.value;
    if (
      !transaction.selection ||
      transaction.selection.eq(transaction.startState.selection)
    )
      return previous;
    return undefined;
  },
});

function expand(state: EditorState, range: SelectionRange) {
  const { from, to } = range;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  let start = 0;
  let end = state.doc.length;
  const include = (left: number, right: number) => {
    if (
      left <= from &&
      right >= to &&
      (left < from || right > to) &&
      right - left < end - start
    ) {
      start = left;
      end = right;
    }
  };
  const word = state.wordAt(from);
  if (word) include(word.from, word.to);
  // 解析器可用时优先保留完整语法节点，纯文本同样支持逐层扩选。
  const inner = syntaxTree(state).resolveInner(from, 1);
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    include(node.from, node.to);
  }
  include(
    first.to - first.text.trimStart().length,
    last.from + last.text.trimEnd().length,
  );
  include(first.from, last.to);
  return range.anchor > range.head
    ? EditorSelection.range(end, start)
    : EditorSelection.range(start, end);
}

export const extendSelection: Command = (view) => {
  const { state } = view;
  const { selection } = state;
  const next = EditorSelection.create(
    selection.ranges.map((range) => expand(state, range)),
    selection.mainIndex,
  );
  if (next.eq(selection)) return false;
  view.dispatch({
    selection: next,
    effects: restore.of({ selection, previous: state.field(selectionHistory) }),
    userEvent: "select",
    scrollIntoView: true,
  });
  return true;
};

export const shrinkSelection: Command = (view) => {
  const step = view.state.field(selectionHistory);
  const selection = view.state.selection;
  const next =
    step?.selection ??
    EditorSelection.create(
      selection.ranges.map((range) => EditorSelection.cursor(range.head)),
      selection.mainIndex,
    );
  if (next.eq(selection)) return false;
  view.dispatch({
    selection: next,
    effects: restore.of(step?.previous),
    userEvent: "select",
    scrollIntoView: true,
  });
  return true;
};

export const duplicate: Command = (view) => {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.every((range) => range.empty))
    return copyLineDown(view);
  const changes = state.changeByRange((range) => {
    const { from, to } = range;
    if (range.empty) {
      const line = state.doc.lineAt(from);
      return {
        changes: { from: line.to, insert: state.lineBreak + line.text },
        range: EditorSelection.cursor(from + line.length + 1),
      };
    }
    return {
      changes: { from: to, insert: state.doc.slice(from, to) },
      range: EditorSelection.range(
        range.anchor + to - from,
        range.head + to - from,
      ),
    };
  });
  view.dispatch({
    ...changes,
    scrollIntoView: true,
    userEvent: "input.duplicate",
    annotations: isolateHistory.of("full"),
  });
  return true;
};
