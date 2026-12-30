import {
  Prec,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  showTooltip,
  hoverTooltip,
  activateHover,
  closeHoverTooltip,
  closeHoverTooltips,
  hasHoverTooltips,
  type ViewUpdate,
  type Tooltip,
  type DecorationSet,
} from "@codemirror/view";
import {
  checkedEdits,
  formatEdits,
  editorQueries,
  position,
  span,
  type QueryResult,
} from "../editor/editorQuery.ts";
import type {
  DiagnosticEntry,
  EditorIntelligence,
  EditorAction,
  EditorOperation,
  EditorLocation,
} from "../editor/intelligence.ts";
import {
  insidePath,
  isAbsolutePath,
  pathName,
} from "../../../shared/panelPaths.ts";
import type { DocumentEditor, DocumentEdit } from "../types.ts";
import type { Shortcuts } from "../../workbench/service.ts";
import {
  assistTheme,
  providerReason,
  choicePopup,
  declarationHint,
  documentation,
  signaturePopup,
  type Choice,
  type Menu,
} from "./assistancePopups.ts";

// Native Windows locations can use backslashes while the tree uses slashes.
// Do not collapse dot segments, fold case or rewrite POSIX filenames.
function sameDiagnosticFile(target: unknown, path: string) {
  if (target === path) return true;
  if (typeof target !== "string" || !/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(path)) return false;
  return target.replaceAll("\\", "/") === path.replaceAll("\\", "/");
}

export type DiagnosticReport = {
  current(): boolean;
  open(index: number, fix: boolean): boolean;
  items: readonly DiagnosticEntry[];
  complete: boolean;
  reason?: string;
};
interface Options {
  editor: DocumentEditor;
  ownerProject?: string;
  path: string;
  provider: EditorIntelligence;
  shortcuts?: Shortcuts;
  onDiagnostics?: (report: DiagnosticReport | undefined) => void;
}
interface Mark {
  from: number;
  to: number;
  item: DiagnosticEntry;
}
const hoverDelay = 500;
const interactive: EditorOperation[] = [
  "completion",
  "signatureHelp",
  "hover",
  "codeActions",
  "format",
];

const formatters = new WeakMap<
  EditorView,
  { path: string; ready(): boolean; run(): boolean }
>();

// 菜单显示时冻结目标。用户切到另一份源码或改变选区后，旧菜单不能作用于新目标。
export function formatMenu(
  view: EditorView | null,
  path: string,
  shortcut?: string,
) {
  if (!view) return;
  const owner = formatters.get(view);
  if (!owner || owner.path !== path || !owner.ready()) return;
  const { doc, selection } = view.state;
  return {
    id: "format",
    label: selection.main.empty ? "格式化文件" : "格式化选区",
    shortcut,
    onSelect() {
      if (
        formatters.get(view) !== owner ||
        !owner.ready() ||
        view.state.doc !== doc ||
        !view.state.selection.eq(selection)
      )
        return;
      view.focus();
      owner.run();
    },
  };
}
function style(item: DiagnosticEntry) {
  if (/unused/i.test(item.rule)) return "unused";
  if (/deprecat/i.test(item.rule)) return "deprecated";
  return item.severity;
}

// The host resolves source against the authorized workspace. Never show its absolute path.
function locationLabel(source: EditorLocation, path: string, root?: string) {
  const target = source?.path;
  const start = source?.range?.start;
  const end = source?.range?.end;
  if (
    !target ||
    typeof target !== "string" ||
    !isAbsolutePath(target) ||
    target.split(/[\\/]/).some((part) => part === "." || part === "..") ||
    /[\p{Cc}\p{Cf}]/u.test(target) ||
    (target !== path && (!root || !insidePath(root, target))) ||
    !start ||
    !end ||
    ![start.line, start.character, end.line, end.character].every(
      (n) => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER,
    ) ||
    start.line > end.line ||
    (start.line === end.line && start.character >= end.character)
  )
    return;
  return `声明位置 · ${pathName(target)}:${start.line + 1}:${start.character + 1}`;
}

export function editorAssistance({
  editor,
  path,
  ownerProject,
  provider,
  shortcuts,
  onDiagnostics,
}: Options): Extension {
  const popup = StateEffect.define<Tooltip | null>();
  const tooltip = StateField.define<Tooltip | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects)
        if (effect.is(popup)) return effect.value;
      return tr.docChanged || tr.selection ? null : value;
    },
    provide: (field) => showTooltip.from(field),
  });
  const problems = StateEffect.define<DecorationSet>();
  const underlines = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const effect of tr.effects)
        if (effect.is(problems)) return effect.value;
      return tr.docChanged ? Decoration.none : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  const link = StateEffect.define<DecorationSet>();
  const links = StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const effect of tr.effects)
        if (effect.is(link)) return effect.value;
      return tr.docChanged || tr.selection ? Decoration.none : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
  class Assistance {
    readonly queries = editorQueries(editor, path, provider);
    readonly release: (() => void)[] = [];
    menu?: Menu;
    timer?: ReturnType<typeof setTimeout>;
    diagnostics?: QueryResult;
    marks: Mark[] = [];
    disposed = false;
    generation = 0;
    applying = false;
    composing = false;
    ctrl = false;
    pointer?: { pos: number; side: -1 | 1 };
    pinned = false;
    coords?: {x: number; y: number};
    preview?: {from: number; to: number; result: Promise<Tooltip | null>};
    suppressed = false;
    constructor(readonly view: EditorView) {
      const key = (event: KeyboardEvent) => {
        if (event.key === "Escape" && this.ctrl) {
          this.suppress();
          return;
        }
        if (event.key !== "Control" || this.blocked(event)) return;
        if (this.coords && event.type === "keydown") {
          const settled = this.pointer;
          if (event.shiftKey || event.altKey || event.metaKey || !this.modifier(true)) return;
          this.previewAtPointer();
          // CM 在普通提示已显示后不会再按计时器重查静止的指针。
          if (settled && this.preview) {
            activateHover(view, settled.pos, settled.side, { tooltip: hoverInfo });
          }
          return;
        }
        if (event.type === "keyup" && this.coords && this.preview) {
          this.resetHover();
          return;
        }
        const pointer = this.pointer;
        if (!this.modifier(event.type === "keydown") || !pointer) return;
        this.pinned = true;
        activateHover(view, pointer.pos, pointer.side, { tooltip: hoverInfo });
      };
      const leave = () => {
        this.coords = undefined;
        // Ordinary tooltips may stay open when moving into their text.
        if (this.ctrl || this.pinned) this.resetHover();
        else this.pointer = undefined;
      };
      const win = view.dom.ownerDocument.defaultView;
      win?.addEventListener("keydown", key, true);
      win?.addEventListener("keyup", key, true);
      win?.addEventListener("blur", leave);
      view.contentDOM.addEventListener("mouseleave", leave);
      this.release.push(() => {
        win?.removeEventListener("keydown", key, true);
        win?.removeEventListener("keyup", key, true);
        win?.removeEventListener("blur", leave);
        view.contentDOM.removeEventListener("mouseleave", leave);
      });
      this.check();
      if (provider.subscribeInvalidation)
        this.release.push(
          provider.subscribeInvalidation(() => this.invalidate()),
        );
      let snapshot = editor.snapshot(path);
      this.release.push(
        editor.subscribeDraft((changed, next) => {
          if (changed !== path) return;
          const previous = snapshot;
          snapshot = next;
          if (
            !next ||
            previous?.docId !== next.docId ||
            previous?.base !== next.base ||
            previous?.conflict !== next.conflict
          )
            this.invalidate();
        }),
      );
      if (this.queries.supports("format")) {
        const formatter = {
          path,
          ready: () => this.canFormat(),
          run: () => this.command("format"),
        };
        formatters.set(view, formatter);
        this.release.push(() => {
          if (formatters.get(view) === formatter) formatters.delete(view);
        });
      }
      if (shortcuts) {
        for (const id of [
          "completion",
          "nextProblem",
          "previousProblem",
          "quickFix",
          "format",
        ]) {
          this.release.push(
            shortcuts.bind("editor." + id, (event) => {
              if (
                !(event.target instanceof Node) ||
                !view.contentDOM.contains(event.target) ||
                this.blocked(event)
              )
                return false;
              return this.command(id);
            }),
          );
        }
      }
    }
    blocked(event: KeyboardEvent) {
      return (
        this.disposed ||
        this.composing ||
        this.view.composing ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.getModifierState("AltGraph")
      );
    }
    canFormat() {
      const doc = editor.snapshot(path);
      return (
        this.queries.supports("format") &&
        !this.composing &&
        !this.view.composing &&
        !this.view.state.readOnly &&
        this.view.state.selection.ranges.length === 1 &&
        !!doc &&
        !doc.conflict &&
        !doc.recovered
      );
    }
    async format() {
      const { doc, selection } = this.view.state;
      const { head, from, to, empty } = selection.main;
      const range = empty
        ? undefined
        : { start: position(doc, from), end: position(doc, to) };
      if (range && !span(doc, range)) return;
      const version = this.generation;
      const newline =
        editor.snapshot(path)?.base.match(/\r?\n/)?.[0] === "\r\n"
          ? "\r\n"
          : "\n";
      this.show(documentation(head, ["正在格式化，按 Esc 取消"]));
      const result = await this.ask({
        op: "format",
        selection: range,
        newline,
        style: "default",
      });
      if (
        this.disposed ||
        version !== this.generation ||
        !this.canFormat() ||
        this.view.state.doc !== doc ||
        !this.view.state.selection.eq(selection)
      )
        return;
      const report = (message: string) =>
        this.show(documentation(head, [message]));
      if (!result?.current())
        return report("格式化请求失败或已过期，未修改源码");
      if (!result.complete)
        return report(
          "格式化结果不完整，未修改源码" +
            (result.reason ? "（" + result.reason + "）" : ""),
        );
      const edits = formatEdits(doc, result.items, range);
      if (!edits) return report("无法核实格式化范围或原文，未修改源码");
      if (!edits.length) return report("格式化未产生改动");
      if (!this.apply(result, edits, "format"))
        report("源码已变化，未应用格式化");
    }
    command(id: string) {
      if (id === "format") {
        if (!this.canFormat()) return false;
        this.close();
        void this.format();
        return true;
      }
      if (id === "completion") return this.complete();
      if (!this.diagnostics?.current() || !this.marks.length) return false;
      const head = this.view.state.selection.main.head;
      if (id === "quickFix") {
        const mark = this.marks.find(
          (m) => m.from <= head && m.to >= head && m.item.fixIds.length,
        );
        if (!mark || !this.queries.supports("codeActions")) return false;
        this.close();
        void this.fix(mark, this.diagnostics);
        return true;
      }
      const ordered =
        id === "nextProblem" ? this.marks : [...this.marks].reverse();
      const target =
        ordered.find((m) =>
          id === "nextProblem" ? m.from > head : m.from < head,
        ) ?? ordered[0]!;
      this.view.dispatch({
        selection: { anchor: target.from },
        scrollIntoView: true,
      });
      this.show(documentation(target.from, [target.item.message]));
      return true;
    }
    show(value: Tooltip | undefined, menu?: Menu) {
      if (this.disposed || !value || !provider.current()) return;
      this.menu = menu;
      this.view.dispatch({ effects: [closeHoverTooltips, popup.of(value)] });
    }
    cancel() {
      this.preview = undefined;
      this.pointer = undefined;
      this.generation++;
      this.menu = undefined;
      for (const op of interactive) this.queries.cancel(op);
    }
    close() {
      this.cancel();
      if (
        !this.disposed &&
        (this.view.state.field(links, false)?.size || this.view.state.field(tooltip, false) ||
          hasHoverTooltips(this.view.state))
      )
        this.view.dispatch({ effects: [link.of(Decoration.none), popup.of(null), closeHoverTooltips] });
    }
    invalidate() {
      this.cancel();
      this.check();
      const generation = this.generation;
      // 草稿通知可能来自 CM6 事务内部。延后清除装饰，不能取消之后刚输入的新请求。
      queueMicrotask(() => {
        if (this.disposed) return;
        const clear = problems.of(Decoration.none);
        this.view.dispatch({
          effects:
            generation === this.generation
              ? [clear, link.of(Decoration.none), popup.of(null), closeHoverTooltips]
              : clear,
        });
      });
    }
    modifier(ctrl: boolean) {
      if (this.ctrl === ctrl) return false;
      this.resetHover();
      this.ctrl = ctrl;
      return true;
    }
    suppress() {
      this.suppressed = true;
      this.coords = undefined;
      this.resetHover();
    }
    previewAtPointer() {
      const { coords, view } = this;
      if (!coords || !this.ctrl || !this.queries.supports("hover")) return;
      const pos = view.posAtCoords(coords);
      const rect = pos == null ? null : view.coordsAtPos(pos);
      if (!rect || pos == null || coords.y < rect.top || coords.y > rect.bottom ||
          Math.abs(coords.x - rect.left) > view.defaultCharacterWidth) {
        this.resetHover();
        this.ctrl = true;
        return;
      }
      const side = coords.x < rect.left ? -1 : 1;
      const at = side < 0 ? pos - 1 : pos;
      if (this.preview && at >= this.preview.from && at < this.preview.to) return;
      this.resetHover();
      this.ctrl = true;
      const word = view.state.wordAt(pos);
      if (!word || at < word.from || at >= word.to) return;
      this.preview = { from: at, to: at + 1, result: this.loadHover(pos, side) };
    }
    resetHover() {
      this.preview = undefined;
      this.pointer = undefined;
      this.pinned = this.ctrl = false;
      this.queries.cancel("hover");
      if (this.view.state.field(hoverInfo.active, false)?.length || this.view.state.field(links, false)?.size)
        this.view.dispatch({ effects: [link.of(Decoration.none), closeHoverTooltip(hoverInfo)] });
    }
    scrolled() {
      this.coords = undefined;
      // Typing near a viewport edge can scroll the caret into view while a
      // completion or signature is in flight. Only hover follows the pointer.
      const view = this.view;
      this.resetHover();
      const generation = this.generation;
      view.requestMeasure({
        key: this,
        read() {
          const caret = view.coordsAtPos(view.state.selection.main.head);
          if (!caret) return false;
          const box = view.scrollDOM.getBoundingClientRect();
          return (
            caret.bottom > box.top &&
            caret.top < box.bottom &&
            caret.right >= box.left &&
            caret.left <= box.right
          );
        },
        write: (visible) => {
          if (!visible)
            queueMicrotask(() => {
              // 滚动时已清理旧悬停，此后的指针请求与屏外光标无关。
              if (!this.disposed && generation === this.generation && !this.preview)
                this.close();
            });
        },
      });
    }
    destroy() {
      this.disposed = true;
      clearTimeout(this.timer);
      this.queries.dispose();
      for (const stop of this.release) stop();
      onDiagnostics?.(undefined);
    }
    update(change: ViewUpdate) {
      if (!change.docChanged && !change.selectionSet) return;
      this.cancel();
      if (!change.docChanged) return;
      this.check();
      if (
        this.applying ||
        this.composing ||
        this.view.composing ||
        !change.transactions.some((t) => t.isUserEvent("input"))
      )
        return;
      this.auto();
    }
    auto() {
      const id = this.generation;
      queueMicrotask(() => {
        if (
          this.disposed ||
          id !== this.generation ||
          this.composing ||
          this.view.composing
        )
          return;
        const { selection, doc } = this.view.state;
        if (!selection.main.empty || selection.ranges.length !== 1) return;
        const at = selection.main.head;
        const line = doc.sliceString(doc.lineAt(at).from, at);
        if (/[,(]$/.test(line)) this.signature();
        else if (line.endsWith(".")) this.complete(".");
        else if (/[\p{ID_Continue}$]{2}$/u.test(line)) this.complete();
        else if (line.lastIndexOf("(") > line.lastIndexOf(")"))
          this.signature();
      });
    }
    async ask(action: EditorAction) {
      try {
        return await this.queries.query(
          action,
          this.view.state.doc,
          action.op === "completion",
        );
      } catch {
        return;
      }
    }
    complete(trigger?: string) {
      const { doc, selection } = this.view.state;
      if (
        !this.queries.supports("completion") ||
        !selection.main.empty ||
        selection.ranges.length !== 1
      )
        return false;
      this.close();
      const head = selection.main.head;
      void this.completions(head, {
        op: "completion",
        position: position(doc, head),
        trigger,
      });
      return true;
    }
    async completions(head: number, action: EditorAction, index = 0) {
      const generation = this.generation;
      let page = await this.ask(action);
      try {
        // Going back re-queries the same snapshot. Native continuation tokens
        // are single use. Do not retain every page of imports, edits and DOM.
        for (let i = 0; i < index; i++) {
          if (!page?.current() || !page.next) return;
          page = await page.next();
        }
      } catch {
        return;
      }
      if (page && generation === this.generation)
        this.completionPage(head, action, page, index);
    }
    completionPage(
      head: number,
      action: EditorAction,
      page: QueryResult,
      index: number,
    ) {
      if (!page.current()) return;
      const choices: Choice[] = [];
      if (index > 0)
        choices.push({
          label: "上一页补全",
          keepOpen: true,
          run: () => {
            if (!page.current()) return;
            this.close();
            void this.completions(head, action, index - 1);
          },
        });
      const start = choices.length;
      const ticket = { snapshot: page.snapshot, current: page.current };
      const items = page.items
        .filter((item) => item.op === "completion")
        .sort((a, b) =>
          a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0,
        );
      for (const item of items) {
        const hasImports: boolean = Array.isArray(item.imports);
        if (!item.id || !item.label || !hasImports) continue;
        const edits = checkedEdits(this.view.state.doc, [
          item.replace,
          ...item.imports,
        ]);
        const main = edits?.[0];
        if (!main || head < main.from || head > main.to) continue;
        const method = /^(?:function|method|constructor)$/i.test(item.kind);
        let insert = main.insert;
        const suffix = this.view.state.doc.sliceString(main.to, main.to + 1);
        if (method && !insert.includes("(") && suffix !== "(") insert += "()";
        if (method && suffix === "(" && insert.endsWith("()"))
          insert = insert.slice(0, -2);
        const imported = edits.slice(1);
        const shift = imported.reduce(
          (sum, e) =>
            e.to <= main.from ? sum + e.insert.length - e.to + e.from : sum,
          0,
        );
        const caret =
          main.from +
          shift +
          insert.length +
          (method ? (insert.endsWith("()") ? -1 : suffix === "(" ? 1 : 0) : 0);
        choices.push({
          label: item.label,
          detail: [item.qualifiedName, item.typeName]
            .filter(
              (value, i, fields) =>
                value && value !== item.label && fields.indexOf(value) === i,
            )
            .join(" · "),
          run: () => {
            if (
              !this.apply(
                ticket,
                [{ ...main, insert }, ...imported],
                "completion",
              )
            )
              return;
            this.view.dispatch({
              selection: { anchor: caret },
              scrollIntoView: true,
            });
            if (method) this.signature();
          },
        });
      }
      const next = page.next;
      if (next) {
        let loading = false;
        choices.push({
          label: "加载更多补全",
          keepOpen: true,
          run: () => {
            if (loading || !ticket.current()) return;
            loading = true;
            void next()
              .then((result) => {
                if (!ticket.current()) return;
                if (!result) return this.close();
                this.completionPage(head, action, result, index + 1);
              })
              .catch(() => {
                if (ticket.current()) this.close();
              });
          },
        });
      }
      if (!choices.length) return this.close();
      const list = choicePopup(
        head,
        "代码补全",
        choices,
        providerReason(page.reason),
      );
      list.menu.active = Math.min(start, choices.length - 1);
      this.show(list.tooltip, list.menu);
      list.menu.sync();
    }
    apply(
      page: Pick<QueryResult, "current" | "snapshot">,
      edits: readonly DocumentEdit[],
      origin: string,
    ) {
      if (!page.current() || this.composing || this.view.composing)
        return false;
      this.applying = true;
      try {
        const ok = editor.applyEdits(page.snapshot, edits, origin);
        if (ok) this.close();
        return ok;
      } finally {
        this.applying = false;
      }
    }
    signature() {
      if (!this.queries.supports("signatureHelp")) return;
      const { doc, selection } = this.view.state;
      const pos = selection.main.head;
      void this.ask({ op: "signatureHelp", position: position(doc, pos) }).then(
        (page) => {
          const item = page?.items[0];
          if (
            page?.current() &&
            item?.op === "signatureHelp" &&
            Array.isArray(item.signatures)
          )
            this.show(signaturePopup(pos, item, providerReason(page.reason)));
        },
      );
    }
    check() {
      clearTimeout(this.timer);
      this.marks = [];
      this.diagnostics = undefined;
      this.queries.cancel("diagnostics");
      if (!this.queries.supports("diagnostics")) return;
      this.timer = setTimeout(() => void this.inspect(), 300);
      queueMicrotask(() => {
        if (!this.disposed) onDiagnostics?.(undefined);
      });
    }
    async inspect() {
      const result = await this.ask({ op: "diagnostics", scope: "file" });
      if (!result?.current()) return;
      const doc = this.view.state.doc;
      const marks: Mark[] = [];
      for (const item of result.items) {
        if (
          item.op !== "diagnostics" ||
          !sameDiagnosticFile(item.location?.path, path) ||
          !item.id ||
          !Array.isArray(item.fixIds)
        )
          return;
        const range = span(doc, item.location.range);
        if (!range) return;
        if (/^naming[-_. ]?style/i.test(item.rule)) continue;
        marks.push({ ...range, item });
      }
      this.marks = marks.sort((a, b) => a.from - b.from);
      this.diagnostics = result;
      const decos = marks
        .filter((m) => m.to > m.from)
        .map(({ from, to, item }) =>
          Decoration.mark({ class: "aaw-problem-" + style(item) }).range(
            from,
            to,
          ),
        );
      this.view.dispatch({ effects: problems.of(Decoration.set(decos, true)) });
      onDiagnostics?.({
        current: result.current,
        open: (index, fix) => {
          const mark = marks[index];
          if (!mark || this.disposed || this.diagnostics !== result || !result.current()) return false;
          this.view.dispatch({selection: {anchor: mark.from}, scrollIntoView: true});
          this.view.focus();
          if (fix && mark.item.fixIds.length && this.queries.supports("codeActions"))
            void this.fix(mark, result);
          return true;
        },
        items: marks.map((m) => m.item),
        complete: result.complete,
        reason: result.reason,
      });
    }
    async fix(mark: Mark, diagnostics: QueryResult) {
      const result = await this.ask({
        op: "codeActions",
        diagnosticId: mark.item.id,
        range: mark.item.location.range,
      });
      // Coverage describes the search as a whole. Offer only the explicitly
      // linked, locally checked edits and let the user choose, even for Partial.
      if (!result?.current() || result.next || !diagnostics.current()) return;
      const choices: Choice[] = [];
      for (const item of result.items) {
        if (
          item.op !== "codeActions" ||
          !item.title ||
          !mark.item.fixIds.includes(item.id)
        )
          continue;
        const edits = checkedEdits(this.view.state.doc, item.edits);
        if (edits)
          choices.push({
            label: item.title,
            run: () => {
              if (diagnostics.current()) this.apply(result, edits, "quickFix");
            },
          });
      }
      if (!choices.length) return;
      const list = choicePopup(
        mark.from,
        "快速修复",
        choices,
        providerReason(result.reason),
      );
      this.show(list.tooltip, list.menu);
    }
    hover(pos: number, side: -1 | 1) {
      if (this.suppressed) return null;
      const at = side < 0 ? pos - 1 : pos;
      const cached = this.preview;
      if (cached && at >= cached.from && at < cached.to) {
        // 预判可能跨越索引切换。只复用成功结果；正式停留时允许一次独立的当前版本查询。
        return cached.result.then(result => {
          if (this.preview !== cached || !this.ctrl || !provider.current()) return null;
          if (result) return result;
          this.preview = undefined;
          return this.loadHover(pos, side);
        });
      }
      return this.loadHover(pos, side);
    }
    async loadHover(pos: number, side: -1 | 1) {
      const { selection, doc } = this.view.state;
      if (
        this.menu ||
        this.composing ||
        this.view.composing ||
        (!this.ctrl && !selection.main.empty)
      )
        return null;
      const diagnostic = this.diagnostics?.current()
        ? this.marks.find((m) => m.from <= pos && pos <= m.to)?.item
        : undefined;
      this.pointer = { pos, side };
      const fallback = diagnostic
        ? documentation(pos, [diagnostic.message, diagnostic.rule])
        : null;
      const locate = this.ctrl;
      if (!this.queries.supports("hover") || (!locate && fallback))
        return fallback;
      const at = locate && side < 0 ? pos - 1 : pos;
      if (at < 0 || (locate && at >= doc.length)) return fallback;
      const page = await this.ask({
        op: "hover",
        position: position(doc, at),
      });
      const entry = page?.items[0];
      if (!page?.current() || this.ctrl !== locate) return null;
      if (entry?.op !== "hover") return fallback;
      const call = span(doc, entry.declaration);
      if (!call) return fallback;
      if (locate) {
        if (
          page.items.length !== 1 ||
          typeof entry.signature !== "string" ||
          !entry.signature.trim() ||
          page.next ||
          at < call.from ||
          at >= call.to ||
          (entry.source?.path === path && !span(doc, entry.source.range))
        )
          return fallback;
        const label = locationLabel(entry.source, path, ownerProject);
        if (!label) return fallback;
        if (this.preview) {
          this.preview.from = call.from;
          this.preview.to = call.to;
        }
        // CM 的 hoverTooltip 会在任意事务中取消尚未返回的提示。
        // 等它接收结果后再挂下划线，并复查当前授权、选区和指针请求。
        const generation = this.generation;
        setTimeout(() => {
          if (this.disposed || !this.ctrl || generation !== this.generation || !page.current()) return;
          this.view.dispatch({ effects: link.of(Decoration.set([
            Decoration.mark({class: "aaw-definition-link"}).range(call.from, call.to),
          ])) });
        }, 0);
        const coverage = providerReason(page.reason, "declaration");
        return declarationHint(
          pos,
          label,
          entry.signature,
          doc.sliceString(call.from, call.to),
          page.complete
            ? ""
            : coverage && coverage !== page.reason
              ? coverage
              : "部分结果",
        );
      }
      return documentation(pos, [
        entry.signature,
        entry.summary,
        providerReason(page.reason) ?? "",
      ]);
    }
  }

  const controller = ViewPlugin.fromClass(Assistance);
  const hoverInfo = hoverTooltip(
    (view, pos, side) => view.plugin(controller)?.hover(pos, side) ?? null,
    {
      hoverTime: hoverDelay,
      hideOn: (tr) => tr.docChanged || !!tr.selection,
    },
  );
  return [
    assistTheme,
    tooltip,
    underlines,
    links,
    controller,
    hoverInfo,
    Prec.highest(
      EditorView.domEventHandlers({
        mousemove(event, view) {
          const owner = view.plugin(controller);
          if (!owner) return;
          if (owner.pinned) owner.resetHover();
          owner.pointer = undefined;
          owner.suppressed = false;
          owner.coords = {x: event.clientX, y: event.clientY};
          owner.modifier(event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey);
          if (owner.ctrl && !event.buttons) owner.previewAtPointer();
        },
        pointerdown(_event, view) {
          view.plugin(controller)?.suppress();
        },
        scroll(_event, view) {
          view.plugin(controller)?.scrolled();
        },
        blur(_event, view) {
          view.plugin(controller)?.close();
        },
        compositionstart(_event, view) {
          const active = view.plugin(controller);
          if (active) {
            active.composing = true;
            active.close();
          }
        },
        compositionend(_event, view) {
          const active = view.plugin(controller);
          if (active) {
            active.composing = false;
            active.auto();
          }
        },
        keydown(event, view) {
          const owner = view.plugin(controller);
          if (!owner || owner.blocked(event)) return false;
          if (
            !shortcuts &&
            event.ctrlKey &&
            event.altKey &&
            !event.shiftKey &&
            !event.metaKey &&
            event.key.toLowerCase() === "l"
          )
            return owner.command("format");
          if (!shortcuts && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key === " ")
            return owner.command("completion");
          if (!shortcuts && !event.ctrlKey && !event.metaKey) {
            if (event.altKey && !event.shiftKey && event.key === "Enter")
              return owner.command("quickFix");
            if (!event.altKey && event.key === "F2")
              return owner.command(
                event.shiftKey ? "previousProblem" : "nextProblem",
              );
          }
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
            return false;
          if (event.key === "Escape") {
            const showing =
              !!view.state.field(tooltip) || hasHoverTooltips(view.state);
            owner.close();
            return showing;
          }
          const menu = owner.menu;
          if (!menu) return false;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            menu.active =
              (menu.active +
                (event.key === "ArrowDown" ? 1 : -1) +
                menu.choices.length) %
              menu.choices.length;
            menu.sync();
            return true;
          }
          if (event.key === "Tab" || event.key === "Enter") {
            const choice = menu.choices[menu.active];
            choice?.run();
            if (!choice?.keepOpen && owner.menu === menu) owner.close();
            return true;
          }
          return false;
        },
      }),
    ),
  ];
}
