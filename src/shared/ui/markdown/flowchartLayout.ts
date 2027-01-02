type Shape = "rect" | "round" | "pill" | "diamond" | "circle";
type Line = "solid" | "dashed" | "thick";
type Node = { id: string; label: string; shape: Shape; group?: string };
type Edge = {
  from: string;
  to: string;
  label: string;
  line: Line;
  arrow: boolean;
};
type Graph = {
  horizontal: boolean;
  nodes: Node[];
  groups: Map<string, string>;
  edges: Edge[];
};
type Size = { width: number; height: number };
type Box = Size & { x: number; y: number };

const nodeId = /^[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/u;
const shapes: readonly [Shape, RegExp][] = [
  ["pill", /^\(\[([^[\]]+)\]\)/u],
  ["circle", /^\(\(([^()]+)\)\)/u],
  ["diamond", /^\{([^{}]+)\}/u],
  ["round", /^\(([^()]+)\)/u],
  ["rect", /^\[([^[\]]+)\]/u],
];
const unquote = (label: string) => label.trim().replace(/^"([^"]*)"$/u, "$1");

function takeNode(source: string) {
  const id = source.match(nodeId)?.[0];
  if (!id) return null;
  const rest = source.slice(id.length);
  for (const [shape, pattern] of shapes) {
    const match = rest.match(pattern);
    if (match)
      return {
        id,
        shape,
        label: unquote(match[1]!),
        rest: rest.slice(match[0].length),
      };
  }
  return { id, shape: "rect" as const, label: undefined, rest };
}

function parseFlowchart(code: string): Graph | null {
  const lines = code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("%%"));
  const direction = lines
    .shift()
    ?.match(/^(?:flowchart|graph)\s+(TD|TB|LR)\s*;?$/iu)?.[1]
    ?.toUpperCase();
  if (!direction) return null;
  const nodes = new Map<string, Node>();
  const groups = new Map<string, string>();
  const edges: Edge[] = [];
  let group: string | undefined;
  const remember = (entry: NonNullable<ReturnType<typeof takeNode>>) => {
    const existing = nodes.get(entry.id);
    if (entry.label === undefined && (existing || groups.has(entry.id)))
      return true;
    if (
      groups.has(entry.id) ||
      (existing?.group && group && existing.group !== group)
    )
      return false;
    nodes.set(entry.id, {
      id: entry.id,
      label: entry.label ?? entry.id,
      shape: entry.shape,
      group: group ?? existing?.group,
    });
    return true;
  };
  for (const line of lines) {
    if (line === "end") {
      if (!group) return null;
      group = undefined;
      continue;
    }
    const stage = line.match(
      /^subgraph\s+([\p{L}\p{N}_-]+)(?:\s*\[([^[\]]+)\])?$/u,
    );
    if (stage) {
      if (group || groups.has(stage[1]!) || nodes.has(stage[1]!)) return null;
      group = stage[1]!;
      groups.set(group, unquote(stage[2] ?? group));
      continue;
    }
    let from = takeNode(line.replace(/;$/u, ""));
    if (!from || !remember(from)) return null;
    // Mermaid 指令可以包含节点名。单独的裸标识也只接受已声明的节点。
    if (
      from.label === undefined &&
      !from.rest.trim() &&
      !edges.some((edge) => edge.to === from?.id || edge.from === from?.id)
    )
      return null;
    while (from.rest.trim()) {
      const match = from.rest
        .trimStart()
        .match(
          /^(?:--\s+(.+?)\s+-->|-\.\s+(.+?)\s+\.->|==\s+(.+?)\s+==>|(-\.->|==>|-->|---))(?:\s*\|([^|]+)\|)?\s*/u,
        );
      if (!match) return null;
      const to = takeNode(from.rest.trimStart().slice(match[0].length));
      if (!to || !remember(to)) return null;
      const lineType =
        match[2] || match[4] === "-.->"
          ? "dashed"
          : match[3] || match[4] === "==>"
            ? "thick"
            : "solid";
      const label = unquote(match[5] ?? match[1] ?? match[2] ?? match[3] ?? "");
      edges.push({
        from: from.id,
        to: to.id,
        label,
        line: lineType,
        arrow: match[4] !== "---",
      });
      from = to;
    }
  }
  if (group || nodes.size === 0 || nodes.size > 200 || edges.length > 320)
    return null;
  if (
    [...groups.keys()].some(
      (id) => ![...nodes.values()].some((node) => node.group === id),
    )
  )
    return null;
  return {
    horizontal: direction === "LR",
    nodes: [...nodes.values()],
    groups,
    edges,
  };
}

function arrange(
  sizes: Map<string, Size>,
  edges: readonly Edge[],
  horizontal: boolean,
) {
  const outgoing = new Map<string, Edge[]>();
  for (const edge of edges) {
    if (!sizes.has(edge.from) || !sizes.has(edge.to)) continue;
    const entries = outgoing.get(edge.from) ?? [];
    entries.push(edge);
    outgoing.set(edge.from, entries);
  }
  const active = new Set<string>();
  const visited = new Set<string>();
  const order: string[] = [];
  const returnEdges = new Set<Edge>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    active.add(id);
    for (const edge of outgoing.get(id) ?? []) {
      if (active.has(edge.to)) returnEdges.add(edge);
      else visit(edge.to);
    }
    active.delete(id);
    order.push(id);
  };
  for (const id of sizes.keys()) visit(id);
  const ranks = new Map<string, number>();
  for (const id of order.reverse()) {
    for (const edge of outgoing.get(id) ?? []) {
      if (!returnEdges.has(edge))
        ranks.set(
          edge.to,
          Math.max(ranks.get(edge.to) ?? 0, (ranks.get(id) ?? 0) + 1),
        );
    }
  }
  const bands: string[][] = [];
  for (const id of sizes.keys()) (bands[ranks.get(id) ?? 0] ??= []).push(id);
  const main = (size: Size) => (horizontal ? size.width : size.height);
  const cross = (size: Size) => (horizontal ? size.height : size.width);
  const gap = 28;
  const crossExtent = Math.max(
    0,
    ...bands.map((band) =>
      band.reduce((sum, id) => sum + cross(sizes.get(id)!) + gap, -gap),
    ),
  );
  const boxes = new Map<string, Box>();
  let advance = 0;
  for (const band of bands) {
    const breadth = band.reduce(
      (sum, id) => sum + cross(sizes.get(id)!) + gap,
      -gap,
    );
    const depth = Math.max(...band.map((id) => main(sizes.get(id)!)));
    let across = (crossExtent - breadth) / 2;
    for (const id of band) {
      const size = sizes.get(id)!;
      const along = advance + (depth - main(size)) / 2;
      boxes.set(id, {
        ...size,
        x: horizontal ? along : across,
        y: horizontal ? across : along,
      });
      across += cross(size) + gap;
    }
    advance += depth + 56;
  }
  const mainExtent = Math.max(0, advance - 56);
  return {
    boxes,
    width: horizontal ? mainExtent : crossExtent,
    height: horizontal ? crossExtent : mainExtent,
  };
}

const xml = (value: string) =>
  value.replace(/[&<>"']/gu, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
const metric = (label: string, font: number) =>
  [...label].reduce(
    (sum, char) => sum + (char.codePointAt(0)! < 128 ? 0.62 : 1),
    0,
  ) * font;
const move = (box: Box, x: number, y: number) => ({
  ...box,
  x: box.x + x,
  y: box.y + y,
});
const cx = (box: Box) => box.x + box.width / 2;
const cy = (box: Box) => box.y + box.height / 2;

function labelLines(label: string) {
  const explicit = label.split(/<br\s*\/?>/iu);
  if (explicit.length > 1) return explicit;
  const semantic = label.match(/^([a-z\d]+(?:[-_][a-z\d]+)+)\s+(.+)$/iu);
  return semantic ? [semantic[1]!, semantic[2]!] : [label];
}

type FlowchartPaint =
  | "ink"
  | "muted"
  | "line"
  | "node"
  | "stage"
  | "border"
  | "amber"
  | "pass"
  | "fail";

export function renderFlowchartSvg(
  code: string,
  colors: Record<FlowchartPaint, string>,
  fontSize: number,
): string | null {
  const graph = parseFlowchart(code);
  if (!graph) return null;
  const font = Math.min(24, Math.max(12, fontSize));
  const lines = new Map(
    graph.nodes.map((node) => [node.id, labelLines(node.label)]),
  );
  const sizes = new Map(
    graph.nodes.map((node) => {
      const texts = lines.get(node.id)!;
      const width = Math.max(
        98,
        ...texts.map((value) => metric(value, font) + 32),
      );
      const height = Math.max(44, texts.length * (font + 4) + 18);
      if (node.shape === "circle") {
        const side = Math.ceil(Math.hypot(width - 14, height - 6));
        return [node.id, { width: side, height: side }];
      }
      return [
        node.id,
        {
          width: node.shape === "diamond" ? width * 1.52 : width,
          height: node.shape === "diamond" ? height * 1.35 : height,
        },
      ];
    }),
  );
  const owners = new Map(
    graph.nodes.map((node) => [node.id, node.group ?? node.id]),
  );
  const outer = new Map<string, Size>();
  const inner = new Map<string, ReturnType<typeof arrange>>();
  const stageTop = font + 22;
  for (const [id, label] of graph.groups) {
    const members = new Map(
      graph.nodes
        .filter((node) => node.group === id)
        .map((node) => [node.id, sizes.get(node.id)!]),
    );
    const layout = arrange(members, graph.edges, graph.horizontal);
    inner.set(id, layout);
    outer.set(id, {
      width: Math.max(layout.width + 38, metric(label, font) + 36),
      height: layout.height + stageTop + 18,
    });
  }
  for (const node of graph.nodes)
    if (!node.group) outer.set(node.id, sizes.get(node.id)!);
  const outerEdges = graph.edges.flatMap((edge) => {
    const from = owners.get(edge.from) ?? edge.from;
    const to = owners.get(edge.to) ?? edge.to;
    return from === to ? [] : [{ ...edge, from, to }];
  });
  const layout = arrange(outer, outerEdges, graph.horizontal);
  const boxes = new Map(
    [...layout.boxes].map(([id, box]) => [id, move(box, 20, 18)]),
  );
  for (const [id, group] of inner) {
    const box = boxes.get(id)!;
    for (const [node, child] of group.boxes)
      boxes.set(
        node,
        move(child, box.x + (box.width - group.width) / 2, box.y + stageTop),
      );
  }
  const escapedFont =
    "Plus Jakarta Sans Variable,Noto Sans SC,Noto Sans CJK SC,Microsoft YaHei UI,system-ui,sans-serif";
  const groupSvg = [...graph.groups].map(([id, label]) => {
    const b = boxes.get(id)!;
    return (
      '<g data-stage=""><rect x="' +
      b.x +
      '" y="' +
      b.y +
      '" width="' +
      b.width +
      '" height="' +
      b.height +
      '" rx="12" fill="' +
      colors.stage +
      '" stroke="' +
      colors.border +
      '" stroke-dasharray="5 4"/><text x="' +
      (b.x + 13) +
      '" y="' +
      (b.y + font + 9) +
      '" fill="' +
      colors.muted +
      '" font-weight="600">' +
      xml(label) +
      "</text></g>"
    );
  });

  let returnLane = 0;
  const horizontal = graph.horizontal;
  const edgeSvg = graph.edges.map((edge) => {
    const a = boxes.get(edge.from)!;
    const b = boxes.get(edge.to)!;
    const normal = horizontal
      ? a.x + a.width + 2 < b.x
      : a.y + a.height + 2 < b.y;
    const color = /\b(?:fail|blocked)\b|失败|回退/iu.test(edge.label)
      ? colors.fail
      : /\bpass\b|通过/iu.test(edge.label)
        ? colors.pass
        : colors.line;
    const stroke = edge.line === "thick" ? 3 : 1.5;
    let d: string;
    let ex: number, ey: number, lx: number, ly: number;
    let arrow: string;
    if (normal && horizontal) {
      [ex, ey, lx, ly] = [
        b.x,
        cy(b),
        (a.x + a.width + b.x) / 2,
        (cy(a) + cy(b)) / 2 - 9,
      ];
      d =
        "M" +
        (a.x + a.width) +
        "," +
        cy(a) +
        " C" +
        lx +
        "," +
        cy(a) +
        " " +
        lx +
        "," +
        ey +
        " " +
        ex +
        "," +
        ey;
      arrow =
        ex +
        "," +
        ey +
        " " +
        (ex - 8) +
        "," +
        (ey - 4) +
        " " +
        (ex - 8) +
        "," +
        (ey + 4);
    } else if (normal) {
      [ex, ey, lx, ly] = [
        cx(b),
        b.y,
        (cx(a) + cx(b)) / 2 + 10,
        (a.y + a.height + b.y) / 2,
      ];
      d =
        "M" +
        cx(a) +
        "," +
        (a.y + a.height) +
        " C" +
        cx(a) +
        "," +
        ly +
        " " +
        ex +
        "," +
        ly +
        " " +
        ex +
        "," +
        ey;
      arrow =
        ex +
        "," +
        ey +
        " " +
        (ex - 4) +
        "," +
        (ey - 8) +
        " " +
        (ex + 4) +
        "," +
        (ey - 8);
    } else if (horizontal) {
      const lane = layout.height + 44 + returnLane++ * 18;
      const sx = cx(a) + (edge.from === edge.to ? 10 : 0);
      [ex, ey, lx, ly] = [
        cx(b) - (edge.from === edge.to ? 10 : 0),
        b.y + b.height,
        (sx + cx(b)) / 2,
        lane - 5,
      ];
      d =
        "M" + sx + "," + (a.y + a.height) + " V" + lane + " H" + ex + " V" + ey;
      arrow =
        ex +
        "," +
        ey +
        " " +
        (ex - 4) +
        "," +
        (ey + 8) +
        " " +
        (ex + 4) +
        "," +
        (ey + 8);
    } else {
      const lane = layout.width + 46 + returnLane++ * 18;
      const sy = cy(a) + (edge.from === edge.to ? 10 : 0);
      [ex, ey, lx, ly] = [
        b.x + b.width,
        cy(b) - (edge.from === edge.to ? 10 : 0),
        lane + 5,
        (sy + cy(b)) / 2,
      ];
      d =
        "M" + (a.x + a.width) + "," + sy + " H" + lane + " V" + ey + " H" + ex;
      arrow =
        ex +
        "," +
        ey +
        " " +
        (ex + 8) +
        "," +
        (ey - 4) +
        " " +
        (ex + 8) +
        "," +
        (ey + 4);
    }
    const label = edge.label
      ? '<text x="' +
        lx +
        '" y="' +
        ly +
        '" fill="' +
        color +
        '" font-size="' +
        (font - 1) +
        '" stroke="' +
        colors.node +
        '" stroke-width="5" stroke-linejoin="round" paint-order="stroke" text-anchor="' +
        (horizontal ? "middle" : "start") +
        '">' +
        xml(edge.label) +
        "</text>"
      : "";
    return (
      '<g data-edge="' +
      edge.line +
      '"' +
      (normal ? "" : ' data-return=""') +
      '><path d="' +
      d +
      '" fill="none" stroke="' +
      color +
      '" stroke-width="' +
      stroke +
      '" stroke-linejoin="round"' +
      (edge.line === "dashed" ? ' stroke-dasharray="5 4"' : "") +
      "/>" +
      (edge.arrow
        ? '<polygon points="' + arrow + '" fill="' + color + '"/>'
        : "") +
      label +
      "</g>"
    );
  });
  const nodesSvg = graph.nodes.map((node) => {
    const b = boxes.get(node.id)!;
    const gate = /(?:\bgate\b|门禁)/iu.test(node.label);
    const paint =
      ' fill="' +
      colors.node +
      '" stroke="' +
      (gate ? colors.amber : colors.border) +
      '" stroke-width="' +
      (gate ? 2 : 1.25) +
      '"';
    const shape =
      node.shape === "diamond"
        ? '<polygon points="' +
          cx(b) +
          "," +
          b.y +
          " " +
          (b.x + b.width) +
          "," +
          cy(b) +
          " " +
          cx(b) +
          "," +
          (b.y + b.height) +
          " " +
          b.x +
          "," +
          cy(b) +
          '"' +
          paint +
          "/>"
        : node.shape === "circle"
          ? '<circle cx="' +
            cx(b) +
            '" cy="' +
            cy(b) +
            '" r="' +
            b.width / 2 +
            '"' +
            paint +
            "/>"
          : '<rect x="' +
            b.x +
            '" y="' +
            b.y +
            '" width="' +
            b.width +
            '" height="' +
            b.height +
            '" rx="' +
            (node.shape === "pill"
              ? b.height / 2
              : node.shape === "round"
                ? 10
                : 1) +
            '"' +
            paint +
            "/>";
    const texts = lines.get(node.id)!;
    const text = texts
      .map(
        (value, index) =>
          '<text x="' +
          cx(b) +
          '" y="' +
          (cy(b) +
            font * 0.32 +
            (index - (texts.length - 1) / 2) * (font + 4)) +
          '" text-anchor="middle" fill="' +
          (index > 0 ? colors.muted : colors.ink) +
          '"' +
          (texts.length > 1 && index === 0
            ? ' font-family="JetBrains Mono Variable,Consolas,monospace" font-weight="700"'
            : "") +
          ">" +
          xml(value) +
          "</text>",
      )
      .join("");
    return (
      '<g data-node-shape="' +
      node.shape +
      '"' +
      (gate ? ' data-gate=""' : "") +
      ">" +
      shape +
      text +
      "</g>"
    );
  });
  const labels = Math.max(
    0,
    ...graph.edges.map((edge) => metric(edge.label, font)),
  );
  const width = Math.ceil(
    layout.width +
      40 +
      (horizontal ? labels / 2 : labels + returnLane * 18 + 12),
  );
  const height = Math.ceil(
    layout.height + 36 + (horizontal ? returnLane * 18 + 16 : 0),
  );
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" data-flowchart="" viewBox="0 0 ' +
    width +
    " " +
    height +
    '" width="' +
    width +
    '" height="' +
    height +
    '" font-family="' +
    escapedFont +
    '" font-size="' +
    font +
    '" role="img" aria-label="流程图">' +
    groupSvg.join("") +
    edgeSvg.join("") +
    nodesSvg.join("") +
    "</svg>"
  );
}
