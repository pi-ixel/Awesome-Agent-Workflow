import { isDeepStrictEqual as equal } from "node:util";
import { posix } from "node:path";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { PDFDocument } from "pdf-lib";

class Unsupported extends Error {}
function requireMapping(condition) {
  if (!condition) throw new Unsupported();
}
function unchangedExcept(before, after, keys) {
  const omit = (value) =>
    Object.fromEntries(
      Object.entries(value ?? {}).filter(([key]) => !keys.includes(key)),
    );
  requireMapping(equal(omit(before), omit(after)));
}
const children = (node, name) =>
  Array.from(node.getElementsByTagNameNS("*", name));
function replaceText(paragraph, before, after) {
  if (before === after) return;
  const runs = children(paragraph, "t");
  requireMapping(runs.map((run) => run.textContent).join("") === before);
  let left = 0,
    right = before.length,
    end = after.length;
  while (left < right && left < end && before[left] === after[left]) left++;
  while (right > left && end > left && before[right - 1] === after[end - 1]) {
    right--;
    end--;
  }
  let offset = 0,
    inserted = false;
  for (const run of runs) {
    const value = run.textContent,
      limit = offset + value.length;
    if (limit >= left && offset <= right) {
      run.textContent =
        value.slice(0, Math.max(0, left - offset)) +
        (inserted ? "" : after.slice(left, end)) +
        value.slice(Math.max(0, right - offset));
      run.setAttributeNS(
        "http://www.w3.org/XML/1998/namespace",
        "xml:space",
        "preserve",
      );
      inserted = true;
    }
    offset = limit;
  }
  requireMapping(inserted);
}
function paragraphs(stream) {
  return stream.replace(/\r\n$/, "").split("\r");
}
function pptParagraphs(content) {
  const doc = new DOMParser().parseFromString(
    "<div>" + content + "</div>",
    "text/html",
  );
  const ps = children(doc, "p");
  const structure = (node) =>
    node.nodeType === 3
      ? "#"
      : [
          node.nodeName,
          Array.from(node.attributes ?? [], (a) => [a.name, a.value]),
          Array.from(node.childNodes, structure),
        ];
  return {
    text: ps.map((p) => p.textContent),
    structure: ps.map(structure),
  };
}
function chartCell(reference, index) {
  const match =
    /^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(
      reference,
    );
  if (!match) return;
  const [, quoted, plain, col, row, endCol, endRow] = match;
  if (endCol && endCol !== col && endRow !== row) return;
  let digits = 0;
  for (const c of col.toUpperCase())
    digits = digits * 26 + c.charCodeAt(0) - 64;
  const r = Number(row) + (endCol === col ? index : 0);
  digits += endCol !== col && endCol ? index : 0;
  let name = "";
  for (; digits; digits = Math.floor((digits - 1) / 26))
    name = String.fromCharCode(65 + ((digits - 1) % 26)) + name;
  return [quoted?.replaceAll("''", "'") ?? plain, name + r];
}
function writePackage(format, bytes, base, next) {
  const entries = unzipSync(bytes);
  function read(name) {
    requireMapping(entries[name]);
    return new DOMParser().parseFromString(
      strFromU8(entries[name]),
      "application/xml",
    );
  }
  function put(name, xml) {
    entries[name] = strToU8(new XMLSerializer().serializeToString(xml));
  }
  function parts(main, tag) {
    const relationships = read(
      posix.join(posix.dirname(main), "_rels", posix.basename(main) + ".rels"),
    );
    return children(read(main), tag).map((item) => {
      const id = item.getAttribute("r:id");
      const target = children(relationships, "Relationship")
        .find((r) => r.getAttribute("Id") === id)
        ?.getAttribute("Target");
      requireMapping(target);
      return target.startsWith("/")
        ? target.slice(1)
        : posix.join(posix.dirname(main), target);
    });
  }
  if (format === "docx") {
    unchangedExcept(base, next, ["body", "rev"]);
    const a = base.body,
      b = next.body;
    unchangedExcept(a, b, [
      "dataStream",
      "paragraphs",
      "textRuns",
      "sectionBreaks",
    ]);
    // Positional offsets follow text edits. Any change of formatting needs its own writer.
    const attributes = (items, indexes) =>
      (items ?? []).map((item) =>
        Object.fromEntries(
          Object.entries(item).filter(([key]) => !indexes.includes(key)),
        ),
      );
    requireMapping(
      equal(
        attributes(a.sectionBreaks, ["startIndex"]),
        attributes(b.sectionBreaks, ["startIndex"]),
      ),
    );
    // Univer removes inherited-only runs when a selected paragraph is replaced in full.
    const inheritedOnly =
      !b.textRuns?.length &&
      a.textRuns?.every(
        (run) =>
          run.directTextStyle && !Object.keys(run.directTextStyle).length,
      );
    requireMapping(
      equal(
        attributes(a.paragraphs, ["startIndex"]),
        attributes(b.paragraphs, ["startIndex"]),
      ) &&
        (inheritedOnly ||
          equal(
            attributes(a.textRuns, ["st", "ed"]),
            attributes(b.textRuns, ["st", "ed"]),
          )),
    );
    if (a.dataStream === b.dataStream) requireMapping(equal(a, b));
    const before = paragraphs(a.dataStream),
      after = paragraphs(b.dataStream);
    const name = "word/document.xml",
      xml = read(name),
      ps = children(xml, "p");
    requireMapping(
      before.length === after.length && before.length === ps.length,
    );
    before.forEach((v, i) => replaceText(ps[i], v, after[i]));
    put(name, xml);
  } else if (format === "xlsx") {
    unchangedExcept(base, next, ["sheets", "rev", "styles"]);
    for (const [id, style] of Object.entries(base.styles ?? {}))
      requireMapping(equal(next.styles?.[id], style));
    const paths = parts("xl/workbook.xml", "sheet");
    const edits = new Map();
    for (const [index, id] of base.sheetOrder.entries()) {
      const a = base.sheets[id],
        b = next.sheets[id];
      if (equal(a, b)) continue;
      unchangedExcept(a, b, ["cellData"]);
      const name = paths[index],
        xml = read(name);
      const cells = new Map(
        children(xml, "c").map((c) => [c.getAttribute("r"), c]),
      );
      for (const row of new Set([
        ...Object.keys(a.cellData),
        ...Object.keys(b.cellData),
      ])) {
        const old = a.cellData[row] ?? {},
          updated = b.cellData[row] ?? {};
        for (const col of new Set([
          ...Object.keys(old),
          ...Object.keys(updated),
        ])) {
          const v = updated[col];
          if (equal(old[col], v)) continue;
          requireMapping(v && old[col] && old[col].f === v.f && !v.p);
          // Univer 在提交数值时会物化默认文字色；原单元格继续沿用文件内继承样式。
          const defaultInk =
            old[col].s == null &&
            old[col].v !== v.v &&
            v.t === 2 &&
            equal(next.styles?.[v.s], { cl: { rgb: "#1B1C1F" } });
          unchangedExcept(
            old[col],
            v,
            defaultInk ? ["t", "v", "s"] : ["t", "v"],
          );
          let letters = "";
          for (let n = Number(col) + 1; n; n = Math.floor((n - 1) / 26))
            letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
          const address = letters + (Number(row) + 1);
          const cell = cells.get(address);
          edits.set(JSON.stringify([a.name, address]), v.v);
          requireMapping(cell && [1, 2, 3].includes(v.t));
          for (const child of Array.from(cell.childNodes)) {
            if (["v", "is"].includes(child.localName)) cell.removeChild(child);
          }
          const add = (parent, tag) =>
            parent.appendChild(xml.createElementNS(cell.namespaceURI, tag));
          cell.setAttribute(
            "t",
            v.t === 1 ? "inlineStr" : v.t === 2 ? "n" : "b",
          );
          const value = v.t === 1 ? add(add(cell, "is"), "t") : add(cell, "v");
          value.textContent = String(v.v);
        }
      }
      put(name, xml);
    }
    for (const name of Object.keys(entries).filter((n) =>
      /^xl\/charts\/[^/]+\.xml$/.test(n),
    )) {
      const xml = read(name);
      let dirty = false;
      for (const ref of [
        ...children(xml, "numRef"),
        ...children(xml, "strRef"),
      ]) {
        const formula = children(ref, "f")[0]?.textContent;
        if (!formula) continue;
        for (const pt of children(ref, "pt")) {
          const cell = chartCell(formula, Number(pt.getAttribute("idx")));
          const value = cell && edits.get(JSON.stringify(cell)),
            node = children(pt, "v")[0];
          if (value !== undefined && node) {
            node.textContent = String(value);
            dirty = true;
          }
        }
      }
      if (dirty) put(name, xml);
    }
  } else if (base.pptist === 1 && next.pptist === 1) {
    unchangedExcept(base, next, ["slides"]);
    const paths = parts("ppt/presentation.xml", "sldId");
    requireMapping(
      base.slides.length === next.slides.length &&
        paths.length === base.slides.length,
    );
    for (const [i, slide] of base.slides.entries()) {
      const updated = next.slides[i];
      if (equal(slide, updated)) continue;
      unchangedExcept(slide, updated, ["elements"]);
      requireMapping(slide.elements.length === updated.elements.length);
      const name = paths[i],
        xml = read(name);
      for (const [j, old] of slide.elements.entries()) {
        const value = updated.elements[j];
        if (equal(old, value)) continue;
        requireMapping(
          /^shape-\d+$/.test(old.id) && ["text", "shape"].includes(old.type),
        );
        const text = old.type === "text";
        unchangedExcept(old, value, [text ? "content" : "text"]);
        if (!text) unchangedExcept(old.text, value.text, ["content"]);
        const a = pptParagraphs(text ? old.content : old.text.content),
          b = pptParagraphs(text ? value.content : value.text.content);
        requireMapping(
          a.text.length &&
            b.text.length &&
            b.structure.every((shape, i) =>
              equal(shape, a.structure[Math.min(i, a.structure.length - 1)]),
            ),
        );
        const target = children(xml, "sp").find(
          (sp) =>
            "shape-" + children(sp, "cNvPr")[0]?.getAttribute("id") === old.id,
        );
        requireMapping(target);
        const ps = children(target, "p");
        requireMapping(ps.length === a.text.length);
        const template = ps.at(-1).cloneNode(true);
        while (ps.length < b.text.length) {
          const clone = template.cloneNode(true);
          ps.at(-1).parentNode.appendChild(clone);
          ps.push(clone);
        }
        ps.forEach((p, k) => {
          if (k >= b.text.length) p.parentNode.removeChild(p);
          else
            replaceText(p, a.text[Math.min(k, a.text.length - 1)], b.text[k]);
        });
      }
      put(name, xml);
    }
  } else {
    unchangedExcept(base, next, [
      "slides",
      "activeSlideId",
      "zoomRatio",
      "rev",
    ]);
    const paths = parts("ppt/presentation.xml", "sldId");
    for (const [index, id] of base.slideOrder.entries()) {
      const a = base.slides[id],
        b = next.slides[id];
      if (equal(a, b)) continue;
      unchangedExcept(a, b, ["elements"]);
      requireMapping(
        equal(Object.keys(a.elements).sort(), Object.keys(b.elements).sort()),
      );
      const name = paths[index],
        xml = read(name);
      for (const [key, shape] of Object.entries(a.elements)) {
        const changed = b.elements[key];
        if (equal(shape, changed)) continue;
        unchangedExcept(shape, changed, ["shapeData"]);
        unchangedExcept(shape.shapeData, changed.shapeData, ["shapeText"]);
        const first = shape.shapeData.shapeText,
          last = changed.shapeData.shapeText;
        unchangedExcept(first, last, ["text", "dataModel"]);
        const target = children(xml, "sp").find(
          (sp) =>
            "shape-" + children(sp, "cNvPr")[0]?.getAttribute("id") === key,
        );
        requireMapping(target && first.text !== last.text);
        const ps = children(target, "p"),
          before = first.text.split("\n"),
          after = last.text.split("\n");
        requireMapping(
          ps.length === before.length && ps.length === after.length,
        );
        before.forEach((v, i) => replaceText(ps[i], v, after[i]));
      }
      put(name, xml);
    }
  }
  return zipSync(entries);
}
async function writePdf(bytes, base, next) {
  unchangedExcept(base, next, ["editState", "rev"]);
  const a = base.editState ?? {},
    b = next.editState ?? {};
  unchangedExcept(a, b, ["overlayObjects", "revision"]);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const [id, old] of Object.entries(a.overlayObjects ?? {}))
    requireMapping(equal(old, b.overlayObjects?.[id]));
  for (const [id, item] of Object.entries(b.overlayObjects ?? {})) {
    if (a.overlayObjects?.[id]) continue;
    const pageInfo = Object.values(next.document.pages).find(
        (page) => page.id === item.pageId,
      ),
      ink = item.object;
    requireMapping(
      pageInfo && ["ink", "highlight"].includes(ink.annotationType),
    );
    const page = pdf.getPage(pageInfo.index);
    requireMapping(page.getRotation().angle % 360 === 0);
    const [x, , , top] = pageInfo.pdfBoxes.cropBox;
    const scale = next.document.coordinate.emuPerPt;
    if (ink.annotationType === "highlight") {
      const [l, t, r, d] = ink.bbox;
      const quads = ink.markup?.quadPoints;
      const points = quads?.length
        ? quads.flatMap((quad) =>
            quad.flatMap(([px, py]) => [x + px / scale, top - py / scale]),
          )
        : [
            x + l / scale,
            top - t / scale,
            x + r / scale,
            top - t / scale,
            x + l / scale,
            top - d / scale,
            x + r / scale,
            top - d / scale,
          ];
      const annotation = pdf.context.obj({
        Type: "Annot",
        Subtype: "Highlight",
        Rect: [x + l / scale, top - d / scale, x + r / scale, top - t / scale],
        QuadPoints: points,
        C: [1, 1, 0],
        F: 4,
      });
      page.node.addAnnot(pdf.context.register(annotation));
      continue;
    }
    const paths = ink.ink.paths.map((path) =>
      path.flatMap(([px, py]) => [x + px / scale, top - py / scale]),
    );
    const [l, t, r, d] = ink.bbox;
    const color = ink.ink.stroke.color;
    requireMapping(/^#[0-9a-f]{6}$/i.test(color));
    const obj = pdf.context.obj({
      Type: "Annot",
      Subtype: "Ink",
      Rect: [x + l / scale, top - d / scale, x + r / scale, top - t / scale],
      InkList: paths,
      C: [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255),
      BS: { W: ink.ink.stroke.width / scale },
      F: 4,
    });
    page.node.addAnnot(pdf.context.register(obj));
  }
  return pdf.save();
}
export async function localExport({ format, sourceBytes, baseline, snapshot }) {
  const bytes = Buffer.from(sourceBytes, "base64");
  try {
    const result = equal(baseline, snapshot)
      ? bytes
      : format === "pdf"
        ? await writePdf(bytes, baseline, snapshot)
        : writePackage(format, bytes, baseline, snapshot);
    return { kind: "exported", bytes: Buffer.from(result).toString("base64") };
  } catch (error) {
    if (error instanceof Unsupported) return { kind: "unsupported" };
    throw error;
  }
}
