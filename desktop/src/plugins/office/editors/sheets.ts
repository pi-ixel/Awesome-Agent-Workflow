import { createUniver, LocaleType, mergeLocales } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import { UniverSheetsDrawingPreset } from "@univerjs/preset-sheets-drawing";
import { LifecycleStages, type IWorkbookData } from "@univerjs/core";
import { WorksheetCharts, chartResource } from "./sheetCharts.ts";
import coreLocale from "@univerjs/preset-sheets-core/locales/zh-CN";
import drawingLocale from "@univerjs/preset-sheets-drawing/locales/zh-CN";

import "@univerjs/preset-sheets-core/lib/index.css";
import "@univerjs/preset-sheets-drawing/lib/index.css";

import type { OfficeSnapshot } from "../../../contracts/office/types.ts";
import { editorHandle, type OfficeEditorOptions } from "./editor.ts";

export function openEditor(options: OfficeEditorOptions) {
  const { univer, univerAPI } = createUniver({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(
        coreLocale as Record<string, unknown>,
        drawingLocale,
      ),
    },
    presets: [
      UniverSheetsCorePreset({
        container: options.container,
        disableAutoFocus: true,
      }),
      UniverSheetsDrawingPreset(),
    ],
  });
  try {
    const book = univerAPI.createWorkbook(options.snapshot);
    if (options.isReadOnly) book.setEditable(false);
    const resources = (options.snapshot as Partial<IWorkbookData>).resources;
    const chart = resources?.find((r) => r.name === chartResource);
    let registration: { dispose(): void } | undefined;
    const register = () => {
      if (!registration && chart) {
        registration = univerAPI.registerSheetMainExtension(
          book.getId(),
          new WorksheetCharts(resources),
        );
        book.getActiveSheet().refreshCanvas();
      }
    };
    const mounted = univerAPI.addEvent(
      univerAPI.Event.LifeCycleChanged,
      ({ stage }) => {
        if (stage >= LifecycleStages.Rendered) register();
      },
    );
    if (univerAPI.getCurrentLifecycleStage() >= LifecycleStages.Rendered)
      register();
    const handle = editorHandle(univer, univerAPI, options, {
      snapshot: () => {
        const data = book.save();
        if (chart && !data.resources?.some((r) => r.name === chartResource))
          data.resources = [...(data.resources ?? []), chart];
        return data as unknown as OfficeSnapshot;
      },
      target() {
        const range = book.getActiveSheet().getActiveRange();
        if (!range || !/^[A-Z]+[0-9]+$/.test(range.getA1Notation())) return;
        return {
          description:
            range.getA1Notation() + " = " + String(range.getValue() ?? ""),
          apply(value) {
            if (
              typeof range.getValue() === "number" &&
              value.trim() &&
              Number.isFinite(Number(value))
            )
              range.setValue(Number(value));
            else range.setValue(value);
          },
        };
      },
      quote: () => {
        const sheet = book.getActiveSheet();
        const range = sheet.getActiveRange();
        return range
          ? `${sheet.getSheetName()}!${range.getA1Notation()}`
          : sheet.getSheetName();
      },
    });
    return {
      ...handle,
      dispose() {
        mounted.dispose();
        registration?.dispose();
        handle.dispose();
      },
    };
  } catch (error) {
    univer.dispose();
    throw error;
  }
}
