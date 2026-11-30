import {
  SheetExtension,
  type SpreadsheetSkeleton,
  type UniverRenderingContext,
} from "@univerjs/engine-render";
import type { IScale, IWorkbookData, IRange } from "@univerjs/core";

import { defaultTheme } from "@univerjs/presets";
interface Corner {
  row: number;
  column: number;
  rowOffset: number;
  columnOffset: number;
}
interface ChartSpec {
  id: string;
  chartType: number;
  context: { seriesIndexes: number[]; categoryIndexes: number[] };
  style?: {
    titles?: { title?: { content?: string } };
    seriesStyleMap?: Record<string, { color?: string }>;
  };
  rangeInfo?: {
    isRowDirection?: boolean;
    rangeInfo?: { range: IRange; subUnitId: string };
    header?: { titles?: { values?: Record<string, { value?: string }> } };
  };
}
interface Drawing {
  sheetTransform?: { from: Corner; to: Corner };
  axisAlignSheetTransform?: { from: Corner; to: Corner };
}
export const chartResource = "SHEET_CHART_PLUGIN";
export class WorksheetCharts extends SheetExtension {
  override uKey = "aaw-office-column-charts";
  protected override Z_INDEX = 100;
  private readonly charts: Record<string, ChartSpec[]>;
  private readonly drawings: Record<string, { data: Record<string, Drawing> }>;
  constructor(resources: IWorkbookData["resources"]) {
    super();
    const get = <T>(name: string): T =>
      JSON.parse(resources?.find((r) => r.name === name)?.data || "{}") as T;
    this.charts = get(chartResource);
    this.drawings = get("SHEET_DRAWING_PLUGIN");
  }
  override draw(
    ctx: UniverRenderingContext,
    _scale: IScale,
    skeleton: SpreadsheetSkeleton,
  ) {
    const sheet = skeleton.worksheet,
      id = sheet.getSheetId();
    for (const chart of this.charts[id] ?? []) {
      const drawing = this.drawings[id]?.data[chart.id];
      const anchor =
        drawing?.sheetTransform ?? drawing?.axisAlignSheetTransform;
      const ref = chart.rangeInfo?.rangeInfo;
      if (!anchor || !ref || ref.subUnitId !== id || chart.chartType !== 4)
        continue;
      const point = (c: Corner) =>
        [
          (skeleton.columnWidthAccumulation[c.column - 1] ?? 0) +
            c.columnOffset,
          (skeleton.rowHeightAccumulation[c.row - 1] ?? 0) + c.rowOffset,
        ] as const;
      const [x, y] = point(anchor.from),
        [right, bottom] = point(anchor.to),
        w = right - x,
        h = bottom - y;
      if (w < 40 || h < 40) continue;
      const range = ref.range,
        across = chart.rangeInfo?.isRowDirection;
      const cell = (category: number, series: number) =>
        sheet.getCell(
          range.startRow + (across ? series : category),
          range.startColumn + (across ? category : series),
        )?.v;
      const count = across
        ? range.endColumn - range.startColumn + 1
        : range.endRow - range.startRow + 1;
      const series = chart.context.seriesIndexes,
        category = chart.context.categoryIndexes[0];
      if (!series?.length || !count || count > 10000) continue;
      const values = Array.from({ length: count }, (_, i) =>
        series.map((s) => Number(cell(i, s)) || 0),
      );
      let lo = 0,
        hi = 0;
      for (const row of values)
        for (const v of row) {
          lo = Math.min(v, lo);
          hi = Math.max(v, hi);
        }
      const plotW = w - 50,
        plotH = h - 72,
        step = plotW / count,
        bar = (step * 0.72) / series.length;
      const line = (n: number) => y + 32 + (plotH * (hi - n)) / (hi - lo || 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.fillStyle = "white";
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = defaultTheme.gray[300];
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = defaultTheme.gray[800];
      ctx.textAlign = "center";
      ctx.font = "16px sans-serif";
      ctx.fillText(
        chart.style?.titles?.title?.content ?? "",
        x + w / 2,
        y + 21,
      );
      ctx.font = "11px sans-serif";
      for (let i = 0; i <= 4; i++) {
        const n = lo + ((hi - lo) * i) / 4,
          cy = line(n);
        ctx.strokeStyle = defaultTheme.gray[200];
        ctx.beginPath();
        ctx.moveTo(x + 32, cy);
        ctx.lineTo(right - 12, cy);
        ctx.stroke();
        ctx.fillStyle = defaultTheme.gray[600];
        ctx.fillText(String(Number(n.toFixed(1))), x + 15, cy + 3);
      }
      values.forEach((row, i) => {
        const left = x + 32 + i * step;
        row.forEach((v, j) => {
          ctx.fillStyle =
            chart.style?.seriesStyleMap?.[series[j]!]?.color ??
            defaultTheme.primary[500];
          ctx.fillRect(
            left + 0.14 * step + j * bar,
            Math.min(line(0), line(v)),
            bar,
            Math.abs(line(0) - line(v)),
          );
        });
        ctx.fillStyle = defaultTheme.gray[700];
        ctx.fillText(
          category === undefined
            ? String(i + 1)
            : String(cell(i, category) ?? ""),
          left + step / 2,
          bottom - 24,
          step,
        );
      });
      series.forEach((s, i) => {
        const lx = x + w / 2 + (i - (series.length - 1) / 2) * 65 - 20;
        ctx.fillStyle =
          chart.style?.seriesStyleMap?.[s]?.color ?? defaultTheme.primary[500];
        ctx.fillRect(lx, bottom - 13, 10, 8);
        ctx.fillStyle = defaultTheme.gray[700];
        ctx.textAlign = "left";
        ctx.fillText(
          chart.rangeInfo?.header?.titles?.values?.[s]?.value ?? String(s),
          lx + 14,
          bottom - 6,
        );
      });
      ctx.restore();
    }
  }
}
