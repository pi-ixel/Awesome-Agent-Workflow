import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, showTooltip } from "@codemirror/view";
import type { CandidatePage } from "../../host/types.ts";
import { assistTheme, documentation } from "../ui/assistancePopups.ts";
import { sourceCoordinates } from "./sourceCoordinates.ts";

type Origin = { from: number; to: number; name: string };
type Row = CandidatePage["items"][number];
const update = StateEffect.define<Origin | null>();
const hint = StateField.define<Origin | null>({
  create: () => null,
  update(previous, tr) {
    if (tr.docChanged || tr.selection) return null;
    for (const effect of tr.effects) if (effect.is(update)) return effect.value;
    return previous;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (item) => item
      ? Decoration.set([Decoration.mark({ class: "aaw-mapper-link" }).range(item.from, item.to)])
      : Decoration.none),
    showTooltip.from(field, (item) => item
      ? documentation(item.from, ["查找 Java 声明 · " + item.name]) : null),
    assistTheme,
    EditorView.theme({
      ".aaw-mapper-link, .aaw-mapper-link *": {
        color: "var(--color-accent-ink)",
        textDecoration: "underline",
        cursor: "pointer",
      },
    }),
  ],
});

// Mapper origins establish a statement, not a target. Never run a definition
// query on pointer movement: that would replace the user's navigation ticket.
export function mapperHint(view: EditorView, markers: {
  byLine: Map<number, Row[]>; source: string; valid(): boolean;
}) {
  const { contentDOM: content, scrollDOM, state: { doc } } = view;
  const owner = content.ownerDocument;
  if (view.state.field(hint, false) === undefined)
    view.dispatch({ effects: StateEffect.appendConfig.of(hint) });
  let cursor: { x: number; y: number } | undefined;
  let positions: ReturnType<typeof sourceCoordinates>;
  function show(item: Origin | null) {
    if (!view.dom.isConnected) return;
    const current = view.state.field(hint, false);
    if (current !== undefined && current?.from !== item?.from)
      view.dispatch({ effects: update.of(item) });
  }
  function clear() {
    cursor = undefined;
    show(null);
  }
  function inspect(event: MouseEvent | KeyboardEvent) {
    if (!cursor || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
        view.composing || view.state.doc !== doc || !markers.valid()) return show(null);
    const at = view.posAtCoords(cursor);
    if (at === null) return show(null);
    const left = cursor.x < (view.coordsAtPos(at)?.left ?? cursor.x);
    const offset = left ? at - 1 : at;
    positions ??= sourceCoordinates(markers.source, doc);
    const point = positions?.point(offset);
    if (point) {
      for (const row of markers.byLine.get(point.line) ?? []) {
        const { start, end } = row.range!;
        if (start.character <= point.character && point.character < end.character) {
          const from = offset - point.character + start.character;
          return show({ from, to: from + row.name.length, name: row.name });
        }
      }
    }
    show(null);
  }
  function move(event: MouseEvent) {
    if (event.buttons) return clear();
    cursor = { x: event.clientX, y: event.clientY };
    inspect(event);
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Control" && event.type === "keydown") inspect(event);
    else show(null);
  }
  const controller = new AbortController();
  const { signal } = controller;
  content.addEventListener("mousemove", move, { signal });
  content.addEventListener("mouseleave", clear, { signal });
  content.addEventListener("mousedown", clear, { signal });
  scrollDOM.addEventListener("scroll", clear, { signal });
  owner.addEventListener("keydown", key, { capture: true, signal });
  owner.addEventListener("keyup", key, { capture: true, signal });
  owner.defaultView?.addEventListener("blur", clear, { signal });
  return () => {
    controller.abort();
    clear();
  };
}
