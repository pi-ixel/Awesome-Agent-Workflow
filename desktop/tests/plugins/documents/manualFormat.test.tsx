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
import { undo } from "@codemirror/commands";
import { SourceEditor } from "../../../src/plugins/documents/ui/SourceEditor.tsx";
import { formatMenu } from "../../../src/plugins/documents/ui/editorAssistance.ts";
import { createMarkdownEditor } from "../../../src/plugins/documents/editor/editor.ts";
import type {
  EditorIntelligence,
  EditorPage,
  EditorTextEdit,
} from "../../../src/plugins/documents/editor/intelligence.ts";
const file = "C:/root/App.java";
const raw = "\uFEFFclass A {\r\n int 🙂;\r\n int b;\r\n}";
const original = "class A {\n int 🙂;\n int b;\n}";
const fix = (line: number): EditorTextEdit => ({
  range: { start: { line, character: 0 }, end: { line, character: 1 } },
  expected: " ",
  insert: "    ",
});
const entry = (edits: EditorTextEdit[]) => ({
  op: "format" as const,
  id: "format",
  edits,
});
const first = fix(1),
  second = fix(2);
const release: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const fn of release.splice(0)) fn();
});
function setup(
  extra: Partial<EditorPage> = {},
  delayed = false,
  supported = true,
) {
  const editor = createMarkdownEditor({ saveMarkdown: vi.fn() });
  editor.receive(file, raw);
  release.push(editor.dispose);
  let finish!: () => void;
  const query = vi.fn<EditorIntelligence["query"]>((q) => {
    const page: EditorPage = {
      requestId: q.requestId,
      docId: q.docId,
      bufferVersion: q.bufferVersion,
      items: [entry([first, second])],
      current: () => true,
      complete: true,
      ...extra,
    };
    if (!delayed) return Promise.resolve(page);
    return new Promise<EditorPage>((resolve) => {
      finish = () => resolve(page);
    });
  });
  const provider: EditorIntelligence = {
    operations: supported ? ["format"] : [],
    current: () => true,
    query,
  };
  const ui = render(
    <SourceEditor
      editor={editor}
      path={file}
      wrap
      markerWidth={0}
      onReady={() => {}}
      onTools={() => {}}
      intelligence={provider}
    />,
  );
  const el = screen.getByLabelText("文件源码");
  const view = EditorView.findFromDOM(el)!;
  const select = () =>
    act(() =>
      view.dispatch({
        selection: {
          anchor: view.state.doc.line(2).from,
          head: view.state.doc.line(3).from,
        },
      }),
    );
  const fire = () =>
    fireEvent.keyDown(el, {
      key: "l",
      code: "KeyL",
      ctrlKey: true,
      altKey: true,
    });
  return { ui, editor, view, el, query, select, fire, finish: () => finish() };
}
it("手动格式化携带当前版本与换行，两个修改只撤销一次且不影响先前输入", async () => {
  const { view, editor, query, fire } = setup();
  act(() =>
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "!" },
      userEvent: "input.type",
    }),
  );
  expect(query).not.toHaveBeenCalled();
  expect(formatMenu(view, file)?.label).toBe("格式化文件");
  fire();
  expect(query.mock.calls[0]?.[0]).toMatchObject({
    path: file,
    text: original + "!",
    bufferVersion: 2,
    action: {
      op: "format",
      selection: undefined,
      newline: "\r\n",
      style: "default",
    },
  });
  await waitFor(() =>
    expect(view.state.doc.toString()).toBe(
      "class A {\n    int 🙂;\n    int b;\n}!",
    ),
  );
  expect(editor.snapshot(file)?.base).toBe(raw);
  act(() => {
    expect(undo(view)).toBe(true);
  });
  expect(view.state.doc.toString()).toBe(original + "!");
});
it("菜单锁定当前编辑器和非空选区，使用零基 UTF-16 范围", async () => {
  const { view, select, query } = setup({ items: [entry([first])] });
  const old = formatMenu(view, file);
  select();
  old?.onSelect();
  expect(query).not.toHaveBeenCalled();
  const action = formatMenu(view, file, "Ctrl+Alt+L");
  expect(action?.label).toBe("格式化选区");
  act(() => action!.onSelect());
  expect(query.mock.calls[0]?.[0].action).toMatchObject({
    selection: {
      start: { line: 1, character: 0 },
      end: { line: 2, character: 0 },
    },
  });
  await waitFor(() =>
    expect(view.state.doc.toString()).toBe(
      "class A {\n    int 🙂;\n int b;\n}",
    ),
  );
});
const invalid: [string, Partial<EditorPage>][] = [
  [
    "Partial",
    {
      complete: false,
      reason: "Java block indentation only",
      items: [entry([first])],
    },
  ],
  ["不明原因", { reason: "limited", items: [entry([first])] }],
  ["分页", { nextCursor: "next" }],
  ["未复核", { current: undefined }],
  ["快照失效", { current: () => false }],
  ["旧版本", { bufferVersion: 0 }],
  ["旧文档", { docId: "other" }],
  ["旧原文", { items: [entry([{ ...first, expected: "x" }])] }],
  ["选区越界", { items: [entry([first, second])] }],
  [
    "选区尾部插入",
    {
      items: [
        entry([
          first,
          {
            ...second,
            range: { ...second.range, end: second.range.start },
            expected: "",
          },
        ]),
      ],
    },
  ],
  [
    "越过代理对",
    {
      items: [
        entry([
          {
            ...first,
            range: {
              start: { line: 1, character: 6 },
              end: { line: 1, character: 6 },
            },
            expected: "",
          },
        ]),
      ],
    },
  ],
  ["重叠", { items: [entry([first, first])] }],
  [
    "额外目标",
    { items: [Object.assign(entry([first]), { uri: "Other.java" })] },
  ],
  ["多批次", { items: [entry([first]), entry([second])] }],
  [
    "跨文件",
    { items: [entry([Object.assign({}, first, { path: "Other.java" })])] },
  ],
];
it.each(invalid)("拒绝%s时不产生任何写入", async (_, extra) => {
  const { view, select, query, fire, editor } = setup(extra);
  select();
  await act(async () => {
    fire();
  });
  expect(query).toHaveBeenCalledOnce();
  expect(view.state.doc.toString()).toBe(original);
  expect(editor.snapshot(file)?.bufferVersion).toBe(1);
});
it.each(["esc", "edit", "selection", "dispose"])(
  "取消未完成请求：%s",
  async (reason) => {
    const { view, el, query, fire, finish, select, editor, ui } = setup(
      {},
      true,
    );
    fire();
    if (reason === "esc") fireEvent.keyDown(el, { key: "Escape" });
    else if (reason === "selection") select();
    else if (reason === "edit")
      act(() => view.dispatch({ changes: { from: 0, insert: "!" } }));
    else ui.unmount();
    expect(query.mock.calls[0]?.[1].aborted).toBe(true);
    await act(async () => {
      finish();
    });
    expect(editor.snapshot(file)?.text).toBe(
      (reason === "edit" ? "!" : "") + original,
    );
  },
);
it("没有格式化能力时隐藏菜单且不发请求", () => {
  const { view, query, fire } = setup({}, false, false);
  expect(formatMenu(view, file)).toBeUndefined();
  fire();
  expect(query).not.toHaveBeenCalled();
});

it("明确提示 Java 局部缩进的覆盖限制，不应用部分补丁", async () => {
  const { view, fire } = setup({
    complete: false,
    reason: "Java block indentation only",
    items: [entry([first])],
  });
  fire();
  await screen.findByText(/格式化结果不完整，未修改源码/);
  expect(view.state.doc.toString()).toBe(original);
});
