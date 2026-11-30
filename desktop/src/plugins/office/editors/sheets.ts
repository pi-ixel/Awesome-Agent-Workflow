import { createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import ExcelJS from "exceljs";
import { Workbook, type WorkbookInstance } from "@fortune-sheet/react";
import type { Cell, Sheet, Settings } from "@fortune-sheet/core";
import "@fortune-sheet/react/dist/index.css";
import { chartPainter, readCharts } from "./sheetCharts.ts";
import { fileBytes } from "./bytes.ts";
import { SparseSheetPreview } from "./SparseSheetPreview.tsx";
import type { OfficeEditor, OfficeEditorOptions } from "./editor.ts";

// FortuneSheet 按行列乘积建立矩阵，即使中间全部为空。
function exceedsGridBudget(sheets: Sheet[]): boolean {
  let slots = 0;
  for (const sheet of sheets) {
    let rows = sheet.row ?? 60,
      cols = sheet.column ?? 16;
    for (const cell of sheet.celldata ?? []) {
      rows = Math.max(rows, cell.r + 1);
      cols = Math.max(cols, cell.c + 1);
    }
    slots += rows * cols;
    if (slots > 2_000_000) return true;
  }
  return false;
}

function importSheets(book: ExcelJS.Workbook): Sheet[] {
  return book.worksheets.map((ws) => {
    const sheet: Sheet = {
      name: ws.name,
      id: String(ws.id),
      celldata: [],
      config: { columnlen: {}, rowlen: {}, merge: {} },
      row: Math.max(60, ws.rowCount + 10),
      column: Math.max(16, ws.columnCount + 2),
    };
    sheet.luckysheet_select_save = [
      { row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 },
    ];
    ws.columns?.forEach((col, i) => {
      if (col.width) sheet.config!.columnlen![i] = Math.round(col.width * 7);
    });
    ws.eachRow((row, r) => {
      if (row.height) sheet.config!.rowlen![r - 1] = (row.height * 4) / 3;
      row.eachCell((source, c) => {
        const value = source.value;
        const v: Cell = {};
        if (source.formula) {
          v.f = "=" + source.formula;
          const cached = source.result;
          v.v =
            typeof cached === "number" || typeof cached === "boolean"
              ? cached
              : String(cached ?? "");
        } else if (value instanceof Date) {
          v.v = value.valueOf() / 86400000 + 25569;
        } else if (
          typeof value === "number" ||
          typeof value === "boolean" ||
          typeof value === "string"
        )
          v.v = value;
        else v.v = source.text;
        if (typeof v.v === "number")
          v.m = source.numFmt?.endsWith("%")
            ? (100 * v.v).toFixed(
                (source.numFmt.split(".")[1] ?? "").split("%")[0]?.length ?? 0,
              ) + "%"
            : String(v.v);
        if (source.numFmt) v.ct = { fa: source.numFmt, t: "n" };
        if (source.font?.bold) v.bl = 1;
        if (source.font?.italic) v.it = 1;
        if (source.font?.color?.argb)
          v.fc = "#" + source.font.color.argb.slice(-6);
        const fill = source.fill;
        if (fill?.type === "pattern" && fill.fgColor?.argb)
          v.bg = "#" + fill.fgColor.argb.slice(-6);
        sheet.celldata!.push({ r: r - 1, c: c - 1, v });
      });
    });
    for (const range of ws.model.merges ?? []) {
      const [a, b] = range.split(":");
      if (!a || !b) continue;
      const start = ws.getCell(a),
        end = ws.getCell(b);
      const r = Number(start.row) - 1,
        c = Number(start.col) - 1;
      sheet.config!.merge![r + "_" + c] = {
        r,
        c,
        rs: Number(end.row) - r,
        cs: Number(end.col) - c,
      };
    }
    return sheet;
  });
}
function compact(sheet: Sheet): Sheet {
  const { data, celldata, config, id, name } = sheet;
  const cells = data
    ? data.flatMap((row, r) => row.flatMap((v, c) => (v ? [{ r, c, v }] : [])))
    : celldata;
  return {
    id,
    name,
    config,
    celldata: cells,
    hide: sheet.hide,
    color: sheet.color,
    images: sheet.images,
    dataVerification: sheet.dataVerification as
      Record<string, unknown> | undefined,
    hyperlink: sheet.hyperlink,
    luckysheet_conditionformat_save: sheet.luckysheet_conditionformat_save,
    luckysheet_alternateformat_save: sheet.luckysheet_alternateformat_save,
    filter: sheet.filter as Record<string, unknown> | undefined,
    filter_select: sheet.filter_select,
    frozen: sheet.frozen,
  };
}
export async function openEditor(
  options: OfficeEditorOptions,
): Promise<OfficeEditor> {
  const bytes = fileBytes(options.snapshot, "xlsxBytes");
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes.buffer);
  const data =
    structuredClone(options.snapshot.grids as Sheet[] | undefined) ??
    importSheets(book);
  // 旧草稿未记录隐藏状态。恢复时沿用原工作簿的可见性与活动页。
  for (const sheet of data) {
    const source = book.getWorksheet(Number(sheet.id));
    if (source && source.state !== "visible") sheet.hide = 1;
  }
  const activeId = book.worksheets[book.views?.[0]?.activeTab ?? 0]?.id;
  const active =
    data.find((s) => !s.hide && s.id === String(activeId)) ??
    data.find((s) => !s.hide);
  for (const sheet of data) sheet.status = sheet === active ? 1 : 0;
  const root = createRoot(options.container),
    ref = createRef<WorkbookInstance>();
  if (exceedsGridBudget(data)) {
    root.render(createElement(SparseSheetPreview, { sheets: data }));
    return {
      previewOnly: true,
      snapshot: () => options.snapshot,
      quote: () => "",
      undo: () => Promise.resolve(false),
      flush: async () => {},
      dispose: () => root.unmount(),
      setDarkMode: () => {},
    };
  }
  const charts = readCharts(bytes);
  let sheets = data;
  let drawings: ReturnType<typeof chartPainter> = [];
  let painted: Sheet | undefined;
  let currentSheet: Sheet | undefined;

  const hooks: Settings["hooks"] = {
    afterRenderCell(_cell, info, ctx) {
      if ((info.row === 0 && info.column === 0) || !currentSheet)
        currentSheet = ref.current?.getSheet();
      const sheet = currentSheet;
      if (!sheet) return;
      if (painted !== sheet) {
        drawings = chartPainter(charts, sheets, sheet);
        painted = sheet;
      }
      for (const drawing of drawings) {
        const { chart } = drawing;
        if (
          info.row < chart.from.row ||
          info.row > chart.to.row ||
          info.column < chart.from.col ||
          info.column > chart.to.col
        )
          continue;
        let cx = info.startX + chart.from.dx,
          cy = info.startY + chart.from.dy;
        for (let i = chart.from.col; i < info.column; i++)
          cx -= sheet.config?.columnlen?.[i] ?? 72;
        for (let i = chart.from.row; i < info.row; i++)
          cy -= sheet.config?.rowlen?.[i] ?? 20;
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          info.startX,
          info.startY,
          info.endX - info.startX,
          info.endY - info.startY,
        );
        ctx.clip();
        ctx.translate(cx, cy);
        drawing.paint(ctx);
        ctx.restore();
      }
    },
    afterActivateSheet() {
      currentSheet = undefined;
      painted = undefined;
    },
  };
  flushSync(() =>
    root.render(
      createElement(Workbook, {
        ref,
        data,
        lang: "zh",
        defaultColWidth: 72,
        defaultRowHeight: 20,
        allowEdit: !options.isReadOnly,
        hooks,
        onChange(next) {
          sheets = next;
          currentSheet = next.find((s) => s.status === 1) ?? next[0];
          painted = undefined;
        },
        onOp(ops) {
          if (
            !options.isReadOnly &&
            ops.some(
              (op) =>
                ![
                  "luckysheet_select_save",
                  "status",
                  "scrollLeft",
                  "scrollTop",
                ].includes(String(op.path[0])),
            )
          )
            options.onChange();
        },
      }),
    ),
  );

  function selection() {
    const api = ref.current,
      sel = api?.getSelection()?.[0],
      sheet = api?.getSheet();
    if (
      !api ||
      !sel ||
      !sheet ||
      sel.row[0] !== sel.row[1] ||
      sel.column[0] !== sel.column[1]
    )
      return;
    const row = sel.row[0]!,
      col = sel.column[0]!,
      address = api.getSelectionCoordinates()[0],
      id = sheet.id;
    const old: unknown = api.getCellValue(row, col, { id });
    return {
      description:
        sheet.name +
        "!" +
        address +
        " = " +
        (typeof old === "string" ||
        typeof old === "boolean" ||
        typeof old === "number"
          ? String(old)
          : ""),
      apply(text: string) {
        flushSync(() =>
          api.setCellValue(
            row,
            col,
            typeof old === "number" &&
              text.trim() &&
              Number.isFinite(Number(text))
              ? Number(text)
              : text,
            { id },
          ),
        );
      },
    };
  }
  return {
    target: selection,
    quote: () => selection()?.description ?? "",
    snapshot: () => ({
      xlsxBytes: options.snapshot.xlsxBytes,
      grids: structuredClone(
        (ref.current?.getAllSheets() ?? sheets).map(compact),
      ),
    }),
    flush: async () => {},
    undo() {
      const before = sheets;
      flushSync(() => ref.current?.handleUndo());
      return Promise.resolve(before !== sheets);
    },
    dispose: () => root.unmount(),
    setDarkMode: (dark) =>
      options.container.classList.toggle("office-sheet-dark", dark),
  };
}
