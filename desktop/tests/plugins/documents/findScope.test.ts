import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import { afterEach, expect, it } from "vitest";
import {
  markdownFindExtension,
  markdownFindView,
} from "../../../src/plugins/documents/ui/markdownFind.ts";
let view: EditorView;
afterEach(() => view.destroy());
function setup(doc: string, anchor: number, head: number) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [
        history(),
        EditorState.allowMultipleSelections.of(true),
        markdownFindExtension,
      ],
    }),
  });
  return view.plugin(markdownFindView)!;
}
it("limits multiline regex, maps edits and undoes all replacements together", () => {
  const doc = "id1\nid2\nid3\nid4";
  const find = setup(doc, 4, 11);
  expect(find.seedFromSelection()).toBe("");
  find.show("id(\\d)");
  find.setQuery({ regexp: true, replace: "key$1\\n!" });
  expect(find.getSnapshot()).toMatchObject({ limited: true, matchCount: 2 });
  find.move(1);
  expect(view.state.selection.main.from).toBe(4);
  find.replace(true);
  expect(view.state.doc.toString()).toBe("id1\nkey2\n!\nkey3\n!\nid4");
  expect(find.getSnapshot().matchCount).toBe(0);
  expect(undo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe(doc);
  expect(find.getSnapshot().matchCount).toBe(2);
  view.dispatch({ changes: { from: 0, insert: "id0\n" } });
  expect(find.getSnapshot().matchCount).toBe(2);
  find.clearScope();
  expect(find.getSnapshot()).toMatchObject({ limited: false, matchCount: 5 });
});
it("restricts to a real selection, rejects generated hits and keeps an erased scope safe", () => {
  const find = setup("ab ab ab", 3, 5);
  find.show("ab");
  expect(find.getSnapshot().canLimit).toBe(true);
  find.limitToSelection();
  expect(find.getSnapshot()).toMatchObject({ limited: true, matchCount: 1 });
  find.move(1);
  find.clearScope();
  expect(find.getSnapshot()).toMatchObject({ limited: false, matchCount: 3, canLimit: false });
  find.limitToSelection();
  expect(find.getSnapshot().limited).toBe(false);
  view.dispatch({ selection: { anchor: 5, head: 3 }, userEvent: "select.pointer" });
  find.limitToSelection();
  view.dispatch({ changes: { from: 3, to: 5 } });
  expect(find.getSnapshot()).toMatchObject({ limited: true, invalidScope: true, matchCount: 0 });
  find.setQuery({ regexp: true, search: "^", replace: "!" });
  find.replace(true);
  expect(view.state.doc.toString()).toBe("ab  ab");
  expect(undo(view)).toBe(true);
  expect(find.getSnapshot().invalidScope).toBe(false);
  find.clearScope();
  expect(find.getSnapshot().limited).toBe(false);
});

it("counts escaped newlines and supports selecting over a thousand matches", () => {
  const find = setup("ab\n".repeat(1024), 0, 2);
  expect(find.seedFromSelection()).toBe("ab");
  find.show("ab\\n");
  expect(find.getSnapshot().matchCount).toBe(1024);
  find.show("ab");
  find.selectAll();
  expect(view.state.selection.ranges.length).toBe(1024);
});
it("does not promote a generated hit into a new search or drop the replacement scope", () => {
  const find = setup("id1\nid2\nid3\nid4", 4, 11);
  find.show("");
  find.setQuery({ regexp: true });
  find.show("id(\\d)");
  expect(view.state.selection.main.from).toBe(4);
  expect(find.seedFromSelection()).toBeUndefined();
  find.move(1);
  expect(view.state.selection.main.from).toBe(8);
  expect(find.seedFromSelection()).toBeUndefined();
  find.selectAll();
  expect(find.seedFromSelection()).toBeUndefined();
  expect(find.getSnapshot()).toMatchObject({ limited: true, matchCount: 2, query: { search: "id(\\d)" } });
  view.dispatch({ selection: { anchor: 8, head: 11 }, userEvent: "select.pointer" });
  expect(find.seedFromSelection()).toBe("id3");
  expect(find.getSnapshot().limited).toBe(false);
});
