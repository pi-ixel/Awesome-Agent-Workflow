import { it, expect, vi } from "vitest";
import type { Sheet } from "@fortune-sheet/core";
import { chartPainter } from "../../../src/plugins/office/editors/sheetCharts.ts";

it("用工作表锚点和实时单元格绘图，撤销后恢复原图", () => {
  const sheet: Sheet = { name: "项目", data: [[{ v: 10 }], [{ v: 20 }]] };
  const charts = new Map([
    [
      "项目",
      [
        {
          from: { row: 2, col: 1, dx: 4, dy: 3 },
          to: { row: 10, col: 4, dx: 0, dy: 0 },
          title: "进度",
          series: [
            {
              name: "完成",
              values: "项目!A1:A2",
              categories: "",
              color: "142030",
            },
          ],
        },
      ],
    ],
  ]);
  function draw() {
    const chart = chartPainter(charts, [sheet], sheet)[0]!;
    expect([chart.x, chart.y]).toEqual([76, 43]);
    const fillRect = vi.fn();
    chart.paint({
      fillRect,
      strokeRect: vi.fn(),
      fillText: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    return fillRect.mock.calls;
  }
  const original = draw();
  sheet.data![0]![0]!.v = 15;
  expect(draw()).not.toEqual(original);
  sheet.data![0]![0]!.v = 10;
  expect(draw()).toEqual(original);
});
