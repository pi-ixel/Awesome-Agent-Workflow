import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
import { MarkdownConflictActions } from "../../../src/plugins/documents/ui/MarkdownDocumentDialogs.tsx";
import { blockSize } from "../../../src/plugins/documents/files/textWindow.ts";

const project = "D:/work";
const path = project + "/Hello.java";
const disk = "\uFEFF" + "a".repeat(256 * 1024 - 4) + "中文😀\r\n";
const dispose = new Set<() => void>();
afterEach(() => {
  cleanup();
  for (const fn of dispose) fn();
  dispose.clear();
});

function setup(changed = false) {
  const bytes = new TextEncoder().encode(disk);
  const saveText = vi.fn().mockResolvedValue(undefined);
  const preview = vi.fn().mockRejectedValue(Error("文件超过预览上限"));
  let reads = 0;
  const documents = createTestDocuments({
    ...documentFileHost,
    saveText,
    preview,
    textWindow: (_path, action) => {
      if (action.op !== "read") throw Error("仅授权读取");
      const { offset } = action;
      if (!offset) reads++;
      return Promise.resolve({
        offset,
        bytes: bytes.length,
        dirty: false,
        edits: [],
        version: changed && reads > 1 ? "later" : "v1",
        content: btoa(
          String.fromCharCode(...bytes.subarray(offset, offset + blockSize)),
        ),
      });
    },
  });
  dispose.add(documents.dispose);
  const { editor } = documents;
  editor.retain(path, project);
  editor.receive(path, "\uFEFFbase\r\n");
  editor.edit(path, "local\n");
  editor.receive(path, disk);
  expect(editor.snapshot(path)?.conflict).toBe(true);
  render(<MarkdownConflictActions documents={documents} path={path} />);
  return { editor, saveText, preview };
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
it("超过普通预览上限的源码可覆盖已确认的精确版本", async () => {
  const { saveText, preview, editor } = setup();
  click("覆盖保存…");
  click("覆盖保存");
  await waitFor(() => expect(editor.snapshot(path)?.conflict).toBe(false));
  expect(saveText).toHaveBeenCalledWith(
    project,
    path,
    disk,
    "\uFEFFlocal\r\n",
    false,
  );
  expect(preview).not.toHaveBeenCalled();
});
it("大文件冲突重新载入保留 BOM、混合宽度字符和完整末尾", async () => {
  const { saveText, preview, editor } = setup();
  click("重新载入");
  click("放弃并重新载入");
  await waitFor(() => expect(editor.snapshot(path)?.conflict).toBe(false));
  expect(editor.snapshot(path)?.base).toBe(disk);
  expect(saveText).not.toHaveBeenCalled();
  expect(preview).not.toHaveBeenCalled();
});
it("大文件末尾复核版本变化，保留草稿并显示错误", async () => {
  const { saveText, editor } = setup(true);
  click("重新载入");
  click("放弃并重新载入");
  await waitFor(() =>
    expect(screen.getByRole("dialog").textContent).toContain("文件已变化"),
  );
  expect(editor.snapshot(path)?.text).toBe("local\n");
  expect(saveText).not.toHaveBeenCalled();
});
it("弹层打开后磁盘再次变化，禁止沿用旧确认", async () => {
  const { saveText, editor } = setup();
  click("覆盖保存…");
  act(() => editor.receive(path, "newer\r\n"));
  click("覆盖保存");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(editor.snapshot(path)?.text).toBe("local\n");
  expect(editor.snapshot(path)?.externalBase).toBe("newer\r\n");
  expect(saveText).not.toHaveBeenCalled();
});
