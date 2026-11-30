import { unzipSync, strFromU8 } from "fflate";
import type { Sheet } from "@fortune-sheet/core";

type Corner = { row: number; col: number; dx: number; dy: number };
interface Series {
  name: string;
  categories: string;
  values: string;
  color: string;
}
interface Chart {
  from: Corner;
  to: Corner;
  title: string;
  series: Series[];
}

export function readCharts(bytes: Uint8Array): Map<string, Chart[]> {
  const zip = unzipSync(bytes, {
    filter: (e) =>
      /^xl\/(workbook\.xml|(_rels|worksheets|drawings|charts)\/.*\.(rels|xml))$/.test(
        e.name,
      ),
  });
  const parse = (path: string) =>
    zip[path] &&
    new DOMParser().parseFromString(strFromU8(zip[path]), "application/xml");
  const all = (node: Document | Element, tag: string) =>
    Array.from(node.getElementsByTagNameNS("*", tag));
  const content = (node: Element, tag: string) =>
    all(node, tag)[0]?.textContent ?? "";
  function related(path: string, node: Element) {
    const [dir, name] = [
      path.slice(0, path.lastIndexOf("/") + 1),
      path.slice(path.lastIndexOf("/") + 1),
    ];
    const rels = parse(dir + "_rels/" + name + ".rels");
    const rel =
      rels &&
      all(rels, "Relationship").find(
        (r) => r.getAttribute("Id") === node.getAttribute("r:id"),
      );
    const target = rel?.getAttribute("Target");
    if (!target || rel?.getAttribute("TargetMode") === "External") return;
    return new URL(target, "https://package.invalid/" + path).pathname.slice(1);
  }
  const result = new Map<string, Chart[]>();
  const book = parse("xl/workbook.xml");
  if (!book) return result;
  for (const sheet of all(book, "sheet")) {
    const charts: Chart[] = [];
    result.set(sheet.getAttribute("name")!, charts);
    const part = related("xl/workbook.xml", sheet),
      xml = part && parse(part);
    if (!xml || !part) continue;
    for (const node of all(xml, "drawing")) {
      const path = related(part, node),
        drawing = path && parse(path);
      if (!drawing || !path) continue;
      for (const anchor of all(drawing, "twoCellAnchor")) {
        const ref = all(anchor, "chart")[0],
          file = ref && related(path, ref),
          chart = file && parse(file);
        const bars = chart && all(chart, "barChart")[0];
        if (!chart || !bars) continue;
        const corner = (tag: string): Corner => {
          const pos = all(anchor, tag)[0]!;
          return {
            row: Number(content(pos, "row")),
            col: Number(content(pos, "col")),
            dx: Number(content(pos, "colOff")) / 9525,
            dy: Number(content(pos, "rowOff")) / 9525,
          };
        };
        const series = all(bars, "ser").map((s, i) => {
          const cat = all(s, "cat")[0],
            val = all(s, "val")[0],
            name = all(s, "tx")[0];
          return {
            name: name ? content(name, "v") : "",
            categories: cat ? content(cat, "f") : "",
            values: val ? content(val, "f") : "",
            color:
              all(s, "srgbClr")[0]?.getAttribute("val") ??
              ["5385af", "89a7bd"][i % 2]!,
          };
        });
        const title = all(chart, "title")[0];
        charts.push({
          from: corner("from"),
          to: corner("to"),
          title: title
            ? all(title, "t")
                .map((t) => t.textContent)
                .join("")
            : "",
          series,
        });
      }
    }
  }
  return result;
}
function coordinates(ref: string) {
  const match = /^(.+)!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(ref);
  if (!match) return;
  const col = (letters: string) =>
    [...letters].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0) - 1;
  return {
    name: match[1]!.replace(/^'|'$/g, "").replaceAll("''", "'"),
    r: Number(match[3]) - 1,
    c: col(match[2]!),
    endR: Number(match[5] ?? match[3]) - 1,
    endC: col(match[4] ?? match[2]!),
  };
}
export function chartPainter(
  charts: ReturnType<typeof readCharts>,
  sheets: Sheet[],
  active: Sheet,
) {
  const column = (i: number) => active.config?.columnlen?.[i] ?? 72;
  const row = (i: number) => active.config?.rowlen?.[i] ?? 20;
  const sum = (n: number, size: (i: number) => number) => {
    let total = 0;
    for (let i = 0; i < n; i++) total += size(i);
    return total;
  };
  const range = (formula: string) => {
    const span = coordinates(formula),
      sheet = span && sheets.find((s) => s.name === span.name);
    if (!span || !sheet) return [];
    const values = [];
    const rows = sheet.data ?? [];
    for (let r = span.r; r <= Math.min(span.endR, rows.length - 1); r++) {
      const row = rows[r] ?? [];
      for (let c = span.c; c <= Math.min(span.endC, row.length - 1); c++)
        values.push(row[c]?.v);
    }
    return values;
  };
  return (charts.get(active.name) ?? []).map((chart) => {
    const x = sum(chart.from.col, column) + chart.from.dx,
      y = sum(chart.from.row, row) + chart.from.dy;
    const w = sum(chart.to.col, column) + chart.to.dx - x,
      h = sum(chart.to.row, row) + chart.to.dy - y;
    const values = chart.series.map((s) =>
        range(s.values).map((v) => Number(v) || 0),
      ),
      labels = range(chart.series[0]?.categories ?? "");
    const count = Math.max(1, ...values.map((s) => s.length)),
      low = values.reduce(
        (min, row) => row.reduce((a, b) => Math.min(a, b), min),
        0,
      ),
      high = values.reduce(
        (max, row) => row.reduce((a, b) => Math.max(a, b), max),
        0,
      );
    const plotY = (n: number) =>
      28 + ((high - n) * (h - 68)) / (high - low || 1);
    return {
      chart,
      x,
      y,
      w,
      h,
      paint(ctx: CanvasRenderingContext2D) {
        ctx.fillStyle = "white";
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = "#d6d9df";
        ctx.strokeRect(0, 0, w, h);
        ctx.fillStyle = "#444";
        ctx.textAlign = "center";
        ctx.font = "14px sans-serif";
        ctx.fillText(chart.title, w / 2, 20);
        const step = (w - 48) / count,
          bar = (step * 0.72) / (values.length || 1);
        ctx.font = "11px sans-serif";
        for (let i = 0; i < 5; i++) {
          const v = low + ((high - low) * i) / 4;
          const py = plotY(v);
          ctx.fillStyle = "#666";
          ctx.fillText(String(Math.round(v * 100) / 100), 16, py + 3);
          ctx.fillStyle = "#ddd";
          ctx.fillRect(32, py, w - 44, 1);
        }
        values.forEach((series, j) => {
          ctx.fillStyle = "#" + chart.series[j]!.color;
          series.forEach((v, i) =>
            ctx.fillRect(
              32 + (i + 0.14) * step + j * bar,
              Math.min(plotY(v), plotY(0)),
              bar,
              Math.abs(plotY(v) - plotY(0)),
            ),
          );
        });
        ctx.fillStyle = "#444";
        labels.forEach((v, i) =>
          ctx.fillText(String(v ?? ""), 32 + (i + 0.5) * step, h - 22, step),
        );
        chart.series.forEach((s, i) => {
          const px = ((i + 0.5) * w) / chart.series.length;
          ctx.fillStyle = "#" + s.color;
          ctx.fillRect(px - 24, h - 13, 8, 8);
          ctx.fillStyle = "#444";
          ctx.fillText(s.name, px + 6, h - 6);
        });
      },
    };
  });
}
