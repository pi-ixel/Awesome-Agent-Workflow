import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
import { formatRemoteProjectPath } from "../../../src/shared/panelPaths.ts";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";
vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));

const root = formatRemoteProjectPath("host", "/project");
const dispose = new Set<() => void>();
afterEach(() => {
  cleanup();
  for (const fn of dispose) fn();
  dispose.clear();
});
function setup(name: string, large = false) {
  const path = root + "/" + name;
  const saveText = vi.fn().mockResolvedValue(undefined);
  const saveMarkdown = vi.fn().mockResolvedValue(undefined);
  const preview = vi.fn(() => Promise.resolve({
    kind: "text" as const,
    mime: "text/plain",
    bytes: 9,
    content: "class A{}",
  }));
  const documents = createTestDocuments({
    ...documentFileHost,
    saveText,
    saveMarkdown,
    preview,
    watch: () => Promise.resolve(() => {}),
    textWindow: large
      ? (_path, action) => {
          if (action.op !== "read") throw Error("仅授权分段读取");
          return Promise.resolve({
            offset: action.offset,
            bytes: 512 * 1024,
            dirty: false,
            edits: [],
            version: "1",
            content: btoa("class A{}\n".repeat(900)),
          });
        }
      : undefined,
  });
  dispose.add(documents.dispose);
  render(
    <FilePreview
      documents={documents}
      path={path}
      project={root}
      line={1}
      onOpen={() => {}}
    />,
  );
  return { documents, path, saveText, saveMarkdown, preview };
}
it("SSH 普通源码只读，可查找，不能修改、替换或保存", async () => {
  const { documents, path, saveText } = setup("App.java");
  const content = await screen.findByLabelText("文件源码");
  const view = EditorView.findFromDOM(content)!;
  expect(view.state.facet(EditorState.readOnly)).toBe(true);
  expect(view.state.facet(EditorView.editable)).toBe(false);
  expect(content.getAttribute("aria-readonly")).toBe("true");
  expect(screen.queryByRole("button", { name: "保存文件" })).toBeNull();
  act(() => view.dispatch({ changes: { from: 0, insert: "bad" } }));
  expect(view.state.doc.toString()).toBe("class A{}");
  fireEvent.keyDown(content, { ctrlKey: true, key: "f" });
  await screen.findByRole("button", { name: "更多查找选项" });
  expect(screen.queryByRole("button", { name: "替换" })).toBeNull();
  fireEvent.keyDown(content, { ctrlKey: true, key: "s" });
  expect(saveText).not.toHaveBeenCalled();
  expect(documents.editor.unsaved()).toHaveLength(0);
  act(() => documents.editor.receive(path, "class B{}"));
  await waitFor(() => expect(view.state.doc.toString()).toBe("class B{}"));
});
it("SSH Markdown 仍通过原有远端保存入口写入", async () => {
  const { path, saveText, saveMarkdown } = setup("README.md");
  const content = await screen.findByLabelText("Markdown 源码编辑器");
  const view = EditorView.findFromDOM(content)!;
  expect(view.state.facet(EditorView.editable)).toBe(true);
  act(() => view.dispatch({ changes: { from: 0, insert: "# " } }));
  fireEvent.click(screen.getByRole("button", { name: "保存 Markdown" }));
  await waitFor(() =>
    expect(saveMarkdown).toHaveBeenCalledWith(
      path,
      "class A{}",
      "# class A{}",
      false,
    ),
  );
  expect(saveText).not.toHaveBeenCalled();
});
it("SSH 大源码保留分段预览", async () => {
  const { preview, documents, path } = setup("App.java", true);
  await screen.findByLabelText("分段预览");
  expect(documents.editor.snapshot(path)).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});
