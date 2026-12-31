import { foldEffect, foldedRanges } from "@codemirror/language";
import { EditorSelection, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { PanelLocation } from "../../../shared/ui/panelLocation.ts";
import { asRecord } from "../../../shared/valueGuards.ts";
import { pathKey } from "../../../shared/panelPaths.ts";

/** 阅读位置归属标签，正文和撤销记录由文档管理。 */
export function bindEditorLocation(
  view: EditorView,
  path: string,
  location?: PanelLocation,
) {
  if (!location) return;
  const slot = "editor/" + pathKey(path);
  const saved = location.read(slot);
  if (saved) {
    try {
      const data = asRecord(JSON.parse(saved));
      if (data) {
        const length = view.state.doc.length;
        const selection = EditorSelection.fromJSON(data.selection);
        const effects = [];
        if (Array.isArray(data.folds) && data.length === length) {
          for (const pair of data.folds) {
            if (!Array.isArray(pair)) continue;
            const [from, to] = pair as unknown[];
            if (
              typeof from === "number" &&
              typeof to === "number" &&
              Number.isInteger(from) &&
              Number.isInteger(to) &&
              from >= 0 &&
              from < to &&
              to <= length
            )
              effects.push(foldEffect.of({ from, to }));
          }
        }
        view.dispatch({
          selection: selection.ranges.every(
            (r) => r.from >= 0 && r.to <= length,
          )
            ? selection
            : undefined,
          effects,
          annotations: Transaction.addToHistory.of(false),
        });
        const { top, left } = data;
        if (typeof top === "number" && typeof left === "number") {
          view.scrollDOM.scrollTop = top;
          view.scrollDOM.scrollLeft = left;
          const before = view.state.selection;
          view.requestMeasure({
            read: () => null,
            write: () => {
              if (view.state.selection !== before) return;
              view.scrollDOM.scrollTop = top;
              view.scrollDOM.scrollLeft = left;
            },
          });
        }
      }
    } catch {
      /* 旧选区失效时仍然打开文档。 */
    }
  }
  const save = () => {
    const folds: number[][] = [];
    foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => {
      folds.push([from, to]);
    });
    location.save(
      slot,
      JSON.stringify({
        length: view.state.doc.length,
        selection: view.state.selection.toJSON() as unknown,
        folds,
        top: view.scrollDOM.scrollTop,
        left: view.scrollDOM.scrollLeft,
      }),
    );
  };
  const node = view.scrollDOM;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 200);
  };
  node.addEventListener("scroll", schedule);
  node.addEventListener("keyup", schedule);
  node.addEventListener("pointerup", schedule);
  window.addEventListener("pagehide", save);
  return () => {
    clearTimeout(timer);
    node.removeEventListener("scroll", schedule);
    node.removeEventListener("keyup", schedule);
    node.removeEventListener("pointerup", schedule);
    window.removeEventListener("pagehide", save);
    save();
  };
}
