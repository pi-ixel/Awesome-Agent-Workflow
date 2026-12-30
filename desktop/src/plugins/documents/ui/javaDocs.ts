import {
  countColumn,
  StateEffect,
  StateField,
  type Text,
  type EditorSelection,
  type EditorState,
  type Transaction,
  Facet,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";

type Node = { from: number; to: number };

// Lexical Java comments only. Never interpret a marker inside a literal, text
// block, line comment or ordinary block comment. Unicode preprocessing can
// change token boundaries, so leave an ambiguous suffix as editable source.
function comments(doc: Text): Node[] {
  const nodes: Node[] = [];
  let block = false,
    textBlock = false,
    start = -1,
    offset = 0;
  for (const line of doc.iterLines()) {
    if (/\\u+[0-9a-fA-F]{4}/.test(line)) break;
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      if (block) {
        const end = line.indexOf("*/", i);
        if (end < 0) break;
        if (start >= 0 && !line.slice(end + 2).trim())
          nodes.push({ from: start, to: offset + end + 2 });
        start = -1;
        block = false;
        i = end + 1;
        continue;
      }
      const ch = line.charAt(i);
      if (quote || textBlock) {
        if (ch === "\\") i++;
        else if (textBlock && line.startsWith('"""', i)) {
          textBlock = false;
          i += 2;
        } else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' && line.startsWith('"""', i)) {
        textBlock = true;
        i += 2;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "/" && line[i + 1] === "/") break;
      else if (ch === "/" && line[i + 1] === "*") {
        if (
          line[i + 2] === "*" &&
          line[i + 3] !== "/" &&
          !line.slice(0, i).trim()
        )
          start = offset + i;
        block = true;
        i++;
      }
    }
    offset += line.length + 1;
  }
  return nodes;
}

// Java identifiers and generic type parameters only. Preserve malformed tags
// verbatim instead of treating their description or markup as a name.
function parameter(text: string) {
  return /^(?:[$_\p{ID_Start}][$\p{ID_Continue}]*|<[$_\p{ID_Start}][$\p{ID_Continue}]*>)(?=\s|$)/u.exec(text)?.[0];
}

export function markDocParameters(
  comment: string,
  mark: (from: number, to: number) => void,
) {
  const body = comment.endsWith("*/") ? comment.slice(0, -2) : comment;
  for (const match of body.matchAll(/^(?:\/\*\*|[ \t]*\*)?[ \t]*@param[ \t]+(\S+)/gm)) {
    const name = parameter(match[1]!);
    if (!name) continue;
    const end = match.index + match[0].length;
    mark(end - name.length, end);
  }
}

class Card extends WidgetType {
  constructor(
    readonly doc: Text,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }
  override eq(other: Card) {
    return (
      this.doc === other.doc && this.from === other.from && this.to === other.to
    );
  }
  toDOM(view: EditorView) {
    const raw = this.doc.sliceString(this.from, this.to);
    const card = document.createElement("span");
    card.className = "aaw-doc-card";
    // The indentation stays in the document before the inline widget. Leave
    // space for it so CM doesn't wrap the whole card below its gutter button.
    const prefix = this.doc.sliceString(this.doc.lineAt(this.from).from, this.from);
    card.style.setProperty("--doc-indent", countColumn(prefix, view.state.tabSize) + "ch");
    for (const line of raw.slice(3, -2).split("\n")) {
      const body = line.trim().replace(/^\*\s*/, "");
      if (!body) continue;
      const row = document.createElement("span");
      row.className = "block";
      const tag = /^@(param|return|throws|exception)\s+(.+)$/.exec(body);
      if (tag) {
        row.className = "aaw-doc-field";
        const label = document.createElement("span");
        label.className = "text-ink-subtle";
        label.textContent =
          tag[1] === "param"
            ? "参数 "
            : tag[1] === "return"
              ? "返回 "
              : "异常 ";
        const value = document.createElement("span");
        const text = tag[2]!;
        const name = tag[1] === "param" && parameter(text);
        if (name) {
          const id = document.createElement("span");
          id.className = "aaw-doc-param";
          id.textContent = name;
          value.append(id, text.slice(name.length));
        } else value.textContent = text;
        row.append(label, value);
      } else row.textContent = body;
      card.append(row);
    }
    if (!card.childNodes.length) card.textContent = raw;
    return card;
  }
}

const toggle = StateEffect.define<number>();
const setAll = StateEffect.define<boolean>();
const defaultMode = Facet.define<boolean, boolean>({
  combine: (values) => values[0] ?? false,
});

function changedNodes(tr: Transaction, nodes: Node[]) {
  let lexical = false;
  tr.changes.iterChanges((from, to, next, _, inserted) => {
    if (lexical) return;
    const before = tr.startState.doc.lineAt(from);
    // Identifier edits away from a delimiter cannot affect the lexer. Include
    // both neighbours so splitting or joining a delimiter forces a new scan.
    if (
      before.number !== tr.startState.doc.lineAt(to).number ||
      inserted.lines !== 1 ||
      // A single hex digit can turn an escape into a Java delimiter or
      // invalidate it. Check both lines, even for an identifier-only edit.
      before.text.includes("\\") ||
      tr.newDoc.lineAt(next).text.includes("\\") ||
      !/^\w*$/.test(inserted.toString()) ||
      !/^\w+$/.test(
        tr.startState.sliceDoc(
          Math.max(0, from - 1),
          Math.min(tr.startState.doc.length, to + 1),
        ),
      )
    )
      lexical = true;
  });
  if (lexical) return comments(tr.newDoc);
  return nodes.map((n) => ({
    from: tr.changes.mapPos(n.from),
    to: tr.changes.mapPos(n.to),
  }));
}

function touchesComment(nodes: Node[], selection: EditorSelection) {
  return selection.ranges.some((range) => {
    let low = 0,
      high = nodes.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (nodes[mid]!.to <= range.from) low = mid + 1;
      else high = mid;
    }
    return low < nodes.length && nodes[low]!.from < range.to;
  });
}

function presentation(
  doc: Text,
  nodes: Node[],
  all: boolean,
  overrides: Set<number>,
  selection: EditorSelection,
) {
  const rendered = new Set<number>();
  if (!all && !overrides.size)
    return { nodes, all, overrides, rendered, decorations: Decoration.none };
  const decorations = Decoration.set(
    nodes.flatMap(({ from, to }) => {
      if (
        all === overrides.has(from) ||
        selection.ranges.some((r) => r.from < to && r.to > from)
      )
        return [];
      rendered.add(from);
      return [
        Decoration.replace({
          widget: new Card(doc, from, to),
        }).range(from, to),
      ];
    }),
  );
  return { nodes, all, overrides, rendered, decorations };
}

const state = StateField.define<ReturnType<typeof presentation>>({
  create: (s) =>
    presentation(
      s.doc,
      comments(s.doc),
      s.facet(defaultMode),
      new Set(),
      s.selection,
    ),
  update(prev, tr) {
    const action = tr.effects.find((e) => e.is(toggle) || e.is(setAll));
    const reset =
      tr.reconfigured &&
      tr.state.facet(defaultMode) !== tr.startState.facet(defaultMode);
    if (
      !action &&
      !reset &&
      !tr.docChanged &&
      (!tr.selection ||
        (!prev.all && !prev.overrides.size) ||
        (!touchesComment(prev.nodes, tr.startState.selection) &&
          !touchesComment(prev.nodes, tr.newSelection)))
    )
      return prev;
    let { all, overrides, nodes } = prev;
    if (tr.docChanged) {
      const mapped = new Set<number>();
      for (const n of nodes) {
        if (overrides.has(n.from) && !tr.changes.touchesRange(n.from, n.to))
          mapped.add(tr.changes.mapPos(n.from, 1));
      }
      overrides = mapped;
      nodes = changedNodes(tr, nodes);
    }
    if (reset) {
      all = tr.state.facet(defaultMode);
      overrides = new Set();
    }
    if (action?.is(setAll)) {
      all = action.value;
      overrides = new Set();
    }
    if (action?.is(toggle)) {
      overrides = new Set(overrides);
      if (overrides.has(action.value)) overrides.delete(action.value);
      else overrides.add(action.value);
    }
    return presentation(tr.newDoc, nodes, all, overrides, tr.newSelection);
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
});
// Expanding a wrapped card invalidates CM's previous height estimate. Check
// once after layout and correct only a still-current, offscreen match.
const reveal = EditorView.updateListener.of((update) => {
  if (
    !update.selectionSet ||
    update.docChanged ||
    !update.transactions.some(
      (tr) => tr.scrollIntoView && !tr.isUserEvent("select.pointer"),
    )
  )
    return;
  const prior = update.startState.field(state, false);
  const selection = update.state.selection;
  if (!prior?.rendered.size || !touchesComment(prior.nodes, selection)) return;
  const { view } = update;
  const current = update.state.doc;
  window.requestAnimationFrame(() => {
    if (
      !view.dom.isConnected ||
      view.state.doc !== current ||
      view.state.selection !== selection
    )
      return;
    const pos = view.coordsAtPos(selection.main.from);
    const rect = view.scrollDOM.getBoundingClientRect();
    if (pos && (pos.top < rect.top || pos.bottom > rect.bottom)) {
      view.scrollDOM.scrollTop +=
        (pos.top + pos.bottom - rect.top - rect.bottom) / 2;
    }
  });
});
export const docMode = (all: boolean) => [defaultMode.of(all), state, reveal];
export function docAt(view: EditorView, line: number) {
  const data = view.state.field(state, false);
  if (!data || line > view.state.doc.lines) return;
  const row = view.state.doc.line(line);
  let low = 0,
    high = data.nodes.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (data.nodes[middle]!.from < row.from) low = middle + 1;
    else high = middle;
  }
  const node = data.nodes[low];
  if (node && node.from > row.to) return;
  if (!node) return;
  const rendered = data.rendered.has(node.from);
  return {
    rendered,
    change(all?: boolean) {
      if (view.state.field(state, false) !== data) return;
      const inside = view.state.selection.ranges.some(
        (r) => r.from < node.to && r.to > node.from,
      );
      view.dispatch({
        effects: [
          view.scrollSnapshot(),
          all === undefined ? toggle.of(node.from) : setAll.of(all),
        ],
        ...(inside &&
        !rendered &&
        all === undefined &&
        view.state.selection.ranges.length === 1 &&
        view.state.selection.main.empty
          ? { selection: { anchor: node.from } }
          : {}),
      });
    },
  };
}
export function docActionsChanged(before: EditorState, after: EditorState) {
  return before.field(state, false) !== after.field(state, false);
}
