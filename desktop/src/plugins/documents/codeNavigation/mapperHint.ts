import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, showTooltip } from "@codemirror/view";
import type { CandidatePage } from "../../host/types.ts";
import { assistTheme, documentation } from "../ui/assistancePopups.ts";
import { sourceCoordinates } from "./sourceCoordinates.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
import type { Grant } from "../search/textLocation.ts";

type Origin = { from: number; to: number; name: string; expanded?: boolean; lines?: string[] };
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
    showTooltip.from(field, (item) => item?.expanded
      ? documentation(item.from, item.lines ?? ["查找 Java 声明 · " + item.name]) : null),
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
  grant: Grant; epoch: number; path: string;
}) {
  const { contentDOM: content, scrollDOM, state: { doc } } = view;
  const owner = content.ownerDocument;
  if (view.state.field(hint, false) === undefined)
    view.dispatch({ effects: StateEffect.appendConfig.of(hint) });
  let cursor: { x: number; y: number } | undefined;
  let positions: ReturnType<typeof sourceCoordinates>;
  let timer: number | undefined;
  let request: { from: number; to: number; id: string; pending: boolean } | undefined;
  let delay: number | undefined;
  const { grant, epoch, path, source } = markers;
  function stopRequest() {
    const previous = request;
    request = undefined;
    window.clearTimeout(delay);
    if (previous?.pending)
      void grant.editorCall?.({ op: "editorCancel", id: previous.id }).catch(() => {});
  }
  function show(item: Origin | null, dwell = 500) {
    if (!view.dom.isConnected) return;
    const current = view.state.field(hint, false);
    if (current === undefined || current?.from === item?.from) return;
    window.clearTimeout(timer);
    view.dispatch({ effects: update.of(item) });
    if (item) {
      // Match the editor hover dwell. The exact field object identifies this
      // visit, even when the pointer re-enters the same word.
      timer = window.setTimeout(() => {
        if (!view.dom.isConnected || view.state.field(hint, false) !== item) return;
        if (view.composing || !markers.valid() || owner.querySelector(".route-popup")) return clear();
        view.dispatch({ effects: update.of({ ...item, expanded: true }) });
      }, dwell);
    }
  }
  function clear() {
    cursor = undefined;
    stopRequest();
    show(null);
  }
  function typeAt(offset: number, point: NonNullable<Row["range"]>["start"]) {
    const word = view.state.wordAt(offset);
    if (!word || offset >= word.to || !grant.editorCall) return;
    const current = { from: word.from, to: word.to, id: crypto.randomUUID(), pending: false };
    request = current;
    const started = performance.now();
    const selection = view.state.selection;
    const valid = () => request === current && markers.valid() && view.dom.isConnected &&
      !view.composing && view.state.doc === doc && view.state.selection === selection && !owner.querySelector(".route-popup");
    // Only H1 can classify an XML token. Coalesce pointer motion within the
    // same word, but display only the validated UTF-16 range from the provider.
    const load = async () => {
      if (!valid()) return;
      current.pending = true;
      try {
        const page = await grant.editorCall<CandidatePage>({
          op: "mapperHover", path, source, epoch, position: point, request: { requestId: current.id },
        });
        if (!valid() || page.epoch !== epoch || !page.items.length) return;
        const first = page.items[0]!;
        const from = first.range && positions?.offset(first.range.start);
        const to = first.range && positions?.offset(first.range.end);
        if (from === undefined || to === undefined || from > offset || offset >= to ||
            page.items.some(row => row.kind !== "class" || row.dirty || row.epoch !== epoch ||
              pathKey(row.path) !== pathKey(path) || !row.summary?.trim() || !row.range ||
              positions?.offset(row.range.start) !== from || positions?.offset(row.range.end) !== to) ||
            !(await grant.confirm(path, epoch)) || !valid()) return;
        const lines = page.items.length > 1
          ? ["多个候选类型 · Ctrl+单击查看"]
          : [!first.exact ? "推断类型" : !page.complete ? "索引覆盖不完整" : "", ...first.summary!.split("\n")];
        show({ from, to, name: first.name, lines }, Math.max(0, 500 - (performance.now() - started)));
      } catch {
        // A cancelled, unsupported or stale lookup never supplies a link.
      } finally {
        current.pending = false;
      }
    };
    delay = window.setTimeout(() => void load(), 65);
  }
  function inspect(event: MouseEvent | KeyboardEvent) {
    if (!cursor || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey ||
        view.composing || view.state.doc !== doc || !markers.valid() || owner.querySelector(".route-popup")) {
      stopRequest();
      return show(null);
    }
    const at = view.posAtCoords(cursor);
    if (at === null) return clear();
    const left = cursor.x < (view.coordsAtPos(at)?.left ?? cursor.x);
    const offset = left ? at - 1 : at;
    if (request && request.from <= offset && offset < request.to) return;
    stopRequest();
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
    if (point) typeAt(offset, point);
  }
  function move(event: MouseEvent) {
    if (event.buttons) return clear();
    cursor = { x: event.clientX, y: event.clientY };
    inspect(event);
  }
  function key(event: KeyboardEvent) {
    if (event.key === "Control" && event.type === "keydown") inspect(event);
    else {
      stopRequest();
      show(null);
    }
  }
  function press(event: MouseEvent) {
    if (event.button !== 0 || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !(event.target instanceof Element) || !event.target.closest(".aaw-mapper-link")) return clear();
    const item = view.state.field(hint, false);
    if (!item || !markers.valid() || view.composing) return clear();
    // Keep the pressed DOM target alive until click. Removing the decoration
    // or letting CM start a selection here suppresses Chromium's click.
    event.preventDefault();
    window.clearTimeout(timer);
    if (item.expanded) view.dispatch({ effects: update.of({ ...item, expanded: false }) });
  }
  const controller = new AbortController();
  const { signal } = controller;
  content.addEventListener("mousemove", move, { signal });
  content.addEventListener("mouseleave", clear, { signal });
  content.addEventListener("mousedown", press, { capture: true, signal });
  content.addEventListener("click", clear, { signal });
  scrollDOM.addEventListener("scroll", clear, { signal });
  owner.addEventListener("keydown", key, { capture: true, signal });
  owner.addEventListener("keyup", key, { capture: true, signal });
  owner.defaultView?.addEventListener("blur", clear, { signal });
  const unsubscribe = grant.subscribeEditorInvalidation?.(clear);
  return () => {
    unsubscribe?.();
    controller.abort();
    window.clearTimeout(timer);
    clear();
  };
}
