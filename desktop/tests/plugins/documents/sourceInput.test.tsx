import { Context } from "cordis";
import { EditorView } from "@codemirror/view";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installDesktopFoundation } from "../../../src/bootstrap/foundation.ts";
import { desktopSettingsKey } from "../../../src/plugins/configuration/config.ts";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";
import * as workbench from "../../../src/plugins/workbench/index.ts";
import { WorkbenchContext } from "../../../src/plugins/workbench/ui/bindings/react.ts";
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));

it("工作台快捷键在同一 CM 视图触发多光标、限定替换和撤销", async () => {
  const ctx = new Context();
  const path = "D:/work/src/Hello.java";
  const text = "id1\nid1\nid1\nid1";
  const editorConfig = vi
    .fn()
    .mockResolvedValue([
      { directory: "src", content: "[*.java]\nindent_size=3" },
    ]);
  const documents = createTestDocuments({
    ...documentFileHost,
    editorConfig,
    textWindow: undefined,
    watch: () => Promise.resolve(() => {}),
    preview: () =>
      Promise.resolve({
        kind: "text",
        mime: "text/plain",
        bytes: text.length,
        content: text,
      }),
  });
  try {
    await installDesktopFoundation(ctx);
    await ctx.plugin(workbench, { appearanceRoot: document.documentElement });
    await workbench.installWorkbench(ctx);
    const wb = ctx.workbench;
    wb.editorPreferences!.update({ autoSave: false });
    wb.shortcuts!.enable(
      "editor.find",
      "editor.replace",
      "editor.selectNext",
      "editor.selectAllMatches",
      "editor.undo",
      "editor.redo",
      "editor.moveLineUp",
      "editor.moveLineDown",
      "editor.duplicate",
      "editor.deleteLine",
      "editor.splitLine",
      "editor.extendSelection",
      "editor.shrinkSelection",
    );
    const ui = render(
      <WorkbenchContext.Provider value={wb}>
        <FilePreview
          documents={documents}
          project="D:/work"
          path={path}
          onOpen={() => {}}
        />
      </WorkbenchContext.Provider>,
    );
    try {
      const content = await screen.findByRole("textbox", { name: "文件源码" });
      const view = EditorView.findFromDOM(content)!;
      await waitFor(() => expect(view.state.tabSize).toBe(3));
      expect(editorConfig).toHaveBeenCalledWith("D:/work", path);
      const key = (key: string, shiftKey = false, isComposing = false) =>
        fireEvent.keyDown(content, {
          key,
          code: "Key" + key.toUpperCase(),
          ctrlKey: true,
          shiftKey,
          isComposing,
        });
      act(() => {
        view.focus();
        view.dispatch({ selection: { anchor: 1 } });
      });
      act(() => wb.shortcuts!.update("editor.deleteLine", []));
      key("y");
      expect(view.state.doc.toString()).toBe(text);
      act(() => wb.shortcuts!.update("editor.deleteLine", undefined));
      key("w");
      expect(
        view.state.sliceDoc(
          view.state.selection.main.from,
          view.state.selection.main.to,
        ),
      ).toBe("id1");
      key("w", true);
      expect(view.state.selection.main.head).toBe(1);
      expect(view.state.selection.main.empty).toBe(true);
      key("d");
      expect(view.state.doc.lines).toBe(5);
      key("y");
      expect(view.state.doc.toString()).toBe(text);
      key("z");
      expect(view.state.doc.lines).toBe(5);
      key("z", true);
      expect(view.state.doc.toString()).toBe(text);
      act(() => view.dispatch({ selection: { anchor: 3, head: 1 } }));
      key("d");
      expect(view.state.doc.line(1).text).toBe("id1d1");
      expect(view.state.selection.main.anchor).toBe(5);
      expect(view.state.selection.main.head).toBe(3);
      fireEvent.keyDown(content, {
        key: "ArrowDown",
        altKey: true,
        shiftKey: true,
      });
      expect(view.state.doc.line(2).text).toBe("id1d1");
      fireEvent.keyDown(content, {
        key: "ArrowUp",
        altKey: true,
        shiftKey: true,
      });
      expect(view.state.doc.line(1).text).toBe("id1d1");
      key("z");
      key("z");
      key("z");
      act(() => view.dispatch({ selection: { anchor: 3, head: 1 } }));
      key("Enter");
      expect(view.state.doc.toString()).toBe("i\nd1\nid1\nid1\nid1");
      expect(view.state.selection.main.head).toBe(1);
      key("z");
      expect(view.state.doc.toString()).toBe(text);
      expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 1 });
      act(() => view.dispatch({ selection: { anchor: 1 } }));
      fireEvent.keyDown(content, {
        key: "j",
        altKey: true,
        ctrlKey: true,
        shiftKey: true,
        isComposing: true,
      });
      expect(view.state.selection.ranges).toHaveLength(1);
      fireEvent.keyDown(content, {
        key: "j",
        altKey: true,
        ctrlKey: true,
        shiftKey: true,
      });
      expect(view.state.selection.ranges).toHaveLength(4);
      key("d");
      expect(view.state.doc.toString()).toBe("id1id1\nid1id1\nid1id1\nid1id1");
      key("z");
      expect(view.state.doc.toString()).toBe(text);
      expect(view.state.selection.ranges).toHaveLength(4);
      fireEvent.keyDown(content, { key: "Escape", code: "Escape" });
      expect(view.state.selection.ranges).toHaveLength(1);
      act(() => view.dispatch({ selection: { anchor: 4, head: 7 } }));
      fireEvent.keyDown(content, { key: "j", altKey: true });
      expect(view.state.selection.ranges).toHaveLength(2);
      act(() => view.dispatch({ selection: { anchor: 0, head: 3 } }));
      key("f");
      const query = await screen.findByLabelText("搜索当前文件");
      expect(query).toHaveValue("id1");
      const limit = screen.getByRole("button", { name: "在选区中搜索" });
      expect(limit).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(limit);
      expect(screen.getByLabelText("取消选区限定")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      fireEvent.click(screen.getByLabelText("取消选区限定"));
      expect(limit).toHaveAttribute("aria-pressed", "false");
      act(() => {
        view.focus();
        view.dispatch({ selection: { anchor: 11, head: 4 } });
      });
      key("f");
      expect(query).toHaveValue("");
      expect(screen.getByLabelText("取消选区限定")).toBeVisible();
      expect(view.state.selection.main.anchor).toBe(11);
      expect(view.state.selection.main.head).toBe(4);
      key("r");
      const search = await screen.findByLabelText("搜索当前文件");
      expect(screen.getByLabelText("取消选区限定")).toBeVisible();
      const inline = screen.getByRole("dialog", { name: "文件查找" });
      const regexp = screen.getByLabelText("正则表达式");
      expect(inline).toContainElement(regexp);
      expect(
        screen
          .getByRole("button", { name: "替换" })
          .compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        regexp.compareDocumentPosition(screen.getByLabelText("下一个结果")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(regexp);
      expect(regexp).toHaveAttribute("aria-pressed", "true");
      fireEvent.change(search, { target: { value: "id(\\d)" } });
      fireEvent.change(screen.getByLabelText("替换为"), {
        target: { value: "x$1" },
      });
      fireEvent.click(screen.getByRole("button", { name: "全部替换" }));
      expect(view.state.doc.toString()).toBe("id1\nx1\nx1\nid1");
      fireEvent.click(screen.getByLabelText("关闭查找"));
      key("z");
      expect(view.state.doc.toString()).toBe(text);
      expect(documents.editor.snapshot(path)?.text).toBe(text);
      act(() => view.dispatch({ selection: { anchor: 4, head: 11 } }));
      key("r");
      fireEvent.change(screen.getByLabelText("搜索当前文件"), {
        target: { value: "id1" },
      });
      act(() => view.dispatch({ changes: { from: 4, to: 11 } }));
      expect(screen.getByText("选区已失效")).toBeVisible();
      expect(screen.getByRole("button", { name: "全部替换" })).toBeDisabled();
      fireEvent.click(screen.getByLabelText("取消选区限定"));
      expect(screen.queryByText("选区已失效")).toBeNull();
      expect(screen.getByRole("button", { name: "全部替换" })).toBeEnabled();
    } finally {
      ui.unmount();
    }
  } finally {
    documents.dispose();
    await ctx.fiber.dispose();
    window.localStorage.removeItem(desktopSettingsKey);
  }
});
