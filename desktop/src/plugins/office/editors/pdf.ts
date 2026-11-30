import { Univer, LocaleType, mergeLocales } from "@univerjs/core";
import { FUniver } from "@univerjs/core/facade";
import { UniverUIPlugin } from "@univerjs/ui";
import { UniverDocsUIPlugin } from "@univerjs/docs-ui";
import { UniverLicensePlugin } from "@univerjs-pro/license";
import {
  PdfAnnotationType,
  UniverPdfsPlugin,
  type IPdfUnitData,
} from "@univerjs-pro/pdfs";
import {
  IPdfEditorRuntimeService,
  UniverPdfsUIPlugin,
} from "@univerjs-pro/pdfs-ui";
import designLocale from "@univerjs/design/locale/zh-CN";
import uiLocale from "@univerjs/ui/locale/zh-CN";
import docsLocale from "@univerjs/docs-ui/locale/zh-CN";
import pdfLocale from "@univerjs-pro/pdfs-ui/locale/zh-CN";
import "@univerjs-pro/pdfs/facade";
import "@univerjs/design/lib/index.css";
import "@univerjs/ui/lib/index.css";
import "@univerjs/docs-ui/lib/index.css";
import "@univerjs-pro/pdfs-ui/lib/index.css";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
import {
  clientLicense,
  editorHandle,
  type OfficeEditorOptions,
} from "./editor.ts";

export function openEditor(options: OfficeEditorOptions) {
  const univer = new Univer({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        designLocale,
        uiLocale,
        docsLocale,
        pdfLocale,
      ),
    },
  });
  try {
    univer.registerPlugins([
      [
        UniverUIPlugin,
        { container: options.container, disableAutoFocus: true },
      ],
      [UniverDocsUIPlugin],
      [UniverLicensePlugin, { license: clientLicense }],
      [UniverPdfsPlugin],
      [UniverPdfsUIPlugin, { editor: { enabled: !options.isReadOnly } }],
    ]);
    const api = FUniver.newAPI(univer);
    const snapshot = options.snapshot as unknown as IPdfUnitData;
    const pdf = api.createPdf(snapshot);
    const [left, , right] = Object.values(snapshot.document.pages)[0]?.pdfBoxes
      .cropBox ?? [0, 0, 595];
    return editorHandle(univer, api, options, {
      snapshot: () => pdf.save() as unknown as OfficeSnapshot,
      target() {
        return {
          description:
            "PDF 高亮。value 填入 JSON 数组 [页码,距左,距顶,宽,高]，页码从 1 开始，位置和大小以 pt 计。",
          apply(value) {
            const rect: unknown = JSON.parse(value);
            if (
              !Array.isArray(rect) ||
              rect.length !== 5 ||
              !rect.every((n) => typeof n === "number" && Number.isFinite(n))
            )
              throw new Error("无效的 PDF 标注位置");
            const [pageNumber, left, top, width, height] = rect as [
              number,
              number,
              number,
              number,
              number,
            ];
            const page = pdf.getPageByIndex(pageNumber - 1);
            if (
              !Number.isInteger(pageNumber) ||
              !page ||
              left < 0 ||
              top < 0 ||
              width <= 0 ||
              height <= 0
            )
              throw new Error("无效的 PDF 标注范围");
            page.insertAnnotation({
              annotationType: PdfAnnotationType.HIGHLIGHT,
              left,
              top,
              width,
              height,
            });
          },
        };
      },
      quote: () => "",
      async flush() {
        if (options.isReadOnly) return;
        const runtime = univer.__getInjector().get(IPdfEditorRuntimeService);
        if (!(await runtime.commitCanvasEdit(pdf.getId())))
          throw new Error("当前 PDF 编辑尚未完成");
      },
      fitWidth: (width) =>
        api.syncExecuteCommand("pdf.operation.set-zoom-ratio", {
          unitId: pdf.getId(),
          zoomRatio: Math.min(
            1,
            (width - (width <= 500 ? 108 : 136) - 28) /
              (((right - left) * 4) / 3),
          ),
        }),
    });
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
