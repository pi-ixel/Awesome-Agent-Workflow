import { Context } from "cordis";
import { installDesktopFoundation } from "../../../src/bootstrap/foundation.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import * as workbenchPlugin from "../../../src/plugins/workbench/index.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { indentUnit } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { createRightPanelStore } from "../../../src/plugins/workbench/layout/rightPanelStore.ts";
import { documentTab } from "../../../src/plugins/documents/ui/documentTabs.tsx";
import { historyTabs } from "../../../src/plugins/documents/ui/historyTabs.ts";
import { afterEach, expect, it, vi } from "vitest";
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
import { createMarkdownEditor } from "../../../src/plugins/documents/editor/editor.ts";
import { docMode, markDocParameters } from "../../../src/plugins/documents/ui/javaDocs.ts";
import { SourceEditor } from "../../../src/plugins/documents/ui/SourceEditor.tsx";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";

vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));
const project = "D:/work";
const path = project + "/Hello.java";
const base = "\uFEFFclass Hello {\r\n}\r\n";
afterEach(() => {
  vi.restoreAllMocks();
});
it("无聊天会话时 Java 可输入，保存保留 BOM 和换行，整批修改只撤销一次", async () => {
  const saveText = vi.fn().mockResolvedValue(undefined);
  const documents = createTestDocuments({
    ...documentFileHost,
    ...{ saveText },
    preview: () =>
      Promise.resolve({
        kind: "text",
        content: base,
        mime: "text/plain",
        bytes: base.length,
      }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
    saveMarkdown: vi.fn(),
  });
  const { unmount } = render(
    <FilePreview
      documents={documents}
      path={path}
      project={project}
      onOpen={() => {}}
    />,
  );
  const content = await screen.findByRole("textbox", { name: "文件源码" });
  const view = EditorView.findFromDOM(content)!;
  expect(view.state.facet(EditorView.editable)).toBe(true);
  expect(content.querySelector('[data-file-line="1"] code')?.textContent).toBe(
    "class Hello {",
  );
  act(() => view.dispatch({ changes: { from: 6, to: 11, insert: "World" } }));
  const doc = documents.editor.snapshot(path)!;
  expect(doc.text).toBe("class World {\n}\n");
  fireEvent.keyDown(content, { key: "s", code: "KeyS", ctrlKey: true });
  await waitFor(() =>
    expect(saveText).toHaveBeenCalledWith(
      project,
      path,
      base,
      "\uFEFFclass World {\r\n}\r\n",
    ),
  );
  const saved = documents.editor.snapshot(path)!;
  expect(saved.savedVersion).toBe(doc.bufferVersion);
  act(() => {
    expect(
      documents.editor.applyEdits(
        saved,
        [
          { from: 0, to: 0, insert: "public " },
          { from: 6, to: 11, insert: "Again" },
        ],
        "fix",
      ),
    ).toBe(true);
  });
  expect(view.state.doc.toString()).toBe("public class Again {\n}\n");
  act(() => {
    expect(undo(view)).toBe(true);
  });
  expect(view.state.doc.toString()).toBe(doc.text);
  unmount();
  documents.dispose();
});
it.each(["file", "files", "directory"])("%s 跨标签和保存回执保留撤销重做，关闭、外部修改和同名重开不串历史", async (kind) => {
  const editor = createMarkdownEditor({
    saveText: vi.fn().mockResolvedValue(undefined),
    saveMarkdown: vi.fn(),
  });
  const panels = createRightPanelStore(sessionStorage, {
    pending: () => false,
    confirm: () => Promise.resolve(true),
    guard: () => true,
    isActive: () => true,
    register: () => () => {},
    run: (action) => action(),
  });
  const tabs = historyTabs(editor, panels.snapshot);
  const stop = tabs.attach();
  const tab = kind === "files"
    ? { kind, id: kind }
    : kind === "directory" ? documentTab(project, true) : documentTab(path, false);
  const other = documentTab(project + "/other.vue", false);
  const open = (text: string) => {
    panels.store.getState().openTab(project, tab);
    const release = editor.retain(path, project);
    editor.receive(path, text);
    const ui = render(
      <SourceEditor
        editor={editor}
        contextTab={tab.id}
        ownerProject={project}
        path={path}
        wrap
        onReady={vi.fn()}
        onTools={vi.fn()}
        markerWidth={0}
      />,
    );
    const view = EditorView.findFromDOM(screen.getByLabelText("文件源码"))!;
    return {
      view,
      leave() {
        panels.store.getState().openTab(project, other);
        ui.unmount();
        release();
      },
    };
  };
  try {
    let current = open("hello");
    act(() => current.view.dispatch({ changes: { from: 0, insert: "\n" } }));
    current.leave();
    current = open("hello");
    act(() => {
      expect(undo(current.view)).toBe(true);
    });
    expect(editor.snapshot(path)?.text).toBe("hello");
    current.leave();
    current = open("hello");
    act(() => {
      expect(redo(current.view)).toBe(true);
    });
    current.leave();
    expect(await editor.save(path)).toBe(true);
    current = open("\nhello");
    act(() => {
      expect(undo(current.view)).toBe(true);
    });
    expect(editor.snapshot(path)?.text).toBe("hello");
    act(() => {
      expect(redo(current.view)).toBe(true);
    });
    current.leave();
    current = open("changed");
    expect(undo(current.view)).toBe(false);
    act(() => current.view.dispatch({ changes: { from: 0, insert: "!" } }));
    current.leave();
    await editor.save(path);
    panels.store.getState().closeTab(project, tab.id);
    expect(editor.snapshot(path)).toBeUndefined();
    current = open("!changed");
    expect(undo(current.view)).toBe(false);
    act(() => current.view.dispatch({ changes: { from: 0, insert: "!" } }));
    await act(async () => {
      await editor.save(path);
    });
    tabs.close(project);
    current.leave();
    expect(editor.snapshot(path)).toBeUndefined();
  } finally {
    stop();
    panels.dispose();
    editor.dispose();
  }
});
function treePreview(save = false, initial = "hello") {
  let disk = Promise.resolve(initial);
  const documents = createTestDocuments({
    ...documentFileHost,
    ...(save ? { saveText: vi.fn().mockResolvedValue(undefined) } : {}),
    preview: (file) => (file === path ? disk : Promise.resolve("other")).then((content) => ({
      kind: "text" as const,
      content,
      mime: "text/plain",
      bytes: content.length,
    })),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
  });
  const panels = createRightPanelStore(sessionStorage, {
    pending: () => false,
    confirm: () => Promise.resolve(true),
    guard: () => true,
    isActive: () => true,
    register: () => () => {},
    run: (action) => action(),
  });
  const stop = historyTabs(documents.editor, panels.snapshot).attach();
  const tree = { id: "files", kind: "files" };
  const preview = (file: string) => (
    <FilePreview
      key={file}
      project={project}
      contextTab={tree.id}
      documents={documents}
      path={file}
      onOpen={() => {}}
    />
  );
  const view = async () => EditorView.findFromDOM(await screen.findByLabelText("文件源码"))!;
  panels.store.getState().openTab(project, tree);
  const ui = render(preview(path));
  return {
    ui, preview, view, documents, panels, tree,
    read: (next: Promise<string>) => { disk = next; },
    close: () => {
      ui.unmount();
      stop();
      panels.dispose();
      documents.dispose();
    },
  };
}

it("普通 Java 文件打开、输入和重绘无需编码整份正文", async () => {
  const source = "// source line.\n".repeat(4096);
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  const allocations = (text: string) =>
    encode.mock.results.flatMap((result, i) =>
      result.type === "return" && encode.mock.calls[i]?.[0] === text
        ? [result.value.byteLength]
        : [],
    );
  const { ui, preview, view, documents, close } = treePreview(false, source);
  try {
    const editor = await view();
    expect(editor.state.doc.toString()).toBe(source);
    const opening = allocations(source);
    encode.mockClear();
    const insert = "// 中文";
    act(() => editor.dispatch({ changes: { from: source.length, insert } }));
    const edited = source + insert;
    expect(documents.editor.snapshot(path)?.text).toBe(edited);
    const input = allocations(edited);
    encode.mockClear();
    ui.rerender(preview(path));
    expect(await view()).toBe(editor);
    expect(editor.state.doc.toString()).toBe(edited);
    const repaint = allocations(edited);
    expect({ opening, input, repaint }).toEqual({ opening: [], input: [], repaint: [] });
  } finally {
    close();
  }
});

it("文件树预览切换文件后 Ctrl+Z 恢复当前草稿，关闭树后不复用撤销记录", async () => {
  const { ui, preview, view, panels, tree, read, close } = treePreview();
  try {
    const original = await view();
    act(() => original.dispatch({ changes: { from: 2, insert: "Z" } }));
    ui.rerender(preview(project + "/Other.java"));
    expect((await view()).state.doc.toString()).toBe("other");
    let resume!: () => void;
    read(new Promise<string>((resolve) => { resume = () => resolve("hello"); }));
    ui.rerender(preview(path));
    const back = EditorView.findFromDOM(screen.getByLabelText("文件源码"))!;
    expect(back.state.doc.toString()).toBe("heZllo");
    act(() => back.focus());
    fireEvent.keyDown(back.contentDOM, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(back.state.doc.toString()).toBe("hello");
    expect(back.dom.isConnected).toBe(true);
    act(resume);
    ui.rerender(preview(project + "/Other.java"));
    await view();
    panels.store.getState().closeTab(project, tree.id);
    panels.store.getState().openTab(project, tree);
    ui.rerender(preview(path));
    expect(redo(await view())).toBe(false);
  } finally {
    close();
  }
});

it.each(["相同", "替换", "删除"])("文件树回访保存过的文件先核对磁盘版本再恢复撤销 (%s)", async (state) => {
  const { ui, preview, view, documents, read, close } = treePreview(true);
  try {
    const original = await view();
    act(() => original.dispatch({ changes: { from: 2, insert: "Z" } }));
    await act(async () => { expect(await documents.editor.save(path)).toBe(true); });
    ui.rerender(preview(project + "/Other.java"));
    await view();
    let finish!: () => void;
    read(new Promise<string>((resolve, reject) => {
      finish = () => state === "删除" ? reject(Error("ENOENT")) : resolve(state === "相同" ? "heZllo" : "changed");
    }));
    ui.rerender(preview(path));
    expect(screen.queryByLabelText("文件源码")).toBeNull();
    act(finish);
    if (state === "删除") {
      await screen.findByRole("alert");
      expect(screen.queryByLabelText("文件源码")).toBeNull();
      return;
    }
    const back = await view();
    expect(back.state.doc.toString()).toBe(state === "相同" ? "heZllo" : "changed");
    act(() => { expect(undo(back)).toBe(state === "相同"); });
    expect(back.state.doc.toString()).toBe(state === "相同" ? "hello" : "changed");
  } finally {
    close();
  }
});

it("独立预览由外部持有文件时，切回相同项目仍能撤销首行插入", async () => {
  const documents = createTestDocuments({
    ...documentFileHost,
    preview: () => Promise.resolve({
      kind: "text",
      content: base,
      mime: "text/plain",
      bytes: base.length,
    }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
  });
  const release = documents.editor.retain(path, project);
  const open = async () => {
    const ui = render(
      <FilePreview
        documents={documents}
        path={path}
        project={project}
        onOpen={() => {}}
      />,
    );
    const content = await screen.findByRole("textbox", { name: "文件源码" });
    return { view: EditorView.findFromDOM(content)!, unmount: ui.unmount };
  };
  try {
    const first = await open();
    act(() => first.view.dispatch({ changes: { from: 0, insert: "\n" } }));
    first.unmount();
    const next = await open();
    expect(next.view.state.doc.toString()).toBe("\nclass Hello {\n}\n");
    act(() => {
      expect(undo(next.view)).toBe(true);
    });
    expect(next.view.state.doc.toString()).toBe("class Hello {\n}\n");
    next.unmount();
  } finally {
    release();
    documents.dispose();
  }
});
it.each(["project", "tab", "detached"] as const)(
  "父子项目共用文件时，历史只属于原项目，关闭后立即失效 (%s)",
  async (mode) => {
    const editor = createMarkdownEditor({
      saveText: vi.fn().mockResolvedValue(undefined),
      saveMarkdown: vi.fn(),
    });
    const panels = createRightPanelStore(sessionStorage, {
      pending: () => false,
      confirm: () => Promise.resolve(true),
      guard: () => true,
      isActive: () => true,
      register: () => () => {},
      run: (action) => action(),
    });
    const child = project + "/child";
    const file = child + "/user.js";
    const tab = documentTab(file, false);
    const tabs = historyTabs(editor, panels.snapshot);
    const stop = mode === "detached" ? undefined : tabs.attach();
    const keep = editor.retain(file, child);
    const original = editor.retain(file, project);
    if (stop) {
      panels.store.getState().openTab(child, tab);
      panels.store.getState().openTab(project, tab);
    }
    editor.receive(file, "private:hello");
    const onReady = vi.fn();
    const onTools = vi.fn();
    const renderSource = (ownerProject: string) => (
      <SourceEditor
        editor={editor}
        ownerProject={ownerProject}
        path={file}
        wrap
        onReady={onReady}
        onTools={onTools}
        markerWidth={0}
      />
    );
    const ui = render(renderSource(project));
    const view = () =>
      EditorView.findFromDOM(screen.getByLabelText("文件源码"))!;
    try {
      act(() => view().dispatch({ changes: { from: 0, to: 8 } }));
      await act(async () => {
        expect(await editor.save(file)).toBe(true);
      });
      ui.rerender(renderSource(child));
      expect(undo(view())).toBe(false);
      expect(view().state.doc.toString()).toBe("hello");
      ui.rerender(renderSource(project));
      act(() => {
        expect(undo(view())).toBe(true);
      });
      expect(view().state.doc.toString()).toBe("private:hello");
      act(() => {
        expect(redo(view())).toBe(true);
      });
      ui.rerender(renderSource(child));
      if (mode === "tab") panels.store.getState().closeTab(project, tab.id);
      else {
        if (stop) tabs.close(project);
        editor.releaseProject(project);
      }
      original();
      expect(undo(view())).toBe(false);
      if (stop) panels.store.getState().openTab(project, tab);
      const reopen = editor.retain(file, project);
      ui.rerender(renderSource(project));
      expect(undo(view())).toBe(false);
      expect(view().state.doc.toString()).toBe("hello");
      reopen();
    } finally {
      ui.unmount();
      original();
      keep();
      stop?.();
      panels.dispose();
      editor.dispose();
    }
  },
);
it("校验旧快照、重开同名文件、重叠编辑和 UTF-16 边界", () => {
  const editor = createMarkdownEditor({ saveMarkdown: vi.fn() });
  const onChange = vi.fn();
  const stop = editor.subscribeDraft(onChange);
  const release = editor.retain(path, project);
  editor.receive(path, "😸abcd");
  const doc = editor.snapshot(path)!;
  const replace = (from: number, to: number) => ({ from, to, insert: "1" });
  expect(editor.applyEdits(doc, [replace(1, 2)], "fix")).toBe(false);
  expect(editor.applyEdits(doc, [replace(2, 4), replace(3, 5)], "fix")).toBe(
    false,
  );
  expect(editor.snapshot(path)).toBe(doc);
  release();
  expect(onChange).toHaveBeenLastCalledWith(path, undefined);
  editor.retain(path, project);
  editor.receive(path, doc.base);
  expect(editor.applyEdits(doc, [replace(0, 2)], "fix")).toBe(false);
  const reopened = editor.snapshot(path)!;
  expect(editor.applyEdits(reopened, [replace(0, 2)], "fix")).toBe(true);
  expect(editor.applyEdits(reopened, [replace(2, 3)], "fix")).toBe(false);
  stop();
  editor.dispose();
});
it("保存期间再次保存，写回不同版本且使用成功回执推进的基线", async () => {
  let resolve!: () => void;
  const saveText = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((ok) => {
          resolve = ok;
        }),
    )
    .mockResolvedValue(undefined);
  const editor = createMarkdownEditor({ saveText, saveMarkdown: vi.fn() });
  editor.retain(path, project);
  editor.receive(path, "a");
  editor.edit(path, "b");
  const one = editor.save(path);
  editor.edit(path, "c");
  const two = editor.save(path);
  expect(saveText).toHaveBeenCalledTimes(1);
  resolve();
  await Promise.all([one, two]);
  expect(saveText.mock.calls).toEqual([
    [project, path, "a", "b"],
    [project, path, "b", "c"],
  ]);
  expect(editor.unsaved()).toHaveLength(0);
  editor.dispose();
});

it("局部文本编辑保留不同行结束符与 UTF-8 BOM", async () => {
  const saveText = vi.fn().mockResolvedValue(undefined);
  const editor = createMarkdownEditor({ saveText, saveMarkdown: vi.fn() });
  editor.retain(path, project);
  editor.receive(path, "\uFEFF一\n二\r\n三\n");
  editor.edit(path, "一\n二二\n三\n");
  expect(await editor.save(path)).toBe(true);
  expect(saveText.mock.calls[0]?.[3]).toBe("\uFEFF一\n二二\r\n三\n");
  editor.dispose();
});

it("工作台保存键改绑、注销旧键、输入法和按类型换行与实际编辑器共用偏好", async () => {
  const ctx = new Context();
  const saveText = vi.fn().mockResolvedValue(undefined);
  const documents = createTestDocuments({
    ...documentFileHost,
    ...{ saveText },
    preview: () =>
      Promise.resolve({
        kind: "text",
        content: base,
        mime: "text/plain",
        bytes: base.length,
      }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
    saveMarkdown: vi.fn(),
  });
  try {
    await installDesktopFoundation(ctx);
    await ctx.plugin(workbenchPlugin, {
      appearanceRoot: document.documentElement,
    });
    await workbenchPlugin.installWorkbench(ctx);
    const wb = ctx.workbench;
    wb.editorPreferences!.update({ autoSave: false, tabSize: 2 });
    wb.shortcuts!.enable(
      "editor.save",
      "editor.undo",
      "editor.toggleComment",
      "editor.goToLine",
      "editor.find",
      "editor.replace",
    );
    wb.shortcuts!.update("editor.save", ["F8"]);
    const ui = render(
      <WorkbenchContext.Provider value={wb}>
        <FilePreview
          documents={documents}
          path={path}
          project={project}
          onOpen={() => {}}
        />
      </WorkbenchContext.Provider>,
    );
    try {
      const content = await screen.findByRole("textbox", { name: "文件源码" });
      const view = EditorView.findFromDOM(content)!;
      expect(view.state.tabSize).toBe(2);
      act(() => wb.editorPreferences!.setSoftWrap("java", false));
      expect(content).not.toHaveClass("cm-lineWrapping");
      act(() =>
        view.dispatch({ changes: { from: 6, to: 11, insert: "World" } }),
      );
      fireEvent.keyDown(content, { key: "s", code: "KeyS", ctrlKey: true });
      fireEvent.keyDown(content, { key: "F8", isComposing: true });
      fireEvent.blur(window);
      expect(saveText).not.toHaveBeenCalled();
      fireEvent.keyDown(content, { key: "F8" });
      await waitFor(() => expect(saveText).toHaveBeenCalledTimes(1));
      fireEvent.keyDown(content, { key: "/", code: "Slash", ctrlKey: true });
      expect(view.state.doc.toString()).toContain("// class World");
      fireEvent.keyDown(content, { key: "z", code: "KeyZ", ctrlKey: true });
      expect(view.state.doc.toString()).toBe("class World {\n}\n");
      act(() =>
        wb.editorPreferences!.update({ autoSave: true, autoSaveDelayMs: 100 }),
      );
      fireEvent.compositionStart(content);
      act(() =>
        view.dispatch({ changes: { from: 6, to: 11, insert: "Again" } }),
      );
      fireEvent.blur(window);
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));
      expect(saveText).toHaveBeenCalledTimes(1);
      // 即使最后一次输入的内容和候选一致，也要重新启动自动保存。
      fireEvent.compositionEnd(content);
      await waitFor(() => expect(saveText).toHaveBeenCalledTimes(2));
      act(() =>
        view.dispatch({ changes: { from: 6, to: 11, insert: "Final" } }),
      );
      const exit = vi.fn();
      act(() => { documents.editor.guard(exit, project, [path]); });
      fireEvent.blur(window);
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));
      expect(saveText).toHaveBeenCalledTimes(2);
      expect(documents.editor.unsaved(project).map(d=>d.path)).toContain(path);
      await act(() => documents.editor.settle("cancel"));
      expect(exit).not.toHaveBeenCalled();
      expect(view.state.doc.toString()).toContain("Final");
      act(() => wb.editorPreferences!.update({ autoSave: false }));
      fireEvent.blur(window);
      expect(saveText).toHaveBeenCalledTimes(2);
      fireEvent.keyDown(content, { key: "g", code: "KeyG", ctrlKey: true });
      expect(view.dom.querySelector("input[name=line]")).toBeTruthy();
    } finally {
      ui.unmount();
    }
  } finally {
    documents.dispose();
    await ctx.fiber.dispose();
    window.localStorage.removeItem(desktopSettingsKey);
  }
});

it("普通源码在旧宿主无写权限时保留草稿且不降级走 Markdown 写入", async () => {
  const saveMarkdown = vi.fn();
  const editor = createMarkdownEditor({ saveMarkdown });
  editor.retain(path, project);
  editor.receive(path, "旧");
  editor.edit(path, "草稿");
  expect(await editor.save(path)).toBe(false);
  expect(saveMarkdown).not.toHaveBeenCalled();
  expect(editor.snapshot(path)).toMatchObject({
    text: "草稿",
    base: "旧",
  });
  expect(editor.snapshot(path)?.error).toContain("未授权");
  editor.dispose();
});

it("追溯列展开和收起后重新测量换行，保留视图且相同宽度不反复测量", async () => {
  const editor = createMarkdownEditor(documentFileHost);
  editor.receive(path, "long line ".repeat(32) + "\nsecond");
  const onReady = vi.fn();
  const onTools = vi.fn();
  const show = (markerWidth: number | string) => (
    <SourceEditor
      editor={editor}
      path={path}
      wrap
      onReady={onReady}
      onTools={onTools}
      markerWidth={markerWidth}
      gutterLane={(i) => <span>{i === 0 ? "Ming" : "Lee"}</span>}
    />
  );
  const ui = render(show(22));
  try {
    const marker = await screen.findByText("Ming");
    const column = marker.closest<HTMLElement>(".aaw-source-markers")!;
    expect(getComputedStyle(column).width).toBe("22px");
    const view = EditorView.findFromDOM(screen.getByLabelText("文件源码"))!;
    const request = vi.spyOn(view, "requestMeasure");
    ui.rerender(show("calc(min(10rem, 30cqw) + 22px)"));
    expect(getComputedStyle(column).width).toContain("30cqw");
    expect(request).toHaveBeenCalled();
    request.mockClear();
    ui.rerender(show("calc(min(10rem, 30cqw) + 22px)"));
    expect(request).not.toHaveBeenCalled();
    ui.rerender(show(22));
    expect(getComputedStyle(column).width).toBe("22px");
    expect(request).toHaveBeenCalled();
    expect(onReady).toHaveBeenCalledTimes(1);
  } finally {
    ui.unmount();
    editor.dispose();
  }
});

it("首次交付导航视图时已应用源码扩展和折行偏好，切换偏好保留选区及撤销", () => {
  const editor = createMarkdownEditor(documentFileHost);
  editor.receive(path, "class Hello {}");
  const ready = vi.fn((view: EditorView | null) => view && ({
    view, label: view.contentDOM.getAttribute("aria-label"),
    wrap: view.contentDOM.classList.contains("cm-lineWrapping"),
  }));
  const tools = vi.fn();
  const extension = EditorView.contentAttributes.of({ "aria-label": "当前源码" });
  const show = (wrap: boolean) => (
    <SourceEditor editor={editor} path={path} wrap={wrap} extensions={extension}
      onReady={ready} onTools={tools} markerWidth={0} />
  );
  const ui = render(show(false));
  try {
    const first = ready.mock.results[0]!.value as { view: EditorView; label: string | null; wrap: boolean };
    expect(first.label).toBe("当前源码");
    expect(first.wrap).toBe(false);
    const view = first.view;
    act(() => view.dispatch({ changes: { from: 6, to: 11, insert: "World" }, selection: { anchor: 6, head: 11 } }));
    ui.rerender(show(true));
    expect(ready).toHaveBeenCalledTimes(1);
    expect(view.contentDOM.classList.contains("cm-lineWrapping")).toBe(true);
    expect(view.state.sliceDoc(6, 11)).toBe("World");
    expect(view.state.selection.main.from).toBe(6);
    expect(view.state.selection.main.to).toBe(11);
    act(() => { expect(undo(view)).toBe(true); });
    expect(view.state.doc.toString()).toBe("class Hello {}");
  } finally {
    ui.unmount();
    editor.dispose();
  }
});

it.each([["3", 0], ["6", 1]] as const)(
  "首次导航按文件推断缩进，仅在异步规则改变时重配视图 (indent_size=%s)",
  async (size, expectedUpdates) => {
    const editor = createMarkdownEditor(documentFileHost);
    editor.receive(path, "class Hello {\n   int x;\n}");
    const rules = vi.fn(() => Promise.resolve({ indent_size: size, tab_width: "4" }));
    const ready = vi.fn((view: EditorView | null) => view && ({
      indent: view.state.facet(indentUnit), tabSize: view.state.tabSize,
    }));
    const reconfigured = vi.fn();
    const observer = EditorView.updateListener.of(update => {
      if (update.transactions.some(tr => tr.reconfigured)) reconfigured();
    });
    const ui = render(
      <SourceEditor editor={{ ...editor, indentOptions: rules }} path={path} wrap={false}
        extensions={observer} onReady={ready} onTools={vi.fn()} markerWidth={0} />,
    );
    try {
      await act(async () => { await rules.mock.results[0]!.value; });
      expect(rules).toHaveBeenCalledWith(path);
      expect(ready.mock.results[0]!.value).toEqual({ indent: "   ", tabSize: 4 });
      expect(reconfigured).toHaveBeenCalledTimes(expectedUpdates);
      const view = EditorView.findFromDOM(screen.getByLabelText("文件源码"))!;
      expect(view.state.facet(indentUnit)).toBe(" ".repeat(Number(size)));
      expect(ready).toHaveBeenCalledTimes(1);
    } finally {
      ui.unmount();
      editor.dispose();
    }
  },
);
it("只标记参数名，保留泛型、无说明、制表符和 Unicode 的源码坐标", () => {
  for (const [comment, names] of [
    ["/** @param <T>*/", ["<T>"]],
    ["/**\n * 😀 说明 @param notATag\n * @param\t用户ID 编号\n * @param $name\n */", ["用户ID", "$name"]],
    ["/** @param <img src=a> */", []],
  ] as const) {
    const spans: string[] = [];
    markDocParameters(comment, (a, b) => spans.push(comment.slice(a, b)));
    expect(spans).toEqual(names);
  }
});

it("Java 文档注释分层，普通注释与字符串不变", async () => {
  const text = '/**\n * 用户\n * @param user 用户\n */\n// 常规\nString value = "/** 字符串 */";';
  const documents = createTestDocuments({
    ...documentFileHost,
    preview: () => Promise.resolve({ kind: "text", content: text, mime: "text/plain", bytes: text.length }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
  });
  const { unmount } = render(
    <FilePreview documents={documents} path={path} project={project} onOpen={() => {}} />,
  );
  try {
    const content = await screen.findByRole("textbox", { name: "文件源码" });
    expect(content.querySelector(".aaw-javadoc .hljs-doctag")).toHaveTextContent("@param");
    expect(content.querySelector(".aaw-javadoc .aaw-doc-param")).toHaveTextContent(/^user$/);
    expect(content.querySelectorAll(".aaw-javadoc")).toHaveLength(4);
    expect(EditorView.findFromDOM(content)!.state.doc.toString()).toBe(text);
  } finally {
    unmount();
    documents.dispose();
  }
});

it("Java 文档单段切换只改变展示，选中隐藏文本时自动展开原文", async () => {
  const text = [
    "class X {",
    "  /** 用户说明 <img src=x>",
    "   * @param name 姓名",
    "   * @param <T> 类型",
    "   * @param 用户ID",
    "   * @param <img src=x> 不解析",
    "   * @return 用户",
    "   */",
    "  User get(String name);",
    '  String s = "/** 假注释 */";',
    '  String s2 = """',
    "  /** 文本块 */",
    '  """;',
    "  /*",
    "  /** 普通块 */",
    "  /** 另一个 */",
    "}",
  ].join("\n");
  const documents = createTestDocuments({
    ...documentFileHost,
    preview: () =>
      Promise.resolve({
        kind: "text",
        content: text,
        mime: "text/plain",
        bytes: text.length,
      }),
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
  });
  const ui = render(
    <FilePreview
      documents={documents}
      path={path}
      project={project}
      onOpen={() => {}}
    />,
  );
  try {
    const content = await screen.findByRole("textbox", { name: "文件源码" });
    const view = EditorView.findFromDOM(content)!;
    const controls = await screen.findAllByRole("button", {
      name: "渲染文档注释",
    });
    expect(controls).toHaveLength(2);
    const icon = controls[0]!.querySelector("svg");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(controls[0]).toHaveTextContent(/^$/);
    const path = icon!.querySelector("path")!.getAttribute("d");
    fireEvent.click(controls[0]!);
    const restore = await screen.findByRole("button", { name: "显示注释源码" });
    expect(restore.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(restore.querySelector("path")!.getAttribute("d")).not.toBe(path);
    const card = content.querySelector(".aaw-doc-card")!;
    expect(card).toHaveTextContent("用户说明 <img src=x>");
    expect(card.querySelector("img")).toBeNull();
    expect(card).toHaveTextContent("参数 name 姓名");
    expect(Array.from(card.querySelectorAll(".aaw-doc-param"), (s) => s.textContent)).toEqual([
      "name", "<T>", "用户ID",
    ]);
    expect(card).toHaveTextContent("参数 <img src=x> 不解析");
    expect(card).toHaveTextContent("返回 用户");
    expect(view.state.doc.toString()).toBe(text);
    expect(undo(view)).toBe(false);
    const from = text.indexOf("姓名");
    act(() => view.dispatch({ selection: { anchor: from, head: from + 2 } }));
    expect(content.querySelector(".aaw-doc-card")).toBeNull();
    expect(view.state.sliceDoc(from, from + 2)).toBe("姓名");
    expect(documents.editor.unsaved(project)).toHaveLength(0);
  } finally {
    ui.unmount();
    documents.dispose();
  }
});

it("Java Unicode 转义改变注释边界时，增量渲染、撤回和重开保持一致", () => {
  const doc = "/**\n * \\u0X2a/ class A {} /*\n */\n";
  const from = doc.indexOf("X");
  const make = (source: string) =>
    new EditorView({ doc: source, extensions: docMode(true) });
  const view = make(doc);
  try {
    expect(view.dom.querySelector(".aaw-doc-card")).not.toBeNull();
    for (const insert of ["0", "X"]) {
      view.dispatch({ changes: { from, to: from + 1, insert } });
      const fresh = make(view.state.doc.toString());
      try {
        expect(view.dom.querySelectorAll(".aaw-doc-card")).toHaveLength(
          fresh.dom.querySelectorAll(".aaw-doc-card").length,
        );
        if (insert === "0") {
          expect(view.dom.querySelector(".aaw-doc-card")).toBeNull();
          expect(view.contentDOM).toHaveTextContent("class A {}");
        }
      } finally {
        fresh.destroy();
      }
    }
  } finally {
    view.destroy();
  }
});
