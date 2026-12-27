// @vitest-environment jsdom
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
import {
  createTestDocuments,
  documentFileHost,
} from "../../helpers/documents.ts";
import {
  blockSize,
  preferSegments,
  editableSource,
  sourceSegment,
} from "../../../src/plugins/documents/files/textWindow.ts";
import { navigationForGrant } from "../../../src/plugins/host/filesystem/codeNavigation.ts";
import { revealLocation } from "../../../src/plugins/documents/search/textLocation.ts";
import { FilePreview } from "../../../src/plugins/documents/ui/FilePreview.tsx";
vi.mock("../../../src/shared/ui/markdown/MermaidBlock.tsx", () => ({
  MermaidBlock: () => null,
}));

const MiB = 1024 * 1024;
const root = "D:/demo";
const path = root + "/App.java";
const block = btoa("//" + "a".repeat(blockSize - 3) + "\n");
const dispose = new Set<() => void>();
afterEach(() => {
  cleanup();
  for (const release of dispose) release();
  dispose.clear();
});

function setup(
  size: number,
  hold = false,
  codeNavigation?: ReturnType<typeof navigationForGrant>,
  cached = false,
) {
  const offsets: number[] = [];
  const preview = vi.fn().mockRejectedValue(Error("不可使用截断预览"));
  let version = "one";
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const documents = createTestDocuments({
    ...documentFileHost,
    codeNavigation,
    preview,
    watch: () => Promise.resolve(() => {}),
    textWindow: async (_path, action) => {
      if (action.op !== "read") throw Error("只允许读");
      const offset = action.offset;
      offsets.push(offset);
      if (hold && offset >= blockSize) await pending;
      return {
        offset,
        bytes: size,
        dirty: false,
        edits: [],
        version,
        content: offset === size - 1 ? btoa("Z") : block,
      };
    },
  });
  dispose.add(documents.dispose);
  if (cached) documents.editor.receive(path, "旧版本");
  render(
    <FilePreview
      documents={documents}
      path={path}
      project={root}
      onOpen={() => {}}
    />,
  );
  return {
    documents,
    offsets,
    preview,
    resume,
    change: () => {
      version = "two";
    },
  };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
it("10 MiB 是首屏策略分界，不影响全文读取资格", () => {
  expect(preferSegments(10 * MiB)).toBe(false);
  for (const bytes of [10 * MiB + 1, 50 * MiB, 50 * MiB + 1]) {
    expect(preferSegments(bytes)).toBe(true);
    expect(
      editableSource(path, {
        bytes,
        version: "one",
        binary: false,
        dirty: false,
        encoding: "utf-8",
      }),
    ).toBe(true);
  }
});
it("超过 50 MiB 只读首屏，告知内存风险，可取消整份读取并丢弃迟到块", async () => {
  const { documents, offsets, preview, resume } = setup(50 * MiB + 1, true);
  await screen.findByLabelText("分段预览");
  expect(screen.getByRole("button", { name: "编辑本段" })).toBeTruthy();
  click("完整编辑…");
  expect(screen.getByText(/占用大量内存/)).toBeTruthy();
  expect(offsets.every((offset) => offset === 0)).toBe(true);
  click("继续分段浏览");
  expect(screen.queryByText(/占用大量内存/)).toBeNull();
  click("完整编辑…");
  click("载入完整源码");
  await waitFor(() => expect(offsets).toContain(blockSize));
  click("取消加载");
  await screen.findByLabelText("分段预览");
  await act(async () => {
    resume();
    await Promise.resolve();
  });
  expect(Math.max(...offsets)).toBe(blockSize);
  expect(documents.editor.snapshot(path)).toBeUndefined();
  expect(preview).not.toHaveBeenCalled();
});
it.each([false, true])("确认时外部版本已变化则保留分段入口，不读取旧选择的新内容 (缓存 %s)", async (cached) => {
  const { change, offsets } = setup(50 * MiB + 1, false, undefined, cached);
  expect(screen.queryByLabelText("文件源码")).toBeNull();
  await screen.findByLabelText("分段预览");
  click("完整编辑…");
  change();
  click("载入完整源码");
  await screen.findByRole("alert");
  expect(offsets.every((offset) => offset === 0)).toBe(true);
  click("返回分段浏览");
  await screen.findByLabelText("分段预览");
});
it("同意后完整加载超过 10 MiB 的真实字节流，末尾可编辑", async () => {
  const size = 10 * MiB + 1;
  const { offsets, documents, preview } = setup(size);
  await screen.findByLabelText("分段预览");
  click("完整编辑…");
  click("载入完整源码");
  const content = await screen.findByLabelText(
    "文件源码",
    {},
    { timeout: 15000 },
  );
  const view = EditorView.findFromDOM(content)!;
  expect(offsets).toContain(size - 1);
  expect(view.state.doc.length).toBe(size);
  expect(view.state.doc.sliceString(size - 1)).toBe("Z");
  act(() =>
    view.dispatch({ changes: { from: size - 1, to: size, insert: "!" } }),
  );
  expect(documents.editor.snapshot(path)?.text.endsWith("!")).toBe(true);
  expect(preview).not.toHaveBeenCalled();
}, 20000);

it("已授权的末尾搜索跳到目标块，不重扫前文或把全文交给编辑器", async () => {
  const grant = navigationForGrant(root, "s", () => true, vi.fn());
  const line = (10 * MiB) / blockSize;
  revealLocation(grant, {
    path,
    text: atob(block).repeat(line) + "Z",
    range: { start: { line, character: 0 }, end: { line, character: 1 } },
  });
  const { offsets, documents } = setup(10 * MiB + 1, false, grant);
  const marker = await screen.findByText("Z");
  expect(marker.tagName).toBe("MARK");
  expect(offsets).toContain(10 * MiB);
  expect(offsets.every((offset) => offset === 0 || offset === 10 * MiB)).toBe(
    true,
  );
  expect(documents.editor.snapshot(path)).toBeUndefined();
});

it("按 UTF-16 光标计算 UTF-8 块号，处理跨块换行及非 BMP 字符", () => {
  const head = "x".repeat(blockSize - 5) + "😀中";
  const text = head + "Z\nQ";
  expect(
    sourceSegment(text, { line: 0, character: head.length }),
  ).toMatchObject({ byte: blockSize + 2, index: 0, prefix: "Z" });
  expect(sourceSegment(text, { line: 1, character: 0 })).toMatchObject({
    byte: blockSize + 4,
    index: 1,
    prefix: "Q",
  });
});
