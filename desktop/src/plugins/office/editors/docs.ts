import type { IDocumentData } from "@univerjs/core";
import { createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import {
  DocSelectionManagerService,
  UniverDocsCorePreset,
} from "@univerjs/preset-docs-core";
import zhCN from "@univerjs/preset-docs-core/locales/zh-CN";
import { UniverDocsThreadCommentPlugin } from "@univerjs/docs-thread-comment";
import { UniverDocsThreadCommentUIPlugin } from "@univerjs/docs-thread-comment-ui";
import commentLocale from "@univerjs/docs-thread-comment-ui/locale/zh-CN";
import "@univerjs/docs-thread-comment/facade";
import "@univerjs/preset-docs-core/lib/index.css";
import "@univerjs/docs-thread-comment-ui/lib/index.css";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
import { editorHandle, type OfficeEditorOptions } from "./editor.ts";

export async function openEditor(options: OfficeEditorOptions) {
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        zhCN as Record<string, unknown>,
        commentLocale,
      ),
    },
    presets: [
      UniverDocsCorePreset({ container: options.container, toc: false }),
    ],
    plugins: [UniverDocsThreadCommentPlugin, UniverDocsThreadCommentUIPlugin],
  });
  try {
    const snapshot = options.snapshot as unknown as IDocumentData;
    const doc = univerAPI.createDocument(snapshot);
    const selection = univer.__getInjector().get(DocSelectionManagerService);
    if (options.isReadOnly) await doc.getPermission().setEditable(false);
    function range() {
      const { startOffset, endOffset, segmentId } =
        selection.getActiveTextRange() ?? {};
      if (
        typeof startOffset === "number" &&
        typeof endOffset === "number" &&
        endOffset > startOffset
      )
        return doc.getTextRange(startOffset, endOffset, segmentId || undefined);
      return doc
        .getParagraphs()
        .find((paragraph) => paragraph.getText().trim())
        ?.getTextRange();
    }
    return editorHandle(univer, univerAPI, options, {
      snapshot: () => doc.save() as unknown as OfficeSnapshot,
      target() {
        const selected = range();
        if (!selected) return;
        return {
          description: selected.getText(),
          apply(value) {
            if (!selected.setText(value)) throw new Error("未能替换选区");
          },
        };
      },
      quote: () => range()?.getText().trim() ?? "",
      async annotate(text) {
        const selected = range();
        if (
          !selected ||
          !(await selected.createCommentAsync(text, {
            id: crypto.randomUUID(),
          }))
        )
          throw new Error("无法添加批注，请选择正文文字");
      },
      fitWidth: (width) =>
        univerAPI.syncExecuteCommand("doc.operation.set-zoom-ratio", {
          unitId: doc.getId(),
          zoomRatio: Math.min(
            1,
            (width - 28) / (snapshot.documentStyle?.pageSize?.width ?? 794),
          ),
        }),
    });
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
