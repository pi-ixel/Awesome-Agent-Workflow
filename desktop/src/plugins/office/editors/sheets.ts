import { createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import { UniverSheetsDrawingPreset } from "@univerjs/preset-sheets-drawing";
import { UniverSheetsAdvancedPreset } from "@univerjs/preset-sheets-advanced";
import coreLocale from "@univerjs/preset-sheets-core/locales/zh-CN";
import drawingLocale from "@univerjs/preset-sheets-drawing/locales/zh-CN";
import advancedLocale from "@univerjs/preset-sheets-advanced/locales/zh-CN";
import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-drawing/lib/index.css";
import "@univerjs/preset-sheets-advanced/lib/index.css";
import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
import {
  clientLicense,
  editorHandle,
  type OfficeEditorOptions,
} from "./editor.ts";

export function openEditor(options: OfficeEditorOptions) {
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        coreLocale as Record<string, unknown>,
        drawingLocale,
        advancedLocale as Record<string, unknown>,
      ),
    },
    presets: [
      UniverSheetsCorePreset({
        container: options.container,
        disableAutoFocus: true,
      }),
      UniverSheetsDrawingPreset(),
      UniverSheetsAdvancedPreset({ license: clientLicense }),
    ],
  });
  try {
    const book = univerAPI.createWorkbook(options.snapshot);
    if (options.isReadOnly) book.setEditable(false);
    return editorHandle(univer, univerAPI, options, {
      snapshot: () => book.save() as unknown as OfficeSnapshot,
      quote: () => {
        const sheet = book.getActiveSheet();
        const range = sheet.getActiveRange();
        return range
          ? `${sheet.getSheetName()}!${range.getA1Notation()}`
          : sheet.getSheetName();
      },
    });
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
