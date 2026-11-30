import { describe, it, expect, vi } from "vitest";
import { WorksheetCharts } from "../../../src/plugins/office/editors/sheetCharts.ts";
describe("工作表原位图表", () => {
  it.each(["sheetTransform", "axisAlignSheetTransform"])(
    "按导入或重开后的 %s 定位，按当前数据重绘并恢复",
    (key) => {
      const anchor = {
        from: { row: 1, column: 1, rowOffset: 3, columnOffset: 4 },
        to: { row: 5, column: 5, rowOffset: 6, columnOffset: 8 },
      };
      const drawing = { sheet: { data: { graph: { [key]: anchor } } } };
      const chart = {
        sheet: [
          {
            id: "graph",
            chartType: 4,
            context: { seriesIndexes: [1], categoryIndexes: [0] },
            rangeInfo: {
              rangeInfo: {
                subUnitId: "sheet",
                range: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
              },
            },
          },
        ],
      };
      const renderer = new WorksheetCharts([
        { name: "SHEET_DRAWING_PLUGIN", data: JSON.stringify(drawing) },
        { name: "SHEET_CHART_PLUGIN", data: JSON.stringify(chart) },
      ]);
      const fillRect =
        vi.fn<(x: number, y: number, w: number, h: number) => void>();
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        strokeRect: vi.fn(),
        fillRect,
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
      };
      let first = 10,
        id = "sheet";
      const skeleton = {
        worksheet: {
          getSheetId: () => id,
          getCell: (r: number, c: number) => ({
            v: c === 0 ? "类别" : r === 0 ? first : 20,
          }),
        },
        columnWidthAccumulation: [50, 100, 150, 200, 250],
        rowHeightAccumulation: [25, 50, 75, 100, 125],
      };
      function draw() {
        fillRect.mockClear();
        renderer.draw(
          ctx as unknown as Parameters<typeof renderer.draw>[0],
          { scaleX: 1, scaleY: 1 },
          skeleton as unknown as Parameters<typeof renderer.draw>[2],
        );
        return [...fillRect.mock.calls];
      }
      const initial = draw();
      expect(initial[0]).toEqual([54, 28, 204, 103]);
      first = 20;
      const changed = draw();
      expect(changed[1]![3]).toBe(initial[1]![3] * 2);
      first = 10;
      expect(draw()).toEqual(initial);
      id = "other";
      expect(draw()).toHaveLength(0);
    },
  );
});
