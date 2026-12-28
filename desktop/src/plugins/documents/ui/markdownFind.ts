import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  searchPanelOpen,
  setSearchQuery,
} from "@codemirror/search";
import { EditorSelection, StateField, StateEffect } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

// Keep CodeMirror's document search, highlighting and edits. FileDocumentTools
// renders the controls in a single overlay, including when switching views.
const searchEngine = search({
  createPanel: () => {
    const dom = document.createElement("div");
    dom.className = "aaw-markdown-find-anchor";
    dom.hidden = true;
    return { dom };
  },
});

type QueryOptions = Pick<
  SearchQuery,
  "regexp" | "wholeWord" | "caseSensitive" | "replace"
>;
export type MarkdownFindOption = Exclude<keyof QueryOptions, "replace">;

type Range = { from: number; to: number };
const restrict = StateEffect.define<Range | null>();
// 按每次编辑（包括撤销）映射选区。查询、计数、跳转和替换使用同一版本的边界。
const scope = StateField.define<Range | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(restrict)) return effect.value;
    if (!value || !tr.docChanged) return value;
    return {
      from: tr.changes.mapPos(value.from, -1),
      to: tr.changes.mapPos(value.to, 1),
    };
  },
});
const inScope: NonNullable<SearchQuery["test"]> = (_, state, from, to) => {
  const range = state.field(scope);
  return !range || (range.from < range.to && from >= range.from && to <= range.to);
};

function createMarkdownFind(view: EditorView) {
  const listeners = new Set<() => void>();
  let disposed = false;
  let searchSelection = false;
  let matches: { from: number; to: number }[] = [];
  let snapshot = {
    limited: false,
    invalidScope: false,
    canLimit: false,
    query: getSearchQuery(view.state),
    matchCount: 0,
    activeIndex: -1,
  };

  function setQuery(
    patch: Partial<QueryOptions> & { search?: string },
    range = view.state.field(scope),
  ) {
    if (disposed) return;
    const current = getSearchQuery(view.state);
    const query = new SearchQuery({
      ...current,
      ...patch,
      test: range ? inScope : undefined,
    });
    if (!query.eq(current) || range !== view.state.field(scope))
      view.dispatch({
        effects: [restrict.of(range), setSearchQuery.of(query)],
      });
  }

  function update({ state, startState, docChanged, selectionSet, transactions }: ViewUpdate) {
    for (const tr of transactions) {
      if (tr.selection || tr.docChanged)
        searchSelection = tr.isUserEvent("select.search") || tr.isUserEvent("input.replace");
    }
    const query = getSearchQuery(state);
    const open = searchPanelOpen(state);
    const wasOpen = searchPanelOpen(startState);
    const previous = snapshot.query;
    if (
      open &&
      (docChanged ||
        !wasOpen ||
        state.field(scope) !== startState.field(scope) ||
        query.test !== previous.test ||
        query.search !== previous.search ||
        query.regexp !== previous.regexp ||
        query.caseSensitive !== previous.caseSensitive ||
        query.wholeWord !== previous.wholeWord)
    ) {
      matches = [];
      if (query.valid) {
        const cursor = query.getCursor(state);
        for (let match = cursor.next(); !match.done; match = cursor.next())
          matches.push(match.value);
      }
    } else if (!open && wasOpen) {
      matches = [];
    }
    if (query === previous && !docChanged && !selectionSet && open === wasOpen)
      return;
    const selection = state.selection.main;
    const range = state.field(scope);
    snapshot = {
      limited: !!range,
      invalidScope: !!range && range.from === range.to,
      canLimit: !selection.empty && !searchSelection,
      query,
      matchCount: matches.length,
      activeIndex: matches.findIndex(
        ({ from, to }) => from === selection.from && to === selection.to,
      ),
    };
    for (const listener of listeners) listener();
  }

  return {
    update,
    getSnapshot: () => snapshot,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show(text: string) {
      if (disposed) return;
      // Native opening can seed from the editor selection. Apply the shared
      // input afterwards so its value wins when the user switches views.
      const initial = view.state.selection.main;
      let range = view.state.field(scope);
      if (!searchPanelOpen(view.state)) {
        const doc = view.state.doc;
        range =
          doc.lineAt(initial.from).number !== doc.lineAt(initial.to).number
            ? initial
            : null;
        openSearchPanel(view);
      }
      const changed = getSearchQuery(view.state).search !== text;
      setQuery({ search: text }, range);
      if (changed && text && snapshot.matchCount && snapshot.activeIndex < 0) {
        const start = view.state.selection.main.from;
        const match = matches.find((item) => item.from >= start) ?? matches[0]!;
        view.dispatch({
          selection: { anchor: match.from, head: match.to },
          scrollIntoView: true,
          userEvent: "select.search",
        });
      }
    },
    close() {
      if (!disposed && searchPanelOpen(view.state)) {
        closeSearchPanel(view);
        setQuery({}, null);
      }
    },
    limitToSelection() {
      const selected = view.state.selection.main;
      if (!disposed && !selected.empty && !searchSelection) setQuery({}, selected);
    },
    clearScope() {
      setQuery({}, null);
    },
    focus() {
      if (!disposed) view.focus();
    },
    seedFromSelection() {
      const { doc, selection } = view.state;
      const { from, to } = selection.main;
      // Pressing Ctrl+F again on a generated hit must not replace a regex or
      // widen the replacement scope. A user reselection counts even at the same offsets.
      if (disposed || from === to || (searchSelection && searchPanelOpen(view.state))) return;
      const multiline = doc.lineAt(from).number !== doc.lineAt(to).number;
      const search = multiline ? "" : view.state.sliceDoc(from, to).replaceAll("\\", "\\\\");
      if (searchPanelOpen(view.state)) {
        setQuery({ search }, multiline ? selection.main : null);
      }
      return search;
    },
    setQuery,
    move(direction: number) {
      if (!disposed) (direction < 0 ? findPrevious : findNext)(view);
    },
    replace(all: boolean) {
      if (!disposed && !snapshot.invalidScope) (all ? replaceAll : replaceNext)(view);
    },
    selectAll(this: void) {
      if (disposed || !matches.length) return;
      const selection = EditorSelection.create(
        matches.map(({ from, to }) => EditorSelection.range(from, to)),
      );
      view.dispatch({ selection, userEvent: "select.search.matches" });
      view.focus();
    },
    destroy() {
      disposed = true;
      listeners.clear();
    },
  };
}

export type MarkdownFind = ReturnType<typeof createMarkdownFind>;
export const markdownFindView = ViewPlugin.define(createMarkdownFind);
export const markdownFindExtension = [scope, searchEngine, markdownFindView];
