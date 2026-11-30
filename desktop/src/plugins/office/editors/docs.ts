import { createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  addPackageComment,
  readOoxmlPackage,
  TreePackageStore,
  writeOoxmlPackage,
} from "@docx-editor.dev/core/store";
import { zhCN } from "@docx-editor.dev/i18n/zh-CN";
import { DocxEditor } from "@docx-editor.dev/react";
import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import "@docx-editor.dev/react/styles.css";
import { base64, fileBytes } from "./bytes.ts";
import type { OfficeEditor, OfficeEditorOptions } from "./editor.ts";

export async function openEditor(
  options: OfficeEditorOptions,
): Promise<OfficeEditor> {
  const input = fileBytes(options.snapshot, "docxBytes").buffer;
  const root = createRoot(options.container);
  let snapshot = options.snapshot;
  let version = 0;
  let captured = 0;
  let editor: Editor;
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const ready = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  const abort = () => reject(new Error("文档已关闭"));
  options.signal?.addEventListener("abort", abort, { once: true });
  const render = (dark: boolean) =>
    root.render(
      createElement(DocxEditor, {
        document: input,
        title: options.title ?? "Word 文档",
        i18n: zhCN,
        openFailure: {
          message(failure) {
            const message = "无法打开 Word 文档：" + failure.code;
            reject(new Error(message));
            return message;
          },
        },
        author: "AAW",
        locale: "zh-CN",
        zoomMode: { type: "fit", fit: "pageWidth", maxZoom: 1 },
        mode: options.isReadOnly ? "view" : "edit",
        colorMode: dark ? "dark" : "light",
        onReady(instance) {
          editor = instance;
          resolve();
        },
        onChange() {
          if (editor && !options.isReadOnly) {
            version++;
            options.onChange();
          }
        },
      }),
    );
  render(options.isDark);
  try {
    await ready;
  } catch (error) {
    root.unmount();
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
  }
  function range() {
    const selection = editor.getSelectionRange();
    if (!selection) return;
    const expectedText = editor.query({ type: "selectedText" });
    if (!expectedText) return;
    let { anchor: start, head: end } = selection;
    const reverse =
      start.blockId === end.blockId
        ? start.offset > end.offset
        : editor
            .getParagraphs()
            .find(
              (p) => p.blockId === start.blockId || p.blockId === end.blockId,
            )?.blockId === end.blockId;
    if (reverse) [start, end] = [end, start];
    return { selection, expectedText, start, end };
  }
  async function flush() {
    while (version > captured) {
      const revision = version;
      const bytes = await editor.save();
      if (revision > captured) {
        snapshot = { docxBytes: base64(new Uint8Array(bytes)) };
        captured = revision;
      }
    }
  }
  return {
    snapshot: () => snapshot,
    flush,
    setDarkMode: render,
    dispose: () => root.unmount(),
    undo() {
      const r = editor.exec({ type: "undo" });
      return Promise.resolve(r.ok && r.changed);
    },
    quote: () => range()?.expectedText ?? "",
    target() {
      const match = range();
      if (!match) return;
      return {
        description: match.expectedText,
        apply(value) {
          const selected = editor.exec({
            type: "setSelection",
            range: match.selection,
          });
          if (
            !selected.ok ||
            editor.query({ type: "selectedText" }) !== match.expectedText
          )
            throw new Error("选区已变化，请重新选择");
          const r = editor.exec({ type: "replaceText", text: value });
          if (!r.ok) throw new Error("未能替换选区");
        },
      };
    },
    async annotate(text) {
      const match = range();
      if (!match) throw new Error("请选择要批注的正文文字");
      const expected = editor.getDocumentHandle();
      const parsed = readOoxmlPackage(new Uint8Array(await editor.save()));
      if (!parsed.ok) throw new Error("无法读取批注草稿");
      const pkg = parsed.package;
      const store = new TreePackageStore(
        pkg,
        pkg.parts.get(pkg.mainDocumentPart)!,
      );
      const added = addPackageComment(store, {
        author: "AAW",
        text,
        anchor: {
          paragraphId: match.start.blockId,
          start: match.start.offset,
          endParagraphId: match.end.blockId,
          end: match.end.offset,
        },
      });
      if (!added.ok) throw new Error("无法定位批注的正文选区");
      const update = editor.exec({
        type: "replaceDocument",
        expected,
        docx: writeOoxmlPackage(store.currentPackage()),
      });
      if (!update.ok) throw new Error("无法应用批注：" + update.reason);
    },
  };
}
