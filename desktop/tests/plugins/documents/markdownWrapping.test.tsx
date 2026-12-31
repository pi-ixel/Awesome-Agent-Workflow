import { createTestDocuments } from "../../helpers/documents.ts";
import { panelSession } from "../../helpers/panelLocation.tsx";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";
import { MarkdownSourceEditor } from "../../../src/plugins/documents/ui/MarkdownSourceEditor.tsx";
import { panelService } from "../../../src/plugins/host/filesystem/panelService.ts";

vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => <div>图表预览</div>,
}));

let documents: ReturnType<typeof createTestDocuments>;
beforeEach(() => { documents = createTestDocuments(); });
afterEach(() => {
  documents.dispose();
  vi.restoreAllMocks();
});

it("已删除文件留在原处，恢复文件后可直接重试", async () => {
  vi.spyOn(panelService, "preview")
    .mockRejectedValueOnce(new Error("文件不存在"))
    .mockResolvedValue({
      kind: "text",
      content: "# Hello",
      bytes: 7,
      mime: "text/plain",
    });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  render(
    <FilePreview
      documents={documents}
      path="D:/wrap/test.md"
      project="D:/wrap"
      onOpen={() => {}}
    />,
  );
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("Hello")).toBeVisible();
});

it("回到同一标签时继续编辑 Markdown 源码", async () => {
  vi.spyOn(panelService, "preview").mockResolvedValue({
    kind: "text",
    content: "# Test",
    bytes: 6,
    mime: "text/plain",
  });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  const wrapper = panelSession();
  const open = () =>
    render(
      <FilePreview
        documents={documents}
        path="D:/wrap/doc.md"
        project="D:/wrap"
        onOpen={() => {}}
      />,
      { wrapper },
    );
  const view = open();
  fireEvent.click(await screen.findByRole("button", { name: "源码" }));
  await screen.findByRole("textbox", { name: "Markdown 源码编辑器" });
  view.unmount();
  open();
  expect(
    await screen.findByRole("textbox", { name: "Markdown 源码编辑器" }),
  ).toBeVisible();
});

it("Markdown 预览统计源码行数和正文字符，切到源码时隐藏", async () => {
  const content = [
    "# 标题",
    "",
    "**你好**，[链接](https://example.invalid/target) `x` 😸",
    "",
    "| 列 | 组 |",
    "| --- | --- |",
    "| 一 | 2 |",
    "",
    "```js",
    "a = 1",
    "```",
    "",
    "```mermaid",
    "flowchart TD; aa-->bb",
    "```",
    "",
    "![](./diagram.png)",
    "",
  ].join("\r\n");
  vi.spyOn(panelService, "preview").mockResolvedValue({
    kind: "text",
    content,
    bytes: new TextEncoder().encode(content).byteLength,
    mime: "text/plain",
  });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  render(
    <FilePreview
      documents={documents}
      path="D:/wrap/stats.md"
      project="D:/wrap"
      onOpen={() => {}}
    />,
  );
  expect(await screen.findByText("17 行 · 16 字")).toHaveAttribute(
    "data-file-find-ignore",
  );
  const views = screen.getByRole("group", { name: "文件视图" });
  fireEvent.click(within(views).getByRole("button", { name: "源码" }));
  expect(screen.queryByLabelText("Markdown 统计")).toBeNull();
  await screen.findByRole("textbox", { name: "Markdown 源码编辑器" });
  act(() => documents.editor.edit("D:/wrap/stats.md", "# 新稿\n\n正文。"));
  fireEvent.click(within(views).getByRole("button", { name: "预览" }));
  expect(await screen.findByText("3 行 · 5 字")).toBeVisible();
});

it("Markdown source wraps by default and its menu can disable wrapping without replacing the editor", async () => {
  vi.spyOn(panelService, "preview").mockResolvedValue({
    kind: "text",
    content: "# Wrapping\n\nA long paragraph for editing.",
    bytes: 42,
    mime: "text/plain",
  });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  render(
    <FilePreview
      documents={documents}
      path="D:/wrap/default.md"
      project="D:/wrap"
      onOpen={() => {}}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "源码" }));
  const editor = screen.getByRole("textbox", { name: "Markdown 源码编辑器" });
  expect(editor).toHaveClass("cm-lineWrapping");
  fireEvent.click(screen.getByRole("button", { name: "更多" }));
  const wrap = screen.getByRole("menuitemradio", { name: "自动换行" });
  expect(wrap).toHaveAttribute("aria-checked", "true");
  fireEvent.click(wrap);
  await waitFor(() => expect(editor).not.toHaveClass("cm-lineWrapping"));
  expect(screen.getByRole("textbox", { name: "Markdown 源码编辑器" })).toBe(
    editor,
  );
  expect(editor.textContent).toContain("A long paragraph for editing.");
});

it("reapplies the wrapping preference after a document change and toggles without remounting", () => {
  const onReady = vi.fn();
  const view = render(
    <MarkdownSourceEditor
      editor={documents.editor}
      path="D:/wrap/a.md"
      wrap={false}
      active={false}
      onReady={onReady}
    />,
  );
  expect(
    screen.getByRole("textbox", { name: "Markdown 源码编辑器" }),
  ).not.toHaveClass("cm-lineWrapping");
  view.rerender(
    <MarkdownSourceEditor
      editor={documents.editor}
      path="D:/wrap/b.md"
      wrap={false}
      active={false}
      onReady={onReady}
    />,
  );
  const editor = screen.getByRole("textbox", { name: "Markdown 源码编辑器" });
  expect(editor).not.toHaveClass("cm-lineWrapping");
  view.rerender(
    <MarkdownSourceEditor
      editor={documents.editor}
      path="D:/wrap/b.md"
      wrap
      active={false}
      onReady={onReady}
    />,
  );
  expect(editor).toHaveClass("cm-lineWrapping");
  expect(screen.getByRole("textbox", { name: "Markdown 源码编辑器" })).toBe(
    editor,
  );
});

it("带行号的 Markdown 文件跳转直接进入源码", async () => {
  vi.spyOn(panelService, "preview").mockResolvedValue({
    kind: "text", content: "# Readme\nbody", bytes: 13, mime: "text/plain",
  });
  vi.spyOn(panelService, "watch").mockResolvedValue(() => {});
  render(<FilePreview documents={documents} path="D:/wrap/README.md" line={1}
    project="D:/wrap" onOpen={() => {}} />);
  expect(await screen.findByRole("textbox", { name: "Markdown 源码编辑器" })).toBeVisible();
});
