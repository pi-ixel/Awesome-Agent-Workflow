// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { fixture, DocumentAnnotationContext } from "./contextFixture.ts";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useStore } from "zustand";
import { it, expect, vi, afterEach } from "vitest";
import { createTestDocuments, documentFileHost } from "../../../helpers/documents.ts";
import { FilePreview } from "../../../../src/plugins/documents/ui/FilePreview.tsx";
import {
  documentTab,
  readDocumentTab,
} from "../../../../src/plugins/documents/ui/documentTabs.tsx";
import { createRightPanelStore } from "../../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { webviewStorage } from "../../../../src/plugins/host/service.ts";
import { pathKey } from "../../../../src/shared/panelPaths.ts";
import { indexProgress } from "../../../../src/shared/indexProgress.ts";
import { codeOptions } from "../../../../src/shared/codeOptions.ts";
import { createConfigurationScope } from "../../../../src/plugins/configuration/storage/records.ts";
import { createShortcuts } from "../../../../src/plugins/workbench/shortcuts/registry.ts";
import * as workbench from "../../../../src/plugins/workbench/service.ts";
import {
  trailFor,
  type CodeOpener,
} from "../../../../src/plugins/documents/codeNavigation/navigationHistory.ts";
import type { Grant } from "../../../../src/plugins/documents/search/textLocation.ts";
import type { CandidatePage } from "../../../../src/plugins/host/types.ts";
vi.mock("../../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));
const root = "D:/demo";
const paths = ["Controller", "Service", "Impl", "Mapper"].map(
  (n) => root + "/" + n + ".java",
);
const [a, b, c, d] = paths as [string, string, string, string];
const text = (path: string) => "go(); // " + path.split("/").at(-1);
const range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 2 },
};
const target = (path: string) => ({ path, text: text(path), range });
const dispose: (() => void)[] = [];
afterEach(() => {
  cleanup();
  dispose.splice(0).forEach((fn) => fn());
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function panels(initial = a) {
  const guard = vi.fn(() => true);
  const host = createRightPanelStore(webviewStorage, {
    guard,
    pending: () => false,
    confirm: () => Promise.resolve(true),
    isActive: () => true,
    register: () => () => {},
    run: (action) => action(),
  });
  dispose.push(() => host.dispose());
  const state = () => host.store.getState();
  const panel = () => state().projects[pathKey(root)]!;
  const add = (path: string, temporary?: symbol) =>
    state().openTab(root, { ...documentTab(path, false), temporary });
  add(initial);
  return { state, panel, add, guard, store: host.store };
}
it("同一授权只复用一个临时位置，正式标签、固定、编辑保护和跨会话均保留", () => {
  const { panel, state, guard, add } = panels();
  const token = Symbol();
  add(b, token);
  add(c, token);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c]);
  add(a, token);
  expect(panel().tabs[0]?.temporary).toBeUndefined();
  add(c, token);
  state().pinTab!(root, panel().active);
  add(d, token);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c, d]);
  guard.mockReturnValue(false);
  add(b, token);
  expect(panel().tabs.at(-1)?.data?.path).toBe(d);
  guard.mockReturnValue(true);
  add(b, Symbol());
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, c, d, b]);
  add(b);
  expect(panel().tabs.at(-1)?.temporary).toBeUndefined();
});
function setup(hosted?: Partial<Grant>, content = text, initial = a) {
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const { state, panel, store } = panels(initial);
  const versions = new Map(paths.map((p) => [p, "v1"]));
  let active = true;
  const resolve = vi.fn((path: string) =>
    Promise.resolve(target(paths[paths.indexOf(path) + 1] ?? a)),
  );
  const cancel = vi.fn();
  const grant = {
    ...hosted,
    root,
    id: "s1",
    current: () => active,
    location: (p: string) => Promise.resolve(p),
    resolve,
    cancel,
    invalidate: vi.fn(),
    confirm: () => Promise.resolve(true),
    candidates: () => Promise.resolve(({
      complete: false,
      items: [
        { name: "go", line: 1, kind: "method", path: c, epoch: 1, range },
      ],
    })),
  } as unknown as Grant;
  const docs = createTestDocuments({
    ...documentFileHost,
    navigationScope: undefined,
    codeNavigation: grant,
    watch: () => Promise.resolve(() => {}),
    preview: (path) => Promise.resolve(({
      kind: "text",
      content: content(path),
      bytes: content(path).length,
      mime: "text/plain",
    })),
    textWindow: (path) => Promise.resolve(({
      offset: 0,
      bytes: content(path).length,
      content: btoa(content(path)),
      version: versions.get(path) ?? "removed",
      dirty: false,
      edits: [],
    })),
  });
  dispose.push(() => docs.dispose());
  const open: CodeOpener = (path, line, temporary, valid, accepted) => {
    state().openTab(
      root,
      { ...documentTab(path, false, line), temporary },
      valid,
      accepted,
    );
    return Promise.resolve(true);
  };
  function View() {
    const tab = useStore(store, (s) =>
      s.projects[pathKey(root)]!.tabs.find(
        (t) => t.id === s.projects[pathKey(root)]!.active,
      ),
    );
    const file = readDocumentTab(tab, "file")!;
    return (
      <FilePreview
        key={file.path}
        documents={docs}
        project={root}
        path={file.path}
        line={file.line}
        openCode={open}
        onOpen={vi.fn()}
      />
    );
  }
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype,"scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  dispose.push(() => {
    if (scroll) Object.defineProperty(HTMLElement.prototype,"scrollIntoView",scroll); else Reflect.deleteProperty(HTMLElement.prototype,"scrollIntoView");
  });
  const draft = fixture(root);
  render(
    <DocumentAnnotationContext.Provider value={draft.editor}>
      <View />
    </DocumentAnnotationContext.Provider>,
  );
  const row = async (path: string) => {
    await waitFor(() =>
      expect(
        document.querySelector("[data-file-line] code")?.textContent,
      ).toEqual(text(path)),
    );
    await act(async () => {
      await Promise.resolve();
    });
    return document.querySelector("[data-file-line] code")!;
  };
  const jump = async (
    path: string,
    key = "b",
    shiftKey = false,
    altKey = false,
  ) => {
    const code = await row(path);
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const n = walker.nextNode()!;
    window.getSelection()!.setBaseAndExtent(n, 0, n, 2);
    fireEvent.keyDown(code, { key, ctrlKey: true, shiftKey, altKey });
  };
  return {
    grant,
    draft,
    resolve,
    row,
    jump,
    panel,
    versions,
    cancel,
    docs,
    revoke: () => {
      active = false;
    },
  };
}
it("首次跨文件跳转复核期间直接显示同一编辑器和目标选区，完成前拒绝写入", async () => {
  const { docs, jump, row } = setup();
  await row(a);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const open = docs.editor.openFile.bind(docs.editor);
  const pending = vi.spyOn(docs.editor, "openFile").mockImplementation(async (...args) => {
    await gate;
    return open(...args);
  });
  await jump(a);
  await waitFor(() => expect(pending).toHaveBeenCalled());
  const content = document.querySelector<HTMLElement>(".cm-content");
  expect(content?.textContent).toEqual(text(b));
  const view = EditorView.findFromDOM(content!)!;
  expect(view.state.readOnly).toBe(true);
  expect(view.state.sliceDoc(0, 2)).toBe("go");
  expect(view.state.selection.main.to).toBe(2);
  act(() => view.dispatch({ changes: { from: 0, insert: "wrong" } }));
  expect(view.state.doc.toString()).toBe(text(b));
  expect(docs.editor.snapshot(b)).toBeUndefined();
  await act(async () => { release(); await gate; });
  await waitFor(() => expect(view.state.readOnly).toBe(false));
  expect(document.querySelector(".cm-content")).toBe(content);
  expect(view.state.selection.main.to).toBe(2);
  act(() => view.dispatch({ changes: { from: 0, insert: "ok" } }));
  expect(docs.editor.snapshot(b)?.text).toEqual("ok" + text(b));
});
it("目标恢复了不同草稿时取消旧选区，保留草稿且不写回旧正文", async () => {
  const { docs, jump, row } = setup();
  await row(a);
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const pending = vi.spyOn(docs.editor, "openFile").mockImplementation(async (path, raw) => {
    await gate;
    docs.editor.receive(path, raw);
    docs.editor.edit(path, "recovered");
  });
  await jump(a);
  await waitFor(() => expect(pending).toHaveBeenCalled());
  const view = EditorView.findFromDOM(document.querySelector(".cm-content")!)!;
  expect(view.state.readOnly).toBe(true);
  const edits = vi.spyOn(docs.editor, "edit");
  await act(async () => { finish(); await gate; });
  await waitFor(() => expect(view.state.readOnly).toBe(false));
  expect(view.state.selection.main.empty).toBe(true);
  expect(view.state.doc.toString()).toBe("recovered");
  expect(docs.editor.snapshot(b)?.text).toBe("recovered");
  expect(edits).toHaveBeenCalledExactlyOnceWith(b, "recovered");
});
it("跨文件跳转用完整首块核验并显示小文件，不重复请求全文预览", async () => {
  const { docs, jump, row } = setup();
  await row(a);
  const preview = vi.spyOn(docs, "preview");
  const read = vi.spyOn(docs, "textWindow");
  await jump(a);
  await row(b);
  expect(read.mock.calls.filter(([path]) => pathKey(path) === pathKey(b)).length)
    .toBeGreaterThanOrEqual(3);
  expect(preview.mock.calls.filter(([path]) => pathKey(path) === pathKey(b)))
    .toHaveLength(0);
});
it("Controller → Service → Impl → Mapper，多步返回前进恢复位置和选区", async () => {
  const { row, jump, panel } = setup();
  await row(a);
  const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  HTMLElement.prototype.scrollIntoView = function () {
    const scroll = this.closest<HTMLElement>("[data-code-scroll]");
    if (scroll) scroll.scrollTop = 1573;
  };
  body.scrollTop = 1545;
  body.scrollLeft = 23;
  await jump(a);
  await jump(b);
  await jump(c);
  await row(d);
  expect(panel().tabs.map((t) => t.data?.path)).toEqual([a, d]);
  const arrow = (key: string) =>
    fireEvent.keyDown(document.querySelector("aside")!, { key, altKey: true });
  const flashes: string[] = [];
  const observe = new MutationObserver(records => {
    for (const record of records) for (const n of record.addedNodes)
      if (n.textContent?.includes("正在读取文件...")) flashes.push("loading");
  });
  observe.observe(document.body,{childList:true,subtree:true});
  const editorScroll = vi.spyOn(EditorView, "scrollIntoView");
  const centered = vi.spyOn(HTMLElement.prototype,"scrollIntoView");
  for (const path of [c, b, a]) {
    arrow("ArrowLeft");
    await row(path);
    expect(window.getSelection()?.toString()).toBe("go");
  }
  const restored = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  observe.disconnect();
  expect(flashes).toEqual([]);
  expect(centered.mock.contexts.filter(el => (el as HTMLElement)?.closest("[data-code-scroll]"))).toHaveLength(0);
  expect(editorScroll).not.toHaveBeenCalled();
  centered.mockRestore();
  expect(restored.scrollTop).toBe(1545);
  expect(restored.scrollLeft).toBe(23);
  expect(document.activeElement?.closest("aside")).toBeTruthy();
  arrow("ArrowRight");
  await row(b);
  fireEvent.mouseUp(document.querySelector("aside")!, { button: 4 });
  await row(c);
});
it("同一布局重挂既有 CM 锚点时精确恢复双轴，后续用户滚动不被重置", async () => {
  const contents = Array.from({ length: 420 }, () => text(a)).join("\n");
  const t = setup({}, path => path === a ? contents : text(path));
  const pane = () => document.querySelector<HTMLElement>("[data-code-scroll]")!;
  await t.row(a);
  const original = pane();
  // jsdom 没有排版引擎。先从实际长文档取一组有效行块，两次挂载复用同一组
  // 布局读数，避免把已测量和待测量的 CM 当作相同布局。滚动与历史仍由组件处理。
  const view = EditorView.findFromDOM(original.querySelector<HTMLElement>(".cm-content")!)!;
  const first = view.lineBlockAtHeight(1545 - view.documentPadding.top);
  const caret = first.from + 1;
  expect(first.from).toBeGreaterThan(0);
  expect(first.top + view.documentPadding.top).toBeLessThanOrEqual(1545);
  expect(first.bottom + view.documentPadding.top).toBeGreaterThan(1545);
  expect(view.contentHeight).toBeGreaterThan(1545 + 300);
  const proto = EditorView.prototype;
  vi.spyOn(proto, "documentPadding", "get").mockReturnValue(view.documentPadding);
  vi.spyOn(proto, "contentHeight", "get").mockReturnValue(view.contentHeight);
  vi.spyOn(proto, "lineWrapping", "get").mockReturnValue(view.lineWrapping);
  vi.spyOn(proto, "defaultCharacterWidth", "get").mockReturnValue(view.defaultCharacterWidth);
  vi.spyOn(proto, "defaultLineHeight", "get").mockReturnValue(view.defaultLineHeight);
  const lineAt = Object.getOwnPropertyDescriptor(proto, "lineBlockAt")!.value as EditorView["lineBlockAt"];
  vi.spyOn(proto, "lineBlockAt").mockImplementation(function (this: EditorView, pos) {
    return pos === caret && this.state.doc.lines === 420 ? first : lineAt.call(this, pos);
  });
  vi.spyOn(proto, "viewportLineBlocks", "get").mockImplementation(function (this: EditorView) {
    return this.state.doc.lines === 420 ? [first] : [this.lineBlockAt(0)];
  });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(610);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(Math.ceil(view.contentHeight));
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(720);
  act(() => {
    view.dispatch({ selection: { anchor: caret } });
    view.focus();
  });
  original.scrollTop = 1545;
  original.scrollLeft = 23;
  const capture = vi.spyOn(EditorView.prototype, "scrollSnapshot");
  fireEvent.keyDown(view.contentDOM, { key: "b", ctrlKey: true });
  await t.row(b);
  expect(capture).toHaveBeenCalledOnce();
  expect(trailFor(t.grant).destination(b, -1)?.scroll).toEqual({ top: 1545, left: 23 });
  fireEvent.keyDown(document.querySelector("aside")!, { key: "ArrowLeft", ctrlKey: true, altKey: true });
  await t.row(a);
  const restored = pane();
  expect(restored).not.toBe(original);
  expect(EditorView.findFromDOM(restored.querySelector<HTMLElement>(".cm-content")!)?.state.selection.main.head).toBe(caret);
  expect(restored.scrollTop).toBe(1545);
  expect(restored.scrollLeft).toBe(23);
  restored.scrollTop = 1230;
  restored.scrollLeft = 5;
  fireEvent.scroll(restored);
  await act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
  expect(restored.scrollTop).toBe(1230);
  expect(restored.scrollLeft).toBe(5);
});
it.each([
  [1575, 4745, 4647],
  [6671, 11801, 11580],
])("窗口同宽但虚拟文档高度改变时只恢复 CM 锚点，不覆盖为旧像素 %i", async (top, before, after) => {
  const t = setup();
  const pane = () => document.querySelector<HTMLElement>("[data-code-scroll]")!;
  await t.row(a);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(612);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(610);
  const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(before);
  pane().scrollTop = top;
  const capture = vi.spyOn(EditorView.prototype, "scrollSnapshot");
  await t.jump(a);
  await t.row(b);
  const snapshot: unknown = capture.mock.results[0]!.value;
  expect(trailFor(t.grant).destination(b, -1)?.scroll?.top).toBe(top);
  height.mockReturnValue(after);
  const updates = vi.spyOn(EditorView.prototype, "update");
  fireEvent.keyDown(document.querySelector("aside")!, { key: "ArrowLeft", ctrlKey: true, altKey: true });
  await t.row(a);
  expect(updates.mock.calls.some(([transactions]) =>
    transactions.some(tr => tr.effects.some(effect => effect === snapshot)))).toBe(true);
  expect(pane().scrollTop).not.toBe(top);
});
it("实时历史跨宽度重挂复用 CM 锚点，新授权仅按旧版双轴元数据恢复", async () => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>("node:crypto");
  vi.stubGlobal("crypto", webcrypto);
  const historyKey = "wrapped-navigation";
  const t = setup({ historyKey });
  const pane = () => document.querySelector<HTMLElement>("[data-code-scroll]")!;
  const arrow = (key: string) =>
    fireEvent.keyDown(document.querySelector("aside")!, { key, altKey: true });
  await t.row(a);
  const narrow = pane();
  Object.defineProperties(narrow, { clientHeight: { value: 300 }, clientWidth: { value: 240 } });
  narrow.scrollTop = 128;
  narrow.scrollLeft = 9;
  const capture = vi.spyOn(EditorView.prototype, "scrollSnapshot");
  await t.jump(a);
  await t.row(b);
  expect(capture).toHaveBeenCalledOnce();
  const snapshot: unknown = capture.mock.results[0]!.value;
  const live = trailFor(t.grant).destination(b, -1)!.scroll;
  expect(live).toStrictEqual({ top: 128, left: 9 });
  const other = pane();
  Object.defineProperty(other, "clientHeight", { value: 300 });
  other.scrollTop = 61;
  other.scrollLeft = 4;
  const updates = vi.spyOn(EditorView.prototype, "update");
  const sent = (effect: unknown) => updates.mock.calls.some(([transactions]) =>
    transactions.some(tr => tr.effects.some(e => e === effect)));
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(900);
  arrow("ArrowLeft");
  await t.row(a);
  expect(pane().clientWidth).toBeGreaterThan(narrow.clientWidth);
  expect(pane()).not.toBe(narrow);
  expect(sent(snapshot)).toBe(true);
  expect(capture).toHaveBeenCalledTimes(2);
  const forward: unknown = capture.mock.results[1]!.value;
  const restored = trailFor({ ...t.grant, id: "rebound" });
  expect(restored.current?.scroll).toStrictEqual({ top: 128, left: 9 });
  expect(restored.current?.scroll).not.toBe(live);
  expect(restored.destination(a, 1)?.scroll).toStrictEqual({ top: 61, left: 4 });
  updates.mockClear();
  arrow("ArrowRight");
  await t.row(b);
  expect(sent(forward)).toBe(true);
  // 再次回退，在会话重建前留下新的双轴位置。
  Object.defineProperty(pane(), "clientHeight", { value: 300 });
  pane().scrollTop = 73;
  pane().scrollLeft = 7;
  arrow("ArrowLeft");
  await t.row(a);
  const last: unknown = capture.mock.results.at(-1)!.value;
  cleanup();
  updates.mockClear();
  const next = setup({ historyKey });
  await next.row(a);
  arrow("ArrowRight");
  await next.row(b);
  expect(sent(last)).toBe(false);
  expect(pane().scrollTop).toBe(73);
  expect(pane().scrollLeft).toBe(7);
});
it("Ctrl+Shift+I 行下预览，Esc 不打开，显式打开才产生历史", async () => {
  const { jump, panel, grant, row } = setup();
  const devtools = vi.fn();
  document.addEventListener("keydown", devtools);
  try {
    await jump(a, "i", true);
    expect(devtools).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener("keydown", devtools);
  }
  const peek = await screen.findByLabelText("行内定义");
  expect(peek.parentElement?.previousElementSibling?.getAttribute("data-file-line")).toBe("1");
  expect(peek.textContent).toContain("Service.java");
  expect(panel().tabs).toHaveLength(1);
  expect(trailFor(grant).current).toBeUndefined();
  fireEvent.keyDown(document.querySelector("aside")!, { key: "Escape" });
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(trailFor(grant).current).toBeUndefined();
  await jump(a, "i", true);
  fireEvent.click(await screen.findByText(/打开文件 ↗/));
  await row(b);
  expect(trailFor(grant).can(b, -1)).toBe(true);
});
function definitions(path = b, name = "runImpl"): CandidatePage {
  return {
    epoch: 7, ticket: 11, offset: 0, status: "partial", complete: false,
    reason: "missing dependency or invalid source",
    items: [{ name, line: 1, kind: "method", path, epoch: 7, exact: true, range }],
  };
}
async function openTypeMenu() {
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  return screen.findByText("转到类型定义");
}
it("自定义类型定义键只在启用当前语言时生效，不占用 Ctrl+B", async () => {
  let value: string | null = null;
  const registry = createShortcuts(createConfigurationScope({
    getItem: () => value, setItem: (_, next) => { value = next; },
  }, "test"), () => {});
  const bindings = registry.service;
  const bind = vi.spyOn(bindings, "bind");
  bindings.enable("editor.definition", "editor.typeDefinition");
  expect(bindings.keys("editor.typeDefinition")).toEqual([]);
  bindings.update("editor.typeDefinition", ["F8"]);
  expect(bindings.keys("editor.typeDefinition")).toEqual(["F8"]);
  expect(bindings.keys("editor.definition")).toEqual(["Ctrl+B"]);
  dispose.push(registry.attach(window), () => registry.dispose());
  vi.spyOn(workbench, "useWorkbenchShortcuts").mockReturnValue(bindings);
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve(definitions()));
  t.grant.candidates = candidates;
  await t.row(a);
  const content = screen.getByRole("textbox", { name: "文件源码" });
  expect(bind).toHaveBeenCalledWith("editor.typeDefinition", expect.any(Function));
  const allows = vi.spyOn(codeOptions, "allows").mockReturnValue(false);
  fireEvent.keyDown(content, { key: "F8" });
  expect(candidates).not.toHaveBeenCalled();
  allows.mockRestore();
  fireEvent.keyDown(content, { key: "F8" });
  expect(candidates).toHaveBeenCalledWith("typeDefinition", a, text(a), range.start);
  await screen.findByRole("dialog", { name: "选择类型定义" });
});
it("当前语言关闭时更多菜单不展示类型定义", async () => {
  const t = setup();
  await t.row(a);
  vi.spyOn(codeOptions, "allows").mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  await screen.findByRole("menu");
  expect(screen.queryByText("转到类型定义")).toBeNull();
});
it("类型定义菜单打开后关闭当前语言，旧命令不可执行", async () => {
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve(definitions()));
  t.grant.candidates = candidates;
  await t.row(a);
  const item = await openTypeMenu();
  vi.spyOn(codeOptions, "allows").mockReturnValue(false);
  fireEvent.click(item);
  expect(candidates).not.toHaveBeenCalled();
});
it.each(["关闭语言", "切换归属", "撤权"])("等待类型定义时%s，迟到的精确结果不能打开", async (change) => {
  const t = setup();
  let resolve!: (page: CandidatePage) => void;
  const candidates = vi.fn(() => new Promise<CandidatePage>(done => { resolve = done; }));
  const confirm = vi.fn(() => Promise.resolve(true));
  t.grant.candidates = candidates;
  t.grant.confirm = confirm;
  await t.row(a);
  fireEvent.click(await openTypeMenu());
  expect(candidates).toHaveBeenCalledOnce();
  if (change === "关闭语言") vi.spyOn(codeOptions, "allows").mockReturnValue(false);
  else if (change === "切换归属") act(() => codeOptions.changed());
  else t.revoke();
  await act(() => Promise.resolve(resolve({ ...definitions(), complete: true, status: "ok" })));
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog", { name: "选择类型定义" })).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});
it("类型定义使用独立操作，完整且唯一才直达，复核来源和目标", async () => {
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve({
    ...definitions(), complete: true, status: "ok" as const,
  }));
  const confirm = vi.fn(() => Promise.resolve(true));
  t.grant.candidates = candidates;
  t.grant.confirm = confirm;
  await t.row(a);
  fireEvent.click(await openTypeMenu());
  await t.row(b);
  expect(candidates).toHaveBeenCalledWith("typeDefinition", a, text(a), range.start);
  expect(t.resolve).not.toHaveBeenCalled();
  expect(confirm.mock.calls).toEqual([[b,7],[a,7],[b,7],[a,7]]);
});
it("不完整的类型定义须手动确认，并且不展示越权续页", async () => {
  const t = setup();
  const first = { ...definitions(), nextOffset: 1 };
  const next = { ...definitions("D:/other/Key.java", "secretSymbol"), previousOffset: 0, offset: 1 };
  t.grant.candidates = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  await t.row(a);
  fireEvent.click(await openTypeMenu());
  await screen.findByRole("dialog", { name: "选择类型定义" });
  expect(screen.getByText("模块、依赖或源码未能完整解析")).toBeTruthy();
  expect(t.panel().tabs).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(screen.queryByText("runImpl")).toBeNull());
  expect(document.body.innerHTML).not.toMatch(/secretSymbol|Key\.java/);
  expect(t.panel().tabs).toHaveLength(1);
});
it("打开类型定义菜单后撤权不发请求", async () => {
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve(definitions()));
  t.grant.candidates = candidates;
  await t.row(a);
  const item = await openTypeMenu();
  t.revoke();
  fireEvent.click(item);
  expect(candidates).not.toHaveBeenCalled();
  expect(t.panel().tabs).toHaveLength(1);
});
it("跨文件导航直接聚焦选区，不先切到文件面板再失焦", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve(target(b)) });
  await t.row(a);
  const focused: EventTarget[] = [];
  const record = (event: FocusEvent) => { if (event.target) focused.push(event.target); };
  document.addEventListener("focusin", record);
  try {
    await t.jump(a);
    await t.row(b);
    const pane = document.querySelector("aside")!;
    const code = pane.querySelector(".cm-content")!;
    expect(document.activeElement).toBe(code);
    expect(window.getSelection()?.toString()).toBe("go");
    expect(focused).toContain(code);
    expect(focused).not.toContain(pane);
  } finally {
    document.removeEventListener("focusin", record);
  }
});

const mapperJava = root + "/src/main/java/demo/SysUserMapper.java";
const mapperXml = root + "/src/main/resources/mapper/system/SysUserMapper.xml";
const javaMethod = "    public SysUser selectUserById(Long userId);";
const xmlStatement = '    <select id="selectUserById">';
const mapperSource = (path: string) => pathKey(path) === pathKey(mapperJava)
  ? ["package demo;", "interface SysUserMapper {", javaMethod, "}"].join("\n")
  : ['<mapper namespace="demo.SysUserMapper">', xmlStatement, "    </select>", "</mapper>"].join("\n");
const javaSpan = { start: { line: 2, character: 19 }, end: { line: 2, character: 33 } };
const xmlSpan = { start: { line: 1, character: 16 }, end: { line: 1, character: 30 } };
async function mapperView(line: string) {
  const content = () => document.querySelector<HTMLElement>(".cm-content");
  await waitFor(() => expect(content()?.textContent).toContain(line));
  await act(async () => { await Promise.resolve(); });
  return EditorView.findFromDOM(content()!)!;
}
function mapperKey(view: EditorView) {
  const from = view.state.doc.toString().indexOf("selectUserById");
  act(() => {
    view.dispatch({ selection: { anchor: from, head: from + 14 } });
    view.focus();
  });
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: "b" });
}
it("Mapper Ctrl+B 双向选中声明并居中，后退恢复 XML 选区", async () => {
  const resolveOrList = vi.fn((path: string) => {
    const down = pathKey(path) === pathKey(mapperJava);
    const target = down ? mapperXml : mapperJava;
    return Promise.resolve({ path: target, text: mapperSource(target), range: down ? xmlSpan : javaSpan });
  });
  const t = setup({ resolveOrList }, mapperSource, mapperJava);
  t.versions.set(mapperJava, "j1");
  t.versions.set(mapperXml, "x1");
  const java = await mapperView(javaMethod);
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  mapperKey(java);
  const xml = await mapperView(xmlStatement);
  const selected = (view: EditorView) => {
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("selectUserById");
    expect(scroll).toHaveBeenCalledWith(from, { y: "center" });
  };
  selected(xml);
  scroll.mockClear();
  mapperKey(xml);
  selected(await mapperView(javaMethod));
  expect(resolveOrList.mock.calls.map(([p]) => p)).toEqual([mapperJava, mapperXml]);
  fireEvent.click(screen.getByRole("button", { name: "后退" }));
  const back = await mapperView(xmlStatement);
  expect(back.state.selection.main.from).toBe(back.state.doc.line(2).from + 16);
  expect(window.getSelection()?.toString()).toBe("selectUserById");
});
it("Mapper XML 结构仅调用 H1 文档符号，按语句定位且不请求 Java 类型操作", async () => {
  const inspectCode = vi.fn(() => Promise.reject(new Error("未提供 XML 富结构")));
  const t = setup({ inspectCode, cancelView: vi.fn() }, mapperSource, mapperXml);
  const query = vi.fn(() => Promise.resolve({
    epoch: 7,
    complete: false,
    items: [{
      path: mapperXml, owner: "demo.SysUserMapper", name: "selectUserById",
      kind: "statement", epoch: 7, line: 2, range: xmlSpan,
    }],
  }));
  t.grant.candidates = query;
  const view = await mapperView(xmlStatement);
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, altKey: true, key: "b" });
  fireEvent.keyDown(view.contentDOM, { ctrlKey: true, key: "F12" });
  await screen.findByText("demo.SysUserMapper · selectUserById");
  expect(query).toHaveBeenCalledExactlyOnceWith("documentSymbol", mapperXml, mapperSource(mapperXml), range.start);
  expect(inspectCode).not.toHaveBeenCalled();
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  fireEvent.keyDown(screen.getByLabelText("筛选文件结构"), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const { from, to } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe("selectUserById");
  expect(scroll).toHaveBeenCalledWith(from, { y: "center" });
});
it.each(["普通 XML", "原声明", "切换工作区", "撤销授权"])(
  "Mapper 定义不打开过期、越界或指回自身的目标：%s",
  async (change) => {
    const source = change === "普通 XML" ? mapperJava : mapperXml;
    const target = change === "普通 XML" ? root + "/settings.xml"
      : change === "原声明" ? mapperXml : mapperJava;
    const destination = {
      path: target, text: mapperSource(target),
      range: target === mapperJava ? javaSpan : xmlSpan,
    };
    let finish!: (result: typeof destination) => void;
    const resolveOrList = vi.fn(() => new Promise<typeof destination>((done) => { finish = done; }));
    const t = setup({ resolveOrList }, mapperSource, source);
    const view = await mapperView(source === mapperJava ? javaMethod : xmlStatement);
    mapperKey(view);
    expect(resolveOrList).toHaveBeenCalledOnce();
    if (change === "切换工作区") act(() => codeOptions.changed());
    if (change === "撤销授权") t.revoke();
    await act(() => Promise.resolve(finish(destination)));
    expect(t.panel().tabs.map((tab) => tab.data?.path)).toEqual([source]);
    expect(trailFor(t.grant).current).toBeUndefined();
    expect(screen.queryByRole("dialog", { name: "选择定义" })).toBeNull();
  },
);
it("Mapper 单条推断定义保留候选，选择时授权已过期不能打开", async () => {
  const page: CandidatePage = {
    epoch: 7, ticket: 12, offset: 0, status: "partial", complete: false,
    reason: "ambiguous or incomplete static resolution",
    items: [{ name: "selectUserById", kind: "statement", line: 2,
      path: mapperXml, epoch: 7, exact: false, range: xmlSpan }],
  };
  const t = setup({ resolveOrList: () => Promise.resolve(page) }, mapperSource, mapperJava);
  mapperKey(await mapperView(javaMethod));
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  expect(modal.querySelector('[role="group"]')).toHaveAccessibleName(mapperXml);
  expect(modal.querySelector(".route-file")).toHaveTextContent("2");
  const first = modal.querySelector(".route-hit button")!;
  expect(first).toHaveFocus();
  expect(first).not.toHaveAttribute("data-hint");
  expect(first).not.toHaveAttribute("title");
  expect(first).toHaveAccessibleDescription(mapperXml);
  expect(modal.querySelector('[aria-label="关闭选择定义"]')).toBeVisible();
  expect(modal.textContent).toContain("静态分析存在歧义或覆盖不完整");
  expect(screen.getByRole("img", { name: "部分结果" })).toBeTruthy();
  expect(t.panel().tabs).toHaveLength(1);
  t.grant.confirm = (path) => Promise.resolve(path !== mapperXml);
  fireEvent.doubleClick(modal.querySelector(".route-hit button")!);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
});
function mapperViewport(view: EditorView) {
  const body = view.scrollDOM;
  Object.defineProperty(body, "clientHeight", { value: 300 });
  body.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
  body.querySelectorAll<HTMLElement>("[data-file-line]").forEach((el, i) => {
    el.getBoundingClientRect = () => ({ top: i * 20, bottom: (i + 1) * 20 }) as DOMRect;
  });
  fireEvent.scroll(body);
}
it("Mapper 路径即使当前无映射声明也保留空列，不生成虚假按钮", async () => {
  const mapperOrigins = vi.fn((view: string) => Promise.resolve({
    view, epoch: 4, complete: true, items: [],
  }));
  setup({
    mapperOrigins, inspectCode: vi.fn(), resolveOrList: vi.fn(), cancelView: vi.fn(),
  }, () => "<theme/>", mapperXml);
  const view = await mapperView("<theme/>");
  mapperViewport(view);
  await waitFor(() => expect(mapperOrigins).toHaveBeenCalledOnce());
  expect(view.scrollDOM.querySelector(".aaw-source-markers")).toBeTruthy();
  expect(view.scrollDOM.querySelector(".code-gutter")).toBeNull();
});
// origins() runs before epoch confirmation and the React effect installing the listener.
function trackMapperHover(view: EditorView) {
  const listeners = vi.spyOn(view.contentDOM, "addEventListener");
  return async () => {
    await waitFor(() => expect(listeners.mock.calls.some(([event, , options]) =>
      event === "mousemove" && typeof options === "object" && !!options?.signal)).toBe(true));
    listeners.mockRestore();
  };
}
async function mapperGutter(path: string) {
  const xml = path === mapperXml;
  const origin = xml ? xmlSpan : javaSpan;
  const to = xml ? mapperJava : mapperXml;
  const inspectCode = vi.fn((view: string) => Promise.resolve({
    view, epoch: 4, complete: true, items: [],
  }));
  const mapperOrigins = vi.fn<NonNullable<Grant["mapperOrigins"]>>((view) => Promise.resolve({
    view, epoch: 4, complete: !xml, items: [{
      epoch: 4, line: origin.start.line + 1, path, kind: xml ? "statement" : "method",
      name: "selectUserById", range: origin,
    }],
  }));
  const resolveOrList = vi.fn(() => Promise.resolve({
    path: to, text: mapperSource(to), range: xml ? javaSpan : xmlSpan,
  }));
  const t = setup({ mapperOrigins, inspectCode, resolveOrList, cancelView: vi.fn() }, mapperSource, path);
  t.versions.set(mapperJava, "j1");
  t.versions.set(mapperXml, "x1");
  const view = await mapperView(xml ? xmlStatement : javaMethod);
  const hoverInstalled = xml ? trackMapperHover(view) : undefined;
  const lane = view.scrollDOM.querySelector(".aaw-source-markers");
  expect(lane).toBeTruthy();
  mapperViewport(view);
  const arrow = await screen.findByRole("button", {
    name: (xml ? "查找 Java 声明" : "查找 Mapper") + " selectUserById",
  });
  expect(view.scrollDOM.querySelector(".aaw-source-markers")).toBe(lane);
  await hoverInstalled?.();
  return { ...t, arrow, inspectCode, mapperOrigins, resolveOrList, origin, view };
}
it.each([mapperJava, mapperXml])("Mapper 箭头按可见声明查找，点击后只查一次并居中：%s", async (path) => {
  const t = await mapperGutter(path);
  expect(t.arrow.closest("[data-code-gutter-line]")?.getAttribute("data-code-gutter-line"))
    .toBe(String(t.origin.start.line + 1));
  expect(t.mapperOrigins).toHaveBeenCalledTimes(1);
  expect(t.resolveOrList).not.toHaveBeenCalled();
  if (path === mapperXml) {
    expect(t.inspectCode).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".code-gutter")).toHaveLength(1);
  } else expect(t.mapperOrigins.mock.calls[0]?.[4]).toBe(4);
  const caret = t.view.state.doc.line(t.origin.start.line + 1).from + t.origin.start.character + 3;
  act(() => {
    t.view.dispatch({ selection: { anchor: caret } });
    t.view.focus();
  });
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  fireEvent.click(t.arrow);
  const view = await mapperView(path === mapperXml ? javaMethod : xmlStatement);
  expect(t.resolveOrList).toHaveBeenCalledExactlyOnceWith(path, mapperSource(path), t.origin.start);
  const { from, to } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe("selectUserById");
  expect(scroll).toHaveBeenCalledWith(from, { y: "center" });
  scroll.mockClear();
  fireEvent.keyDown(view.contentDOM, { key: "ArrowLeft", ctrlKey: true, altKey: true });
  const back = await mapperView(path === mapperXml ? xmlStatement : javaMethod);
  expect(back.state.selection.main.empty).toBe(true);
  expect(back.state.selection.main.head).toBe(caret);
  expect(scroll).not.toHaveBeenCalled();
});
it.each(["撤权", "禁用标记", "快照过期"])("Mapper 箭头失效后不请求定义：%s", async (change) => {
  const t = await mapperGutter(mapperXml);
  const confirm = vi.fn(() => Promise.resolve(false));
  t.grant.confirm = confirm;
  if (change === "撤权") t.revoke();
  if (change === "禁用标记") {
    dispose.push(() => codeOptions.set("gutter", true));
    act(() => codeOptions.set("gutter", false));
    expect(screen.queryByRole("button", { name: /查找 Java 声明/ })).toBeNull();
  }
  fireEvent.click(t.arrow);
  await act(async () => { await Promise.resolve(); });
  if (change === "快照过期") expect(confirm).toHaveBeenCalledExactlyOnceWith(mapperXml, 4);
  else expect(confirm).not.toHaveBeenCalled();
  expect(t.resolveOrList).not.toHaveBeenCalled();
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
});
it("定义完整且原生返回直达目标时只查一次", async () => {
  const resolveOrList = vi.fn(() => Promise.resolve(target(b)));
  const t = setup({ resolveOrList });
  await t.jump(a);
  await t.row(b);
  expect(resolveOrList).toHaveBeenCalledExactlyOnceWith(a, text(a), range.start);
  expect(t.resolve).not.toHaveBeenCalled();
});
it("跨文件定义即使只有一条精确候选，部分结果也须选择并在读取前后复权", async () => {
  const resolveOrList = vi.fn(() => Promise.resolve(definitions()));
  const t = setup({ resolveOrList });
  const confirm = vi.fn(() => Promise.resolve(true));
  t.grant.confirm = confirm;
  await t.jump(a);
  await screen.findByRole("dialog", { name: "选择定义" });
  expect(screen.getByRole("img", { name: "部分结果" })).toBeTruthy();
  expect(screen.getByText("模块、依赖或源码未能完整解析")).toBeTruthy();
  expect(t.panel().tabs).toHaveLength(1);
  expect(confirm).not.toHaveBeenCalled();
  fireEvent.doubleClick(screen.getByText("runImpl"));
  await t.row(b);
  expect(confirm.mock.calls).toEqual([[b, 7], [a, 7], [b, 7], [a, 7]]);
  expect(resolveOrList).toHaveBeenCalledTimes(1);
  expect(t.resolve).not.toHaveBeenCalled();
  expect(trailFor(t.grant).can(b, -1)).toBe(true);
});
it.each([mapperJava, mapperXml])("候选历史摘要等待期间宿主撤销文件权限，拒绝跳转：%s", async (revoked) => {
  const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>("node:crypto");
  vi.stubGlobal("crypto", webcrypto);
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const digest = webcrypto.subtle.digest.bind(webcrypto.subtle);
  const paused = vi.spyOn(webcrypto.subtle, "digest").mockImplementation(async (...args) => {
    const result = await digest(...args);
    await gate;
    return result;
  });
  const page: CandidatePage = {
    ...definitions(),
    items: [{ name: "selectUserById", kind: "statement", line: 2,
      path: mapperXml, epoch: 7, exact: false, range: xmlSpan }],
  };
  const t = setup({
    historyKey: "mapper-proof", resolveOrList: () => Promise.resolve(page),
  }, mapperSource, mapperJava);
  t.versions.set(mapperJava, "j1");
  t.versions.set(mapperXml, "x1");
  let denied = false;
  const confirm = vi.fn<Grant["confirm"]>((path) => Promise.resolve(!denied || path !== revoked));
  t.grant.confirm = confirm;
  mapperKey(await mapperView(javaMethod));
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  fireEvent.doubleClick(modal.querySelector(".route-hit button")!);
  await waitFor(() => expect(paused).toHaveBeenCalledTimes(2));
  // 整体工作区授权仍在，只有宿主对原文件版本的复核能察觉变化。
  expect(t.grant.current()).toBe(true);
  denied = true;
  release();
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "选择定义" })).toBeNull());
  expect(t.panel().tabs.map((tab) => tab.data?.path)).toEqual([mapperJava]);
  expect(trailFor(t.grant).current).toBeUndefined();
  expect(confirm.mock.calls).toEqual([[mapperXml, 7], [mapperJava, 7], [mapperXml, 7], [mapperJava, 7]]);
});
it("快速定义选中候选只行内预览，显式打开时再次复权", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve(definitions()) });
  const confirm = vi.fn(() => Promise.resolve(true));
  t.grant.confirm = confirm;
  await t.jump(a, "i", true);
  await screen.findByRole("dialog", { name: "预览定义" });
  fireEvent.doubleClick(screen.getByText("runImpl"));
  const peek = await screen.findByLabelText("行内定义");
  expect(peek.textContent).toContain("Service.java");
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
  confirm.mockClear();
  fireEvent.click(screen.getByText(/打开文件 ↗/));
  await t.row(b);
  expect(confirm.mock.calls).toEqual([[b, 7], [a, 7]]);
});
it("关闭快速定义列表后不再拦截下一次 Escape", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve(definitions()) });
  await t.jump(a, "i", true);
  const list = await screen.findByRole("dialog", { name: "预览定义" });
  fireEvent.keyDown(list, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "预览定义" })).toBeNull();
  t.cancel.mockClear();
  fireEvent.keyDown(document.querySelector("aside")!, { key: "Escape" });
  expect(t.cancel).not.toHaveBeenCalled();
  expect(t.panel().tabs).toHaveLength(1);
});
it("快速定义显式打开时原候选已失效则收起预览", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve(definitions()) });
  await t.jump(a, "i", true);
  fireEvent.doubleClick(await screen.findByText("runImpl"));
  await screen.findByLabelText("行内定义");
  t.grant.confirm = () => Promise.resolve(false);
  fireEvent.click(screen.getByText(/打开文件 ↗/));
  await waitFor(() => expect(screen.queryByLabelText("行内定义")).toBeNull());
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
});
it("完整定义列表的首尾单条都不可直跳，分页沿用定义位置和票据", async () => {
  const first: CandidatePage = {
    ...definitions(), complete: true, status: "ok", reason: null, nextOffset: 1,
  };
  const last: CandidatePage = {
    ...definitions(c, "secondImpl"), complete: true, status: "ok", reason: null,
    offset: 1, previousOffset: 0,
  };
  const resolveOrList = vi.fn(() => Promise.resolve(first));
  const t = setup({ resolveOrList });
  const turn = vi.fn().mockResolvedValueOnce(last).mockResolvedValueOnce(first);
  t.grant.candidates = turn;
  await t.jump(a);
  fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
  await screen.findByText("secondImpl");
  expect(screen.queryByText("runImpl")).toBeNull();
  expect(screen.queryByRole("img", { name: "部分结果" })).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  await screen.findByText("runImpl");
  expect(turn.mock.calls).toEqual([1, 0].map(offset => [
    "definition", a, text(a), range.start, { epoch: 7, ticket: 11, offset },
  ]));
  expect(resolveOrList).toHaveBeenCalledTimes(1);
  expect(t.resolve).not.toHaveBeenCalled();
});
it("空的部分定义显示实际原因，不丢失组合信息或重发直达请求", async () => {
  const reason = "工作区文件未能全部读取；未保存覆盖尚不完整";
  const t = setup({ resolveOrList: () => Promise.resolve({ ...definitions(), reason, items: [] }) });
  await t.jump(a);
  await screen.findByText(reason);
  expect(screen.queryByText("未找到匹配项")).toBeNull();
  expect(t.resolve).not.toHaveBeenCalled();
});
it("定义候选复查失败不导航，不留历史", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve(definitions()) });
  t.grant.confirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await t.jump(a);
  fireEvent.doubleClick(await screen.findByText("runImpl"));
  await waitFor(() => expect(screen.queryByText("runImpl")).toBeNull());
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
});
it("越权定义的路径、名称和原因均不可显示", async () => {
  const resolveOrList = vi.fn(() => Promise.resolve({
    ...definitions("D:/demo/../private/file.rs", "secretSymbol"), reason: "secretReason",
  }));
  const t = setup({ resolveOrList });
  await t.jump(a);
  await act(async () => {});
  expect(resolveOrList).toHaveBeenCalledTimes(1);
  expect(document.body.innerHTML).not.toMatch(/secretSymbol|secretReason|private/);
  expect(t.resolve).not.toHaveBeenCalled();
});
it("翻页的定义不属于授权根时不交付任何候选，诊断不回显外部路径", async () => {
  const t = setup({ resolveOrList: () => Promise.resolve({
    ...definitions(), reason: "unreadable C:/private/key.rs", nextOffset: 1,
  }) });
  t.grant.candidates = () => Promise.resolve({
    ...definitions("C:/private/key.rs", "secretSymbol"), offset: 1, previousOffset: 0,
  });
  await t.jump(a);
  await screen.findByText("定义的工作区覆盖不完整");
  expect(document.body.innerHTML).not.toContain("C:/private");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(screen.queryByText("runImpl")).toBeNull());
  expect(document.body.innerHTML).not.toMatch(/secretSymbol|C:\/private/);
  expect(t.panel().tabs).toHaveLength(1);
});
it("部分实现即使一条也要确认，过期历史跳过，授权隔离", async () => {
  const { jump, panel, versions, row, grant } = setup();
  await jump(a);
  await jump(b, "b", false, true);
  await screen.findByRole("img", {name:"部分结果"});
  expect(panel().tabs.at(-1)?.data?.path).toBe(b);
  const candidate = screen.getByRole("group", { name: c }).querySelector(".route-file")!;
  expect(candidate).toHaveTextContent("1");
  expect(candidate.closest("button")?.textContent).not.toContain("D:");
  fireEvent.doubleClick(candidate);
  await row(c);
  versions.set(b, "changed");
  fireEvent.keyDown(document.querySelector("aside")!, {
    key: "ArrowLeft",
    altKey: true,
  });
  await row(a);
  expect(trailFor({ ...grant, id: "s2" }).current).toBeUndefined();
});
it("撤权或取消时丢弃迟到的内联结果", async () => {
  const { resolve, jump, revoke, panel, cancel } = setup();
  let finish!: (v: ReturnType<typeof target>) => void;
  resolve.mockImplementation(
    () =>
      new Promise((r) => {
        finish = r;
      }),
  );
  await jump(a, "i", true);
  fireEvent.keyDown(document.querySelector("aside")!, { key: "Escape" });
  expect(cancel).toHaveBeenCalled();
  await act(() => Promise.resolve(finish(target(b))));
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  await jump(a, "i", true);
  revoke();
  await act(() => Promise.resolve(finish(target(b))));
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(panel().tabs).toHaveLength(1);
});

it("目标与 Provider 提供的版本内容不一致，不能替换标签", async () => {
  const { resolve, panel, jump, grant } = setup();
  resolve.mockResolvedValue({ ...target(b), text: "obsolete" });
  await jump(a);
  await waitFor(() => expect(resolve).toHaveBeenCalled());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  expect(panel().tabs).toHaveLength(1);
  expect(trailFor(grant).current).toBeUndefined();
});
it("历史上限 200，方向键不拦截会话输入", async () => {
  const { grant, jump, row, panel } = setup();
  await jump(a);
  await row(b);
  const input = document.createElement("textarea");
  document.body.append(input);
  expect(fireEvent.keyDown(input, { key: "ArrowLeft", altKey: true })).toBe(
    true,
  );
  expect(panel().tabs.at(-1)?.data?.path).toBe(b);
  input.remove();
  const trail = trailFor(grant);
  for (let i = 0; i < 202; i++)
    trail.visit({ path: String(i), range }, { path: String(i + 1), range });
  expect(trail.can("202", -199)).toBe(true);
  expect(trail.can("202", -200)).toBe(false);
});
it("文件结构按需读取当前文件、过滤并用 Enter 在原标签定位", async () => {
  const { grant, row, panel } = setup();
  const code = await row(a);
  const query = vi.fn(() => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [
      {
        name: "go",
        kind: "method",
        owner: "Controller",
        line: 1,
        path: a,
        range,
        epoch: 7,
      },
    ],
  })));
  grant.candidates = query;
  expect(query).not.toHaveBeenCalled();
  fireEvent.keyDown(code, { key: "F12", ctrlKey: true });
  await screen.findByText("Controller · go");
  expect(query).toHaveBeenCalledWith("documentSymbol", a, text(a), {
    line: 0,
    character: 0,
  });
  const input = screen.getByRole("searchbox", { name: "筛选文件结构" });
  fireEvent.change(input, { target: { value: "missing" } });
  await screen.findByText("没有匹配的文件结构");
  fireEvent.change(input, { target: { value: "go" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.getSelection()?.toString()).toBe("go");
  expect(panel().tabs).toHaveLength(1);
});
it("在诊断能力就绪前为工具栏保留同宽的位置，避免鼠标滑出索引按钮", async () => {
  const { row } = setup();
  await row(a);
  const structure = await screen.findByRole("button", { name: "文件结构" });
  const slot = structure.previousElementSibling;
  expect(slot).toHaveClass("w-10", "shrink-0");
  expect(slot).toHaveAttribute("aria-hidden", "true");
});

it("文件结构撤权后不展示迟到结果，Esc 释放请求", async () => {
  const { grant, row, revoke, cancel } = setup();
  await row(a);
  let finish!: () => void;
  grant.candidates = async () => {
    await new Promise<void>((r) => {
      finish = r;
    });
    return {
      epoch: 7,
      complete: true,
      items: [
        { name: "secret", kind: "method", line: 1, path: a, range, epoch: 7 },
      ],
    };
  };
  fireEvent.click(screen.getByRole("button", { name: "文件结构" }));
  await waitFor(() => expect(finish).toBeDefined());
  revoke();
  await act(() => Promise.resolve(finish()));
  expect(screen.queryByText("secret")).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(cancel).not.toHaveBeenCalled();
});
it("文件结构保留同名落点、排除跨根项并拒绝打开时失效的页", async () => {
  const { grant, row } = setup();
  await row(a);
  const item = {
    name: "go",
    kind: "method",
    line: 1,
    path: a,
    range,
    epoch: 7,
  };
  grant.candidates = () => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [
      item,
      {
        ...item,
        range: {
          start: { line: 0, character: 1 },
          end: { line: 0, character: 2 },
        },
      },
      { ...item, name: "outside", path: "D:/other/Bad.java" },
    ],
  }));
  fireEvent.click(screen.getByRole("button", { name: "文件结构" }));
  await screen.findByText("2 / 2 · 覆盖不完整");
  expect(screen.queryByText("outside")).toBeNull();
  grant.confirm = () => Promise.resolve(false);
  const input = screen.getByRole("searchbox", { name: "筛选文件结构" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input.getAttribute("aria-activedescendant")).toBe("outline-1");
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByText("文件结构已失效，请重新打开");
});
it("候选加号只加入当前会话", async () => {
  const { draft, jump, panel } = setup();
  await jump(a, "b", false, true);
  fireEvent.click(await screen.findByRole("button", { name: "加入当前会话 go" }));
  await waitFor(() =>
    expect(draft.put).toHaveBeenCalledWith(draft.editor.activeScope!(root), [
      expect.objectContaining({ path: c, quote: "go" }),
    ]),
  );
  expect(panel().tabs).toHaveLength(1);
});
function richFixture(
  options: {
    epoch?: () => number;
    partial?: boolean;
    multiple?: boolean;
    windows?: boolean;
    wrongOrigin?: boolean;
    nativePath?: boolean;
    exact?: boolean;
    down?: boolean;
  } = {},
) {
  const source = [
    "class Brand {",
    " void deleteBrand(Long id) {",
    "  return;",
    " }",
    "",
    " void deleteBrand(List<Long> ids) {}",
    "}",
  ].join("\n");
  const span = (line: number, character: number, end: number, last = line) => ({
    start: { line, character },
    end: { line: last, character: end },
  });
  const base = {
    path: a,
    epoch: 4,
    kind: "method",
    name: "deleteBrand",
    parentId: "brand",
    returns: "void",
  };
  const declarations = [
    {
      ...base,
      name: "Brand",
      kind: "class",
      line: 1,
      range: span(0, 6, 11),
      body: span(0, 0, 1, 6),
      symbolId: "brand",
      parentId: null,
    },
    {
      ...base,
      line: 2,
      symbolId: "one",
      signature: "deleteBrand(Long)",
      range: span(1, 6, 17),
      body: span(1, 1, 2, 3),
    },
    {
      ...base,
      line: 6,
      symbolId: "two",
      signature: "deleteBrand(List<Long>)",
      range: span(5, 6, 17),
      body: span(5, 1, 36),
    },
  ];
  const link = {
    path: options.nativePath ? b.replaceAll("/", "\\") : b,
    name: "go",
    line: 1,
    epoch: 4,
    kind: "ImplementedBy",
    down: options.down ?? true,
    origin: span(1, 6, 17),
    range,
    exact: options.exact ?? true,
  };
  const inspectCode = vi.fn(
    (
      view: string,
      path: string,
      _source: string,
      visible?: typeof range,
      window?: {epoch:number;offset:number;down?:boolean},
    ) => {
      if (options.windows && path === a) {
        const offset = window?.offset ?? 0;
        const paging = { view, epoch: 4, offset, previousOffset:offset ? 0 : undefined, nextOffset:offset ? undefined : 1 };
        if (!visible) return Promise.resolve({...paging,complete:true,items:offset?declarations.slice(2):declarations.slice(0,2)});
        if (!window) return Promise.resolve({view,epoch:4,complete:false,items:[
          {...link,targetCount:2},
          {...link,name:"other",path:d,origin:span(1,20,22)},
        ]});
        return Promise.resolve({...paging,complete:false,items:[{
          ...link,name:offset?"secondTarget":"firstTarget", path:offset?c:b,
          origin:options.wrongOrigin ? span(1,20,22) : link.origin,
        }]});
      }
      const items = visible
        ? options.multiple
          ? [link, { ...link, path: c }]
          : [link]
        : declarations;
      return Promise.resolve({
        view,
        epoch: options.epoch?.() ?? 4,
        complete: !options.partial,
        items: path === a ? items.map((item) => ({ ...item, epoch: options.epoch?.() ?? 4 })) : [],
      });
    },
  );
  const result = setup({ inspectCode, cancelView: vi.fn() }, (p) =>
    p === a ? source : text(p.replaceAll("\\", "/")),
  );
  return {
    ...result,
    inspectCode,
    async ready() {
      await waitFor(() =>
        expect(document.querySelector("[data-code-scroll]")).toBeTruthy(),
      );
      const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
      Object.defineProperty(body, "clientHeight", { value: 300 });
      body.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
      body
        .querySelectorAll<HTMLElement>("[data-file-line]")
        .forEach((row, i) => {
          row.getBoundingClientRect = () =>
            ({ top: i * 20, bottom: i * 20 + 20 }) as DOMRect;
        });
      fireEvent.scroll(body);
      return await screen.findByRole("button", { name: /转到(接口|实现) go/ });
    },
  };
}
it("Hosted 可见范围一次查询，类名筛选重载，方法空行不误归属", async () => {
  const t = richFixture();
  await t.ready();
  expect(t.inspectCode.mock.calls.filter((c) => c[3])).toHaveLength(1);
  fireEvent.click(document.querySelector('[data-file-line="3"] code')!);
  expect(
    screen.getByRole("button", { name: "deleteBrand(Long)" }),
  ).toBeTruthy();
  fireEvent.click(document.querySelector('[data-file-line="5"]')!);
  expect(
    screen.queryByRole("button", { name: "deleteBrand(Long)" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Brand" }));
  await screen.findByText("Brand · 2 个方法");
  const field = screen.getByLabelText("筛选文件结构");
  fireEvent.change(field, { target: { value: "List<Long>" } });
  expect(screen.getByText("deleteBrand(List<Long>)")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(window.getSelection()?.toString()).toBe("deleteBrand");
});
it("后台清单换代后原位置重新获取可见箭头，点击只使用新 epoch", async () => {
  let epoch = 4;
  const t = richFixture({ epoch: () => epoch });
  await t.ready();
  const confirm = vi.fn<Grant["confirm"]>((_path, version) => Promise.resolve(version === epoch));
  t.grant.confirm = confirm;
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  try {
    act(() => {
      epoch = 5;
      indexProgress.bind(() => Promise.resolve({
        phase: "partial", catalogEpoch: epoch, planned: 2, analyzed: 2, indexed: 2, elapsedMs: 37,
      }), 1);
    });
    await waitFor(() => expect(t.inspectCode.mock.calls.filter((c) => c[3])).toHaveLength(2));
    const arrow = await screen.findByRole("button", { name: /转到实现 go/ });
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(arrow);
    await t.row(b);
    expect(confirm).toHaveBeenCalledWith(b, 5);
    expect(confirm).not.toHaveBeenCalledWith(b, 4);
  } finally {
    indexProgress.bind();
  }
});

it("Hosted 只有可信唯一箭头可直接跳转", async () => {
  const t = richFixture();
  const arrow = await t.ready();
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  fireEvent.click(arrow);
  await t.row(b);
  expect(scroll).toHaveBeenCalledWith(0, { y: "center" });
  expect(t.panel().tabs.at(-1)?.temporary).toBeTruthy();
});
it("Windows 原生箭头路径经标签规范化后，裸行号不能覆盖目标选区", async () => {
  const t = richFixture({ nativePath: true });
  fireEvent.click(await t.ready());
  const row = await t.row(b);
  if (!(row instanceof HTMLElement)) throw new Error("目标行未挂载");
  const view = EditorView.findFromDOM(row)!;
  const { from, to } = view.state.selection.main;
  expect(view.state.sliceDoc(from, to)).toBe("go");
});
it("Hosted 单条精确关系覆盖不完整也直达，提示可返回", async () => {
  const t = richFixture({partial:true});
  fireEvent.click(await t.ready());
  await t.row(b);
  await screen.findByText(/可能还有其他匹配/);
  fireEvent.click(screen.getByRole("button",{name:"返回"}));
  await waitFor(() => expect(document.querySelector("[data-file-line] code")?.textContent).toBe("class Brand {"));
  expect(screen.queryByText(/可能还有其他匹配/)).toBeNull();
});
it.each([{ partial: true, exact:false }, { multiple: true }, { exact: false, down: false }])(
  "Hosted 缺乏直达证据先列候选 %o",
  async (options) => {
    const t = richFixture(options);
    fireEvent.click(await t.ready());
    await screen.findByText("选择关联声明");
    const chooser=screen.getByRole("dialog",{name:"选择关联声明"});
    expect(chooser.classList.contains("route-popup")).toBe(true);
    expect(chooser.textContent).not.toMatch(/结果不完整|省略|关闭|omitted/);
    expect(!!chooser.querySelector('[aria-label="部分结果"]')).toBe(!!options.partial);
    expect(document.querySelector(".code-relation svg")).toBeTruthy();
    expect(t.panel().tabs).toHaveLength(1);
  },
);
it("Hosted 撤权后拒绝箭头", async () => {
  const t = richFixture();
  const arrow = await t.ready();
  t.revoke();
  fireEvent.click(arrow);
  expect(t.panel().tabs).toHaveLength(1);
});
it("Hosted 不支持时仅回退到旧文件结构，不显示推测箭头", async () => {
  const t = setup({
    inspectCode: (view) => Promise.resolve(({
      view,
      epoch: 7,
      items: [],
      unsupported: true,
      complete: false,
    })),
    cancelView: vi.fn(),
  });
  t.grant.candidates = () => Promise.resolve(({
    epoch: 7,
    complete: true,
    items: [{ path: a, range, epoch: 7, name: "go", kind: "method", line: 1 }],
  }));
  const code = await t.row(a);
  fireEvent.keyDown(code, { key: "F12", ctrlKey: true });
  await screen.findByText("go", { selector: "button span" });
  expect(screen.queryByRole("button", { name: /转到实现/ })).toBeNull();
});
it("Hosted 调用返回错视图或失效代次时不交付", async () => {
  const { navigationForGrant } =
    await import("../../../../src/plugins/host/filesystem/codeNavigation.ts");
  const grant = navigationForGrant(
    root,
    "S1",
    () => true,
    <T,>() => Promise.resolve(({ view: "A", epoch: 7, items: [], complete: true }) as T),
  );
  await expect(grant.inspectCode("B", a, text(a))).rejects.toThrow("失效");
  const pending = grant.inspectCode("A", a, text(a));
  grant.invalidate();
  await expect(pending).rejects.toThrow("失效");
});
it("选区批注浮钮不截获行内定义的一次 Escape", async () => {
  const { row } = setup();
  const code = await row(a);
  const n = document.createTreeWalker(code, NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(n, 0, n, 2);
  fireEvent.pointerUp(code);
  expect(screen.getByLabelText("选区操作")).toHaveTextContent("批注");
  fireEvent.keyDown(code, { key: "i", ctrlKey: true, shiftKey: true });
  expect(await screen.findByLabelText("行内定义")).toBeTruthy();
  expect(screen.queryByLabelText("选区操作")).toBeNull();
  fireEvent.keyDown(code, { key: "Escape" });
  fireEvent.keyUp(code, { key: "Escape" });
  expect(screen.queryByLabelText("行内定义")).toBeNull();
  expect(screen.queryByLabelText("选区操作")).toBeNull();
});

// Computing every button's accessible name during discovery can starve the
// route timer. Keep the same deadline and full role, visibility and name check.
function findRouteButton(timeout?: number) {
  return waitFor(() => {
    if (!document.querySelector('button[aria-label^="查找前端调用"]'))
      throw new Error("等待前端调用标记挂载");
    return screen.getByRole("button", { name: /查找前端调用/ });
  }, timeout === undefined ? {} : { timeout });
}

it.each([false, true])("文件预览仅显示已验证的路由，右键和行号使用同一位置，旧快捷键不再触发，选区 %s", async (selected) => {
  const source = '@GetMapping("/list")';
  const routeSearch = vi.fn(() => Promise.resolve(({
    epoch: 4, complete: true, items:[{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  })));
  const t = setup({ routeSearch }, () => source);
  const query = vi.fn(() => Promise.resolve(({complete:false,epoch:4,items:[b,c].map(path=>({path,kind:"HTTP",name:"GET /list · 静态",line:1,epoch:4,range}))})));
  t.grant.candidates=query;
  const code = await screen.findByText("GetMapping",{exact:false}).catch(()=>document.querySelector("code")!);
  const marker=await findRouteButton();
  fireEvent.keyDown(code,{ctrlKey:true,altKey:true,key:"h"});
  expect(query).not.toHaveBeenCalled();
  if (selected) contextSelection(code);
  else fireEvent.contextMenu(code);
  fireEvent.click(await screen.findByText(/查找前端调用/));
  await screen.findByText(/Service.java · 1/);
  expect(screen.queryByText(/部分结果/)).toBeNull();
  const partial = screen.getByRole("img", {name:"部分结果"});
  expect(partial.parentElement?.textContent).toBe("2");
  expect(partial.closest("[title]")).toBeNull();
  expect(screen.queryByText(/^(静态|精确|候选)$/)).toBeNull();
  expect(query).toHaveBeenCalledWith("routes",a,source,range.start);
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(marker);
  fireEvent.click(await screen.findByText(/Service.java · 1/));
  await waitFor(()=>expect(t.panel().tabs.length).toBe(2));
});
it("普通类不添加 HTTP 入口，历史按钮保持占位，Ctrl+Alt+左右导航",async()=>{
  const routeSearch=vi.fn();
  const t=setup({routeSearch});
  await t.row(a);
  expect(screen.getByRole("button",{name:"后退"}).hasAttribute("disabled")).toBe(true);
  await t.jump(a);
  await t.row(b);
  const move=(key:string)=>fireEvent.keyDown(document.querySelector("aside")!,{ctrlKey:true,altKey:true,key});
  move("ArrowLeft");
  await t.row(a);
  move("ArrowRight");
  await t.row(b);
  expect(routeSearch).not.toHaveBeenCalled();
  expect(screen.queryByText("返回来源")).toBeNull();
});
it("路由标记在当前编辑器先读取，完成后继续查询声明关系", async () => {
  let done!: () => void;
  const pending = new Promise<void>((resolve) => { done = resolve; });
  const routeSearch = vi.fn(async () => {
    await pending;
    return { epoch: 7, complete: false, items: [] };
  });
  const inspectCode = vi.fn((view: string) => Promise.resolve(({
    epoch: 7, view, complete: true, items: [],
  })));
  setup({ routeSearch, inspectCode, cancelView: vi.fn() }, () => '@GetMapping("/list")');
  await waitFor(() => expect(routeSearch).toHaveBeenCalledWith("/", a));
  const body = document.querySelector<HTMLElement>("[data-code-scroll]")!;
  Object.defineProperty(body, "clientHeight", { value: 300 });
  body.getBoundingClientRect = () => ({ top: 0, bottom: 300 }) as DOMRect;
  body.querySelector<HTMLElement>("[data-file-line]")!.getBoundingClientRect =
    () => ({ top: 0, bottom: 20 }) as DOMRect;
  fireEvent.scroll(body);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 160)); });
  expect(inspectCode).not.toHaveBeenCalled();
  done();
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(2));
});

it("点击地球让未完成的视图查询让路，并且只打开一次候选列表", async () => {
  const cancelView = vi.fn();
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const inspectCode = vi.fn(async (view: string) => {
    await wait;
    return { epoch: 7, view, complete: true, items: [] };
  });
  const t = setup({
    inspectCode, cancelView,
    routeSearch: () => Promise.resolve(({
      epoch: 7, complete: false,
      items: [{ path: a, name: "GET /list", kind: "HTTP", line: 1, epoch: 7,
        range, route: { direction: "definition" as const, uncertain: false } }],
    })),
  }, () => '@GetMapping("/list")');
  const candidates = vi.fn(() => {
    return Promise.resolve({ epoch: 7, complete: false, items: [] });
  });
  t.grant.candidates = candidates;
  const globe = await findRouteButton();
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(1));
  fireEvent.click(globe);
  await waitFor(() => expect(candidates).toHaveBeenCalledTimes(1));
  expect(cancelView).toHaveBeenCalledWith(inspectCode.mock.calls[0]![0]);
  expect(cancelView.mock.invocationCallOrder[0]).toBeLessThan(candidates.mock.invocationCallOrder[0]!);
  finish();
  await waitFor(() => expect(inspectCode).toHaveBeenCalledTimes(2));
  expect(candidates).toHaveBeenCalledTimes(1);
});

it("路由翻页后使用当前文件的事实，迟到候选在撤权后丢弃",async()=>{
  const routeSearch=vi.fn(()=>Promise.resolve(({epoch:7,complete:false,ticket:3,offset:0,total:2,items:[{path:b,name:"GET /list",kind:"HTTP",line:1,epoch:7,range}]})));
  const routePage=vi.fn(()=>Promise.resolve(({epoch:7,complete:false,ticket:3,offset:1,total:2,items:[{path:a,name:"GET /list",kind:"HTTP",line:1,epoch:7,range,route:{direction:"definition" as const,uncertain:false}}]})));
  const t=setup({routeSearch,routePage},()=> '@GetMapping("/list")');
  let done!:()=>void;
  const pending=new Promise<void>(resolve=>{done=resolve});
  t.grant.candidates=vi.fn(async()=>{await pending;return {epoch:7,complete:false,items:[{path:b,name:"GET /list",kind:"HTTP",line:1,epoch:7,range}]}});
  // Wait for discovery before walking the whole toolbar's accessibility tree.
  await waitFor(() => expect(routePage).toHaveBeenCalledWith(
    "/", expect.objectContaining({ epoch: 7, ticket: 3, offset: 0, total: 2 }), 1,
  ));
  fireEvent.click(await findRouteButton());
  await waitFor(()=>expect(t.grant.candidates).toHaveBeenCalledTimes(1));
  expect(routeSearch).toHaveBeenCalledWith("/", a);
  expect(routePage).toHaveBeenCalledTimes(1);
  t.revoke();
  await act(()=>Promise.resolve(done()));
  expect(screen.queryByText(/Service.java · 1/)).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});
it("设置遮挡的文件恢复后再检索路由，避让待处理请求并重新验证过期页", async () => {
  let busy = true;
  const routeSearch = vi.fn(() => Promise.resolve(({
    epoch: 4, complete: true, items: [{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  }))).mockRejectedValueOnce(Error("会话或文件已变化"));
  setup({routeSearch, canDiscoverRoutes: () => !busy}, () => '@GetMapping("/list")');
  const panel = document.querySelector("aside")!;
  panel.setAttribute("inert", "");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
  expect(routeSearch).not.toHaveBeenCalled();
  panel.removeAttribute("inert");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
  expect(routeSearch).not.toHaveBeenCalled();
  busy = false;
  expect(await findRouteButton(2000)).toBeTruthy();
  expect(routeSearch).toHaveBeenCalledTimes(2);
});
it("HTTP 首次点击后，其他面板的滚动不应关闭正在加载的候选", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch: 4, complete: true, items: [{path:a,kind:"HTTP",name:"GET /list",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:false}}]
  }))}, () => '@GetMapping("/list")');
  let finish!: () => void;
  const ready = new Promise<void>(resolve => {finish = resolve;});
  t.grant.candidates = vi.fn(async () => {
    await ready;
    return {complete:false,epoch:4,items:[{path:b,kind:"HTTP",name:"GET /list · 静态",line:1,epoch:4,range}]};
  });
  fireEvent.click(await findRouteButton());
  await screen.findByText(/正在查找关联接口/);
  fireEvent.scroll(document.body);
  await act(() => Promise.resolve(finish()));
  await screen.findByText(/可能还有其他匹配/);
  await waitFor(() => expect(t.panel().tabs).toHaveLength(2));
  expect(t.grant.candidates).toHaveBeenCalledTimes(1);
});

it("动态参数只标候选并解释具体路径段，完整列表不显示部分结果图标", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch:4,complete:true,items:[{path:a,name:"GET /system/user/{userId}",kind:"HTTP",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:true}}]
  }))}, () => '@GetMapping("/{userId}")');
  t.grant.candidates=vi.fn(()=>Promise.resolve(({complete:true,epoch:4,items:[{path:b,name:"GET /system/user/list · 候选",kind:"HTTP",line:1,epoch:4,range}]})));
  fireEvent.click(await findRouteButton());
  expect((await screen.findByText("候选")).getAttribute("data-hint")).toContain("「list」可能匹配「{userId}」");
  expect(screen.queryByRole("img",{name:"部分结果"})).toBeNull();
});

it("Ctrl+Alt+B 复核同版本可见声明与实现落点后直达", async () => {
  const t = richFixture();
  t.grant.candidates = () => Promise.resolve(({complete:true,epoch:4,items:[
    {path:b,name:"go",kind:"method",line:1,epoch:4,range}
  ]}));
  await t.ready();
  const code = document.querySelector('[data-file-line="2"] code')!;
  const walker = document.createTreeWalker(code,NodeFilter.SHOW_TEXT);
  let node;
  while ((node=walker.nextNode())) {
    const index = node.textContent!.indexOf("deleteBrand");
    if (index < 0) continue;
    window.getSelection()!.setBaseAndExtent(node,index,node,index+11);
    break;
  }
  fireEvent.keyDown(code,{key:"b",ctrlKey:true,altKey:true});
  await t.row(b);
  expect(screen.queryByText(/可能还有其他匹配/)).toBeNull();
});
it.each([
  ["references", "查找引用"],
  ["implementation", "查找实现"],
] as const)("索引受限时%s单条精确结果也保留部分提示，随后仍能跳转已确认定义", async (op, title) => {
  const t = setup({ resolveOrList: () => Promise.resolve(target(b)) });
  const candidates = vi.fn(() => Promise.resolve({
    complete: false, epoch: 4,
    items: [{ path: c, name: "partialHit", kind: "method", line: 1, epoch: 4, range, exact: true }],
  }));
  t.grant.candidates = candidates;
  const code = await t.row(a);
  const node = document.createTreeWalker(code, NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(node, 0, node, 2);
  fireEvent.keyDown(code, op === "references"
    ? { key: "F7", altKey: true }
    : { key: "b", ctrlKey: true, altKey: true });
  const dialog = await screen.findByRole("dialog", { name: title });
  expect(dialog.querySelector('[aria-label="部分结果"]')).toBeTruthy();
  expect(dialog.textContent).toContain("partialHit");
  expect(t.panel().tabs).toHaveLength(1);
  expect(candidates).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: "Escape" });
  await t.jump(a);
  await t.row(b);
  expect(candidates).toHaveBeenCalledTimes(1);
});

it("Alt+F7 单条精确引用仍列出，空实现复用结果浮窗", async () => {
  const t = setup();
  t.grant.candidates = (op) => Promise.resolve(({complete:true,epoch:4,items:op === "implementation" ? [] : [
    {path:b,name:"go",kind:"method",line:1,epoch:4,range,exact:true}
  ]}));
  const code = await t.row(a);
  const node = document.createTreeWalker(code,NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(node,0,node,2);
  fireEvent.keyDown(code,{key:"F7",altKey:true});
  await screen.findByRole("dialog",{name:"查找引用"});
  fireEvent.keyDown(window,{key:"Escape"});
  await t.jump(a,"b",false,true);
  const empty = await screen.findByText("未找到匹配项");
  expect(empty.closest(".route-popup")).toBe(screen.getByRole("dialog",{name:"查找实现"}));
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("HTTP 空结果保留原地浮窗、路由、数量和部分覆盖标识", async () => {
  const t = setup({routeSearch: () => Promise.resolve(({
    epoch:4,complete:true,items:[{path:a,name:"GET /system/user/{id}",kind:"HTTP",line:1,epoch:4,range,route:{direction:"definition" as const,uncertain:true}}]
  }))}, () => '@GetMapping("/system/user/{id}")');
  t.grant.candidates = () => Promise.resolve(({complete:false,epoch:4,items:[]}));
  fireEvent.click(await findRouteButton());
  const empty = await screen.findByText("已分析范围内没有可打开的匹配项");
  const dialog = screen.getByRole("dialog",{name:"HTTP 接口"});
  expect(empty.closest(".route-popup")).toBe(dialog);
  expect(dialog.querySelector(".route-title")?.textContent).toContain("GET /system/user/{id}");
  expect(dialog.querySelector(".route-count")?.textContent).toBe("0");
  expect(dialog.querySelector('[aria-label="部分结果"]')).toBeTruthy();
  fireEvent.keyDown(window,{key:"Escape"});
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});

it("行号栏在异步标记到达前后保持固定偏移和两位最小宽度", async () => {
  const t = richFixture();
  const check = () => {
    const lane = document.querySelector<HTMLElement>(".code-gutter")!;
    const number = document.querySelector<HTMLElement>("[data-annotation-line]")!;
    expect(lane.style.width).toBe("22px");
    expect(number.style.left).toBe(lane.style.width);
    expect(number.style.paddingRight).toBe("6px");
    expect(number.style.width).toContain("2ch");
    expect(document.querySelector("[data-file-line] code")?.classList.contains("pl-2")).toBe(true);
  };
  await waitFor(() => expect(document.querySelector("[data-file-line]")).toBeTruthy());
  check();
  await t.ready();
  check();
});
it("三位数文件从首行起保留三位行号", async () => {
  setup({}, () => Array(125).fill("go();").join("\n"));
  await waitFor(() => expect(document.querySelector('[data-annotation-line="1"]')).toBeTruthy());
  const numbers = document.querySelectorAll<HTMLElement>('[data-annotation-line]');
  expect(numbers.length).toBeGreaterThan(1);
  for (const number of numbers) {
    expect(number.style.width).toContain("3ch");
    expect(number.style.left).toBe("22px");
  }
});

function pagedGrant(grant: Grant, stale = false) {
  const query = vi.fn<Grant["candidates"]>((op, path, _source, _position, window) => {
    const offset = window?.offset ?? 0;
    const destination = op === "documentSymbol" ? path : offset ? c : b;
    return Promise.resolve({
      complete: false, ticket: 7, epoch: stale && offset ? 5 : 4, offset,
      nextOffset: offset ? undefined : 1,
      previousOffset: offset ? 0 : undefined,
      items: [{ path: destination, name: offset ? "secondPage" : "firstPage",
        kind: "method", line: 1, epoch: 4, range, exact: true }],
    });
  });
  grant.candidates = query;
  return query;
}

it("实现候选按需翻页，单条精确末页仍须显式选择", async () => {
  const t = setup();
  const query = pagedGrant(t.grant);
  await t.jump(a, "b", false, true);
  const first = await screen.findByText("firstPage");
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(first, {key:"PageDown"});
  await screen.findByText("secondPage");
  expect(screen.queryByText("firstPage")).toBeNull();
  expect(query).toHaveBeenLastCalledWith("implementation",a,text(a),range.start,{ticket:7,epoch:4,offset:1});
  fireEvent.click(screen.getByRole("button",{name:"上一页"}));
  await screen.findByText("firstPage");
  fireEvent.click(screen.getByRole("button",{name:"下一页"}));
  fireEvent.doubleClick(await screen.findByText("secondPage"));
  await t.row(c);
});

it("引用翻页后拒绝旧工作区结果", async () => {
  const t = setup();
  pagedGrant(t.grant,true);
  const code = await t.row(a);
  const node = document.createTreeWalker(code,NodeFilter.SHOW_TEXT).nextNode()!;
  window.getSelection()!.setBaseAndExtent(node,0,node,2);
  fireEvent.keyDown(code,{key:"F7",altKey:true});
  fireEvent.click(await screen.findByRole("button",{name:"下一页"}));
  await waitFor(()=>expect(screen.queryByRole("dialog",{name:"查找引用"})).toBeNull());
  expect(screen.queryByText("secondPage")).toBeNull();
  expect(t.panel().tabs).toHaveLength(1);
});

it("文件结构 H1 回退只展示当前窗口并能返回首页", async () => {
  const t = setup();
  const query = pagedGrant(t.grant);
  fireEvent.keyDown(await t.row(a), {key:"F12",ctrlKey:true});
  await screen.findByText("firstPage");
  fireEvent.click(screen.getByRole("button",{name:"下一页"}));
  await screen.findByText("secondPage");
  expect(query).toHaveBeenLastCalledWith("documentSymbol",a,text(a),range.start,{ticket:7,epoch:4,offset:1});
  expect(screen.queryByText("firstPage")).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"上一页"}));
  await screen.findByText("firstPage");
});

it("HTTP 第五页仍显示当前文件箭头，多目标可往返分页且末页不自动跳转", async () => {
  const marker = (offset: number) => ({
    epoch: 7, ticket: 3, offset, total: 601, complete: false,
    items: Array.from({length: Math.min(150,601-offset)}, () => ({
      path: offset === 600 ? a : b, kind:"HTTP", name:"GET /list", line:1, epoch:7, range,
      route:{direction:"definition" as const,uncertain:false},
    })),
  });
  const hits = (offset: number) => ({
    epoch: 7, ticket: 4, offset, total: 151, complete: true,
    items: Array.from({length: Math.min(150,151-offset)}, (_,i) => ({
      path:b,kind:"HTTP", name:"GET /list · 静态", line:i+offset+1, epoch:7,range,exact:true,
    })),
  });
  // Keep the final page pending so the test observes discovery and rendering separately.
  let finish!: () => void;
  const tail = new Promise<ReturnType<typeof marker>>(resolve => { finish = () => resolve(marker(600)); });
  const routePage = vi.fn((q:string, _prior:unknown, offset:number) =>
    q === "/" && offset === 600 ? tail : Promise.resolve(q === "/" ? marker(offset) : hits(offset)));
  const t=setup({routeSearch:() => Promise.resolve(marker(0)),routePage},()=> '@GetMapping("/list")');
  t.grant.candidates=vi.fn(() => Promise.resolve(hits(0)));
  await waitFor(() => expect(routePage.mock.calls.map(call => call[2])).toEqual([150, 300, 450, 600]));
  expect(screen.queryByRole("button", { name: /查找前端调用/ })).toBeNull();
  await act(async () => { finish(); await tail; });
  fireEvent.click(await findRouteButton());
  expect(routePage).toHaveBeenCalledTimes(4);
  fireEvent.click(await screen.findByText("下一页"));
  expect(await screen.findByText("151–151 / 151")).toBeTruthy();
  expect(t.panel().tabs).toHaveLength(1);
  fireEvent.click(screen.getByText("上一页"));
  expect(await screen.findByText("1–150 / 151")).toBeTruthy();
  expect(routePage).toHaveBeenCalledTimes(6);
  expect(t.grant.candidates).toHaveBeenCalledTimes(1);
});

it("可见关系按同一行的精确声明区分，展开后只请求当前方向的目标页",async ()=>{
  const t=richFixture({windows:true});
  const arrow=await t.ready();
  expect(screen.getByRole("button",{name:/转到实现 other/})).toBeTruthy();
  expect(t.inspectCode.mock.calls.filter(call=>call[3] && call[4])).toHaveLength(0);
  fireEvent.click(arrow);
  await screen.findByText("firstTarget");
  const expanded=t.inspectCode.mock.calls.find(call=>call[3] && call[4])!;
  expect(expanded[3]).toEqual({start:{line:1,character:6},end:{line:1,character:17}});
  expect(expanded[4]).toEqual({epoch:4,offset:0,down:true});
  fireEvent.click(screen.getByRole("button",{name:"下一页"}));
  const target=await screen.findByText("secondTarget");
  expect(screen.queryByText("firstTarget")).toBeNull();
  expect(screen.getByRole("img",{name:"部分结果"})).toBeTruthy();
  fireEvent.doubleClick(target);
  await t.row(c);
});
it("多目标关系展开后拒绝同一行另一声明的响应",async ()=>{
  const t=richFixture({windows:true,wrongOrigin:true});
  fireEvent.click(await t.ready());
  await waitFor(()=>expect(t.inspectCode.mock.calls.some(call=>call[3] && call[4])).toBe(true));
  await waitFor(()=>expect(screen.queryByRole("dialog",{name:"选择关联声明"})).toBeNull());
  expect(t.panel().tabs).toHaveLength(1);
});
it("富大纲跨页保留父声明筛选",async ()=>{
  const t=richFixture({windows:true});
  await t.ready();
  fireEvent.click(document.querySelector('[data-file-line="3"] code')!);
  fireEvent.click(screen.getByRole("button",{name:"Brand"}));
  await screen.findByText("Brand · 1 个方法");
  fireEvent.click(screen.getByRole("button",{name:"下一页"}));
  await screen.findByText("deleteBrand(List<Long>)");
  fireEvent.click(screen.getByRole("button",{name:"上一页"}));
  await waitFor(()=>expect(screen.queryByText("deleteBrand(List<Long>)")).toBeNull());
});

it("旧结构搜索不翻页也能匹配后页，清空后恢复首页",async ()=>{
  const t=setup();
  pagedGrant(t.grant);
  fireEvent.keyDown(await t.row(a),{key:"F12",ctrlKey:true});
  await screen.findByText("firstPage");
  const input=screen.getByRole("searchbox",{name:"筛选文件结构"});
  fireEvent.change(input,{target:{value:"secondPage"}});
  await screen.findByText("secondPage");
  expect(screen.queryByText("firstPage")).toBeNull();
  fireEvent.change(input,{target:{value:""}});
  await screen.findByText("firstPage");
});
it("后页重载显示父类与准确的方法面包屑，父类列表筛选扫描全文件",async()=>{
  const t=richFixture({windows:true});
  await t.ready();
  const code=document.querySelector('[data-file-line="6"] code')!;
  fireEvent.click(code);
  await screen.findByRole("button",{name:"deleteBrand(List<Long>)"});
  fireEvent.click(screen.getByRole("button",{name:"Brand"}));
  const input=await screen.findByRole("searchbox",{name:"筛选文件结构"});
  fireEvent.change(input,{target:{value:"deleteBrand(Long)"}});
  await screen.findByText("deleteBrand(Long)");
  fireEvent.change(input,{target:{value:"List<Long>"}});
  await waitFor(()=>expect(screen.getByRole("dialog",{name:"文件结构"}).textContent).toContain("deleteBrand(List<Long>)"));
});

it("未选中代码时右键将光标定位到点击处，可对当前符号导航", async () => {
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve(definitions()));
  t.grant.candidates = candidates;
  const code = await t.row(a);
  if (!(code instanceof HTMLElement)) throw new Error("需要 HTML 行");
  const view = EditorView.findFromDOM(code)!;
  vi.spyOn(view, "posAtCoords").mockReturnValue(1);
  // 真正原生工作台在 document 捕获阶段抑制系统右键菜单。
  document.addEventListener("contextmenu", e => e.preventDefault(), { once: true, capture: true });
  fireEvent.contextMenu(code, { button: 2, clientX: 26, clientY: 12 });
  const menu = await screen.findByRole("menu", { name: "选区操作" });
  expect(view.state.selection.main.head).toBe(1);
  expect(menu.querySelector('[data-menu-item="copy"]')).toBeDisabled();
  expect(menu.querySelector('[data-menu-item="all"]')).toBeEnabled();
  fireEvent.click(await screen.findByText("查找引用"));
  await waitFor(() => expect(candidates).toHaveBeenCalledWith("references", a, text(a),
    { ...range.start, character: 1 }));
});

it("右键落在旧选区外时不能引用、剪切或批注旧代码", async () => {
  const t = setup();
  const code = await t.row(a);
  if (!(code instanceof HTMLElement)) throw new Error("需要 HTML 行");
  const view = EditorView.findFromDOM(code)!;
  act(() => view.dispatch({ selection: { anchor: 0, head: 2 } }));
  vi.spyOn(view, "posAtCoords").mockReturnValue(view.state.doc.length);
  fireEvent.contextMenu(code, { button: 2, clientX: 110, clientY: 90 });
  const menu = await screen.findByRole("menu", { name: "选区操作" });
  expect(view.state.selection.main.empty).toBe(true);
  for (const item of ["cut", "copy", "quote", "annotation"]) {
    expect(menu.querySelector('[data-menu-item="' + item + '"]:not(:disabled)')).toBeNull();
  }
});

function contextSelection(code: Element) {
  if (!(code instanceof HTMLElement)) throw new Error("需要 HTML 文本节点");
  const view = EditorView.findFromDOM(code)!;
  act(() => {
    view.focus();
    view.dispatch({ selection: { anchor: 0, head: 2 }, userEvent: "select.pointer" });
  });
  fireEvent.contextMenu(code);
  return view;
}

it.each([
  ["转到定义", "definition"],
  ["转到实现", "implementation"],
  ["查找引用", "references"],
  ["转到类型定义", "typeDefinition"],
])("选区右键 %s 复用授权导航和原始选区", async (label, operation) => {
  const t = setup();
  const candidates = vi.fn(() => Promise.resolve(definitions()));
  t.grant.candidates = candidates;
  const view = contextSelection(await t.row(a));
  expect(view.state.sliceDoc(0, 2)).toBe("go");
  const menu = await screen.findByRole("menu", { name: "选区操作" });
  const commands = Array.from(menu.querySelectorAll("[data-menu-item],[role=separator]"),
    item => item.getAttribute("data-menu-item") ?? "|");
  const from = commands.indexOf("definition");
  expect(commands.slice(from - 1, from + 4)).toEqual([
    "|", "definition", "implementation", "references", "type-definition",
  ]);
  expect(commands).not.toContain("inlineEdit");
  fireEvent.click(await screen.findByText(label));
  if (operation === "definition") {
    await t.row(b);
  } else {
    await waitFor(() => expect(candidates).toHaveBeenCalledWith(operation, a, text(a), range.start));
  }
});

it("选区右键撤权后不再导航，下一次菜单隐藏不可用命令", async () => {
  const t = setup();
  const view = contextSelection(await t.row(a));
  const go = await screen.findByText("转到定义");
  t.revoke();
  fireEvent.click(go);
  expect(t.resolve).not.toHaveBeenCalled();
  contextSelection(view.contentDOM);
  await screen.findByText("复制");
  expect(screen.queryByText("转到定义")).toBeNull();
  expect(screen.queryByText("查找引用")).toBeNull();
});

it("Mapper Ctrl 提示只描述可查声明，不消费导航票据，松开、滚动和点击会清除", async () => {
  const t = await mapperGutter(mapperXml);
  const { contentDOM, scrollDOM } = t.view;
  const from = t.view.state.doc.line(2).from + xmlSpan.start.character;
  const pos = vi.spyOn(t.view, "posAtCoords").mockReturnValue(from + 2);
  vi.spyOn(t.view, "coordsAtPos").mockReturnValue({ left: 10, right: 10, top: 0, bottom: 22 });
  const move = (ctrlKey: boolean) => fireEvent.mouseMove(contentDOM, { clientX: 12, clientY: 10, ctrlKey });
  const link = () => contentDOM.querySelector(".aaw-mapper-link");
  move(false);
  expect(link()).toBeNull();
  fireEvent.keyDown(document, { key: "Control", ctrlKey: true });
  expect(link()?.textContent).toBe("selectUserById");
  expect(link()?.closest("[title]")).toBeNull();
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseLeave(contentDOM);
  expect(link()).toBeNull();
  move(true);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("查找 Java 声明");
  fireEvent.keyUp(document, { key: "Control" });
  expect(link()).toBeNull();
  expect(screen.queryByRole("tooltip")).toBeNull();
  move(true);
  expect(link()).not.toBeNull();
  fireEvent.scroll(scrollDOM);
  expect(link()).toBeNull();
  move(true);
  fireEvent.mouseDown(contentDOM, { ctrlKey: true });
  expect(link()).toBeNull();
  pos.mockReturnValue(from - 1);
  move(true);
  expect(link()).toBeNull();
  pos.mockReturnValue(from + 2);
  move(true);
  fireEvent.keyDown(document, { key: "Escape", ctrlKey: true });
  expect(link()).toBeNull();
  move(true);
  expect(link()).not.toBeNull();
  t.revoke();
  move(true);
  expect(link()).toBeNull();
  expect(t.resolveOrList).not.toHaveBeenCalled();
  expect(t.mapperOrigins).toHaveBeenCalledOnce();
});

it("Mapper 类型通过独立悬停读签名，保留推断、歧义和取消，空声明页不影响", async () => {
  const source = '<mapper namespace="demo.Mapper">\n<resultMap type="SysUser" id="row"/>\n</mapper>';
  const row = {
    name: "SysUser", kind: "class", path: mapperXml, line: 2, epoch: 4, exact: false,
    summary: "public class SysUser extends BaseEntity\ndemo.SysUser",
    range: { start: { line: 1, character: 17 }, end: { line: 1, character: 24 } },
  };
  let rows = [row];
  let late: (() => void) | undefined;
  let defer = false;
  const editorCall = vi.fn(async (input: Record<string, unknown>) => {
    if (input.op !== "mapperHover") return;
    if (defer) await new Promise<void>(resolve => { late = resolve; });
    return { epoch: 4, complete: false, items: rows };
  });
  const origins = vi.fn((view: string) => Promise.resolve({ view, epoch: 4, items: [], complete: true }));
  const t = setup({ mapperOrigins: origins, inspectCode: vi.fn(), cancelView: vi.fn(),
    resolveOrList: vi.fn(), editorCall: editorCall as Grant["editorCall"] }, () => source, mapperXml);
  const view = await mapperView('<resultMap type="SysUser" id="row"/>');
  const hoverInstalled = trackMapperHover(view);
  mapperViewport(view);
  await hoverInstalled();
  expect(origins).toHaveBeenCalled();
  vi.spyOn(view, "posAtCoords").mockReturnValue(view.state.doc.line(2).from + 19);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 10, right: 10, top: 0, bottom: 22 });
  const move = () => fireEvent.mouseMove(view.contentDOM, { clientX: 12, clientY: 10, ctrlKey: true });
  const clear = () => fireEvent.keyUp(document, { key: "Control" });
  const link = () => view.contentDOM.querySelector(".aaw-mapper-link");
  move();
  await waitFor(() => expect(link()?.textContent).toBe("SysUser"));
  expect(screen.queryByRole("tooltip")).toBeNull();
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent("推断");
  expect(tooltip).toHaveTextContent("public class SysUser extends BaseEntity");
  expect(tooltip).toHaveTextContent("demo.SysUser");
  const pressed = link()!;
  fireEvent.mouseDown(pressed, { ctrlKey: true, clientX: 12, clientY: 10, button: 0 });
  expect(link()).toBe(pressed);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.mouseLeave(view.contentDOM);
  expect(link()).toBeNull();
  expect(t.grant.resolveOrList).not.toHaveBeenCalled();
  clear();
  expect(screen.queryByRole("tooltip")).toBeNull();
  rows = [row, { ...row, summary: "other.SysUser" }];
  move();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("多个");
  expect(screen.getByRole("tooltip")).not.toHaveTextContent("demo.SysUser");
  clear();
  defer = true;
  move();
  await waitFor(() => expect(late).toBeDefined());
  clear();
  late!();
  await act(async () => { await Promise.resolve(); });
  expect(editorCall).toHaveBeenCalledWith(expect.objectContaining({ op: "editorCancel" }));
  expect(link()).toBeNull();
  expect(t.resolve).not.toHaveBeenCalled();
});
it.each(["Escape", "关闭", "外部点击"])("导航候选退出时保留输入焦点归属 · %s", async (mode) => {
  const t = setup({ resolveOrList: () => Promise.resolve(definitions()) });
  const code = (await t.row(a)).closest<HTMLElement>(".cm-content")!;
  code.focus();
  await t.jump(a);
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  const outside = code.closest("aside")!;
  if (mode === "外部点击") {
    outside.focus();
    fireEvent.pointerDown(outside);
  } else if (mode === "关闭") {
    fireEvent.click(screen.getByLabelText("关闭选择定义"));
  } else {
    fireEvent.keyDown(modal, { key: "Escape" });
  }
  expect(modal).not.toBeInTheDocument();
  expect(mode === "外部点击" ? outside : code).toHaveFocus();
  expect(t.panel().tabs).toHaveLength(1);
  expect(trailFor(t.grant).current).toBeUndefined();
});

it("候选单击只选中，展开仅预览所选文件，收起与退出不产生跳转", async () => {
  const page = definitions();
  page.items.push(...definitions(c, "otherImpl").items);
  const t = setup({ resolveOrList: () => Promise.resolve(page) });
  await t.jump(a);
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  const read = vi.fn<NonNullable<Grant["previewCandidate"]>>((path, epoch) =>
    Promise.resolve({ text: text(path), first: 0, column: 0, epoch }));
  t.grant.previewCandidate = read;
  const raw = vi.spyOn(t.docs, "textWindow");
  const other = screen.getByText("otherImpl").closest("button")!;
  fireEvent.click(other);
  await act(async () => { await Promise.resolve(); });
  expect(other).toHaveFocus();
  expect(read).not.toHaveBeenCalled();
  const toggle = screen.getByLabelText("预览候选位置");
  toggle.focus();
  fireEvent.click(toggle);
  await waitFor(() => expect(modal.querySelector("mark")).toHaveTextContent("go"));
  expect(other).toHaveFocus();
  expect(read.mock.calls.map(([path]) => path)).toEqual([c]);
  expect(read).toHaveBeenCalledWith(c, 7, range.start);
  expect(raw).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("预览候选位置"));
  expect(modal.querySelector("mark")).toBeNull();
  fireEvent.keyDown(other, { key: "Escape" });
  expect(t.panel().tabs.at(-1)?.data?.path).toBe(a);
  expect(trailFor(t.grant).current).toBeUndefined();
});

it("同文件候选只显示一次路径，旧预览晚到不能覆盖当前选择", async () => {
  const page = definitions();
  page.items.push(...definitions(b, "sameFile").items, ...definitions(c, "lastFile").items);
  const t = setup({ resolveOrList: () => Promise.resolve(page) });
  await t.jump(a);
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  expect(modal.querySelectorAll('[role="group"]')).toHaveLength(2);

  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  const read = vi.fn<NonNullable<Grant["previewCandidate"]>>(async (path, epoch) => {
    if (path === b) await paused;
    return { text: text(path), first: 0, column: 0, epoch };
  });
  t.grant.previewCandidate = read;
  fireEvent.click(screen.getByLabelText("预览候选位置"));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText("lastFile"));
  await waitFor(() => expect(screen.getByLabelText("代码预览")).toHaveTextContent(text(c)));
  await act(async () => { release(); await paused; });
  expect(screen.getByLabelText("代码预览")).toHaveTextContent(text(c));
  expect(read.mock.calls.map(([path]) => path)).toEqual([b, c]);
});

it.each(["version", "offset", "epoch"])("候选预览拒绝错位或失效的 %s", async fault => {
  const page = definitions();
  const t = setup({ resolveOrList: () => Promise.resolve(page) });
  await t.jump(a);
  await screen.findByRole("dialog", { name: "选择定义" });
  if (fault === "epoch") page.items[0]!.epoch = 8;
  const read = vi.fn<NonNullable<Grant["previewCandidate"]>>(() =>
    Promise.resolve({ text: "go()", first: fault === "offset" ? 1 : 0, column: 0, epoch: fault === "version" ? 8 : 7 }));
  t.grant.previewCandidate = read;
  fireEvent.click(screen.getByLabelText("预览候选位置"));
  await screen.findByText("无法安全预览该位置");
  expect(read).toHaveBeenCalledTimes(fault === "epoch" ? 0 : 1);
  expect(screen.queryByLabelText("代码预览")).toBeNull();
  expect(t.panel().tabs.at(-1)?.data?.path).toBe(a);
});

it("深处长行与跨 10 行范围只裁剪预览，保留原位置与焦点", async () => {
  const page = definitions();
  const start = { line: 30000, character: 300002 };
  page.items[0]!.range = { start, end: { line: 30030, character: 1 } };
  page.items[0]!.line = 30001;
  const t = setup({ resolveOrList: () => Promise.resolve(page) });
  await t.jump(a);
  const modal = await screen.findByRole("dialog", { name: "选择定义" });
  const read = vi.fn<NonNullable<Grant["previewCandidate"]>>(() =>
    Promise.resolve({ text: "before\n".repeat(10) + "x".repeat(160) + "目标()\n" + "after\n".repeat(9) + "last",
      first: 29990, column: 160, epoch: 7 }));
  t.grant.previewCandidate = read;
  fireEvent.click(screen.getByLabelText("预览候选位置"));
  await waitFor(() => expect(modal.querySelector("mark")).toHaveTextContent("目标()"));
  expect(read).toHaveBeenCalledExactlyOnceWith(b, 7, start);
  expect(modal.querySelectorAll("code mark")).toHaveLength(11);
  expect(t.panel().tabs.at(-1)?.data?.path).toBe(a);
});
