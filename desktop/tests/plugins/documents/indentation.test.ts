import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { expect, it, vi } from "vitest";
import {
  editorOptions,
  indentation,
  inferIndent,
} from "../../../src/plugins/documents/editor/indentation.ts";
import { createMarkdownEditor } from "../../../src/plugins/documents/editor/editor.ts";
import { sourcePreferences } from "../../../src/plugins/documents/ui/sourceCommands.ts";

it("merges only matching config sections from the project to the file", async () => {
  const editorConfig = vi.fn().mockResolvedValue([
    {
      directory: "",
      content: "root=true\n[*]\nindent_style=tab\ntab_width=8\nindent_size=8",
    },
    {
      directory: "src",
      content:
        "[**/*.{java,kt}]\nindent_style=space\nindent_size=2\n[main/*]\nindent_size=5\n[main/**/A[1-3].java]\nindent_size=3",
    },
  ]);
  const editor = createMarkdownEditor({ saveMarkdown: vi.fn(), editorConfig });
  const file = "D:/work/src/main/x/A2.java";
  expect(await editor.indentOptions!(file)).toEqual({});
  expect(editorConfig).not.toHaveBeenCalled();
  const release = editor.retain(file, "D:/work");
  try {
    const opts = await editor.indentOptions!(file);
    expect(editorConfig).toHaveBeenCalledWith("D:/work", file);
    expect(indentation(opts, { tabs: true, size: 4 }, 4)).toEqual({
      unit: "   ",
      tabSize: 8,
    });
  } finally {
    release();
    editor.dispose();
  }
});

it("honors root and unset and infers style and width from the open document", () => {
  const opts = editorOptions("src/x.java", [
    { directory: "", content: "[*]\nindent_style=tab" },
    {
      directory: "src",
      content:
        "ROOT = true\n[*.java]\nindent_size=3\n[x.java]\nindent_size=unset",
    },
  ]);
  expect(opts).toEqual({});
  const guess = (doc: string) =>
    indentation(opts, inferIndent(EditorState.create({ doc }).doc), 4);
  expect(guess("class Hello{}").unit).toBe("    ");
  expect(guess("A\n  B\n    C\n  D").unit).toBe("  ");
  expect(guess("A\n\tB\n\t\tC").unit).toBe("\t");
});

it("uses configured tabs, inherits indentation on enter, and keeps pasted whitespace", () => {
  const view = new EditorView({
    doc: "abc",
    extensions: [
      sourcePreferences("A.java", 8, 14, "monospace", "\t"),
      basicSetup,
    ],
  });
  try {
    const press = (key: string, shiftKey = false) =>
      view.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    press("Tab");
    expect(view.state.doc.toString()).toBe("\tabc");
    press("Tab", true);
    expect(view.state.doc.toString()).toBe("abc");
    press("Tab");
    view.dispatch({ selection: { anchor: 4 } });
    press("Enter");
    expect(view.state.doc.toString()).toBe("\tabc\n\t");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "  甲\n\t  乙", files: [] },
    });
    view.contentDOM.dispatchEvent(paste);
    expect(view.state.doc.toString()).toBe("\tabc\n\t  甲\n\t  乙");
  } finally {
    view.destroy();
  }
});

it("matches nested choices, relative paths, escaped characters and signed numeric ranges without expansion", () => {
  const config = [
    {
      directory: "src",
      content: String.raw`[*]
indent_style=tab
[/{main,{generated,test}}/**/A{-10000000000000..42}.{java,{kt,kts}}]
indent_style=space
indent_size=2
[generated/**/A{4..1}.kt]
indent_size=unset
[main/A\{x\}.kt]
indent_size=3`,
    },
  ];
  const opts = (path: string) => editorOptions(path, config);
  expect(opts("src/test/x/A-14.kts")).toEqual({
    indent_style: "space",
    indent_size: "2",
  });
  expect(opts("src/main/A42.java").indent_size).toBe("2");
  expect(opts("src/main/A43.java")).toEqual({ indent_style: "tab" });
  expect(opts("src/main/A{x}.kt").indent_size).toBe("3");
  expect(opts("src/generated/x/A3.kt")).toEqual({ indent_style: "space" });
  expect(opts("src/other/main/A39.java")).toEqual({ indent_style: "tab" });
  expect(opts("src2/main/A39.java")).toEqual({});
});

it("indents a paired block on Enter but leaves pasted code, emoji and trailing space untouched", () => {
  const view = new EditorView({
    doc: "  if (ok) {}",
    extensions: [sourcePreferences("A.java", 2, 14, "monospace"), basicSetup],
  });
  try {
    view.dispatch({ selection: { anchor: view.state.doc.length - 1 } });
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    const block = "  if (ok) {\n    \n  }";
    expect(view.state.doc.toString()).toBe(block);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "🙂\r\n\t  乙  \r\n", files: [] },
    });
    view.contentDOM.dispatchEvent(paste);
    expect(view.state.doc.toString()).toBe(
      "  if (ok) {\n    🙂\n\t  乙  \n\n  }",
    );
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(block);
  } finally {
    view.destroy();
  }
});
