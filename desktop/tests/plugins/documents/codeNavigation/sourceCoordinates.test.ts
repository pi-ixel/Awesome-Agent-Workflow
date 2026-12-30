import { EditorView } from "@codemirror/view";
import { Text } from "@codemirror/state";
import { fireEvent } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { sourceCoordinates } from "../../../../src/plugins/documents/codeNavigation/sourceCoordinates.ts";
import {
  bindJavaDefinition,
  revealJavaTarget,
} from "../../../../src/plugins/documents/ui/javaDefinition.ts";
import { normalizedText } from "../../../../src/plugins/documents/editor/textChanges.ts";
const raw = "\uFEFF😀go();\r\nnext();\rlast();";
const normalized = normalizedText(raw);
const path = "D:/project/Hello.java";
it("按原始 UTF-16 列恢复 BOM、CRLF、单独 CR 和补充字符的位置", () => {
  const doc = Text.of(normalized.split("\n"));
  const coords = sourceCoordinates(raw, doc)!;
  expect(coords.point(2)).toEqual({ line: 0, character: 3 });
  expect(coords.point(normalized.indexOf("next"))).toEqual({
    line: 1,
    character: 0,
  });
  expect(coords.point(normalized.indexOf("last"))).toEqual({
    line: 1,
    character: 8,
  });
  for (let i = 0; i <= doc.length; i++) {
    if (i === 1) continue;
    expect(coords.offset(coords.point(i)!)).toBe(i);
  }
  expect(coords.point(1)).toBeUndefined();
  expect(coords.offset({ line: 0, character: 2 })).toBeUndefined();
  expect(coords.offset({ line: 1, character: 100 })).toBeUndefined();
  expect(sourceCoordinates(raw + "x", doc)).toBeUndefined();
});
it("没有浏览器选区时，快捷键按 CM6 光标定位，原始选区可回到首行和零宽光标", async () => {
  const panel = document.createElement("div");
  document.body.append(panel);
  const editor = new EditorView({ parent: panel, doc: normalized });
  const resolve = vi.fn().mockResolvedValue(null);
  const candidates = vi.fn().mockResolvedValue({ items: [], complete: true });
  const unavailable = vi.fn();
  const stop = bindJavaDefinition(
    panel,
    { watch: () => Promise.resolve(() => {}) },
    "D:/project",
    path,
    raw,
    {
      editor,
      resolve,
      candidates,
      current: () => true,
      open: vi.fn(),
      show: vi.fn(),
      cancel: vi.fn(),
      invalidate: vi.fn(),
      unavailable,
    },
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    editor.dispatch({ selection: { anchor: 2 } });
    window.getSelection()?.removeAllRanges();
    fireEvent.keyDown(editor.contentDOM, { key: "b", ctrlKey: true });
    expect(resolve).toHaveBeenCalledWith(path, raw, { line: 0, character: 3 });
    const start = { line: 0, character: 3 };
    expect(
      revealJavaTarget(
        panel,
        { path, text: raw, range: { start, end: { line: 0, character: 5 } } },
        true,
        editor,
      ),
    ).toBe(true);
    expect(
      editor.state.sliceDoc(
        editor.state.selection.main.from,
        editor.state.selection.main.to,
      ),
    ).toBe("go");
    expect(
      revealJavaTarget(
        panel,
        { path, text: raw, range: { start, end: start } },
        true,
        editor,
      ),
    ).toBe(true);
    expect(editor.state.selection.main.head).toBe(2);
    editor.dispatch({ selection: { anchor: normalized.indexOf("last") } });
    fireEvent.keyDown(editor.contentDOM, {
      key: "b",
      ctrlKey: true,
      altKey: true,
    });
    expect(candidates).toHaveBeenCalledWith("implementation", path, raw, {
      line: 1,
      character: 8,
    });
    editor.dispatch({ changes: { from: 0, insert: "x" } });
    fireEvent.keyDown(editor.contentDOM, { key: "b", ctrlKey: true });
    expect(resolve).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    editor.destroy();
    panel.remove();
  }
});

it("跨行全文选区可结束在文件末尾的单独 CR，仍拒绝拆开 CRLF", () => {
  const text = "🧭\r\nab\r";
  const panel = document.createElement("div");
  document.body.append(panel);
  const editor = new EditorView({ parent: panel, doc: normalizedText(text) });
  try {
    const coords = sourceCoordinates(text, editor.state.doc)!;
    expect(coords.offset({ line: 0, character: 3 })).toBeUndefined();
    const end = { line: 1, character: 3 };
    expect(coords.point(editor.state.doc.length)).toEqual(end);
    expect(revealJavaTarget(panel, {
      path, text, range: { start: { line: 0, character: 0 }, end },
    }, true, editor)).toBe(true);
    expect(editor.state.selection.main.to).toBe(editor.state.doc.length);
  } finally {
    editor.destroy();
    panel.remove();
  }
});
