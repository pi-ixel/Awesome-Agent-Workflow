import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { localExport } from "../../../office-runtime/local-export.mjs";
const require = createRequire(
  new URL("../../../office-runtime/exchange.mjs", import.meta.url),
);
const { importBuffer, ExchangeFormat } = require("@univerjs-pro/exchange-node");
const { UniverInstanceType: T } = require("@univerjs/core");
require("@univerjs-pro/exchange-node/pdf");
const { unzipSync } = require("fflate");
const { PDFDocument } = require("pdf-lib");
const folder = process.argv[2];
for (const [name, type] of [
  ["项目周报.docx", T.UNIVER_DOC],
  ["交付进度.xlsx", T.UNIVER_SHEET],
  ["项目复盘.pptx", T.UNIVER_SLIDE],
  ["验收清单.pdf", T.UNIVER_PDF],
]) {
  const path = join(folder, name),
    original = readFileSync(path),
    format = extname(name).slice(1);
  const opts = {
    type,
    format: ExchangeFormat[format.toUpperCase()],
    fileName: name,
  };
  const baseline = JSON.parse(
    JSON.stringify(await importBuffer(original, opts)),
  );
  const snapshot = structuredClone(baseline);
  const request = {
    format,
    sourceBytes: original.toString("base64"),
    baseline,
    snapshot,
  };
  assert.equal((await localExport(request)).bytes, request.sourceBytes);
  const marker = "AAW";
  if (format === "docx")
    snapshot.body.dataStream = marker + snapshot.body.dataStream;
  if (format === "xlsx")
    snapshot.sheets[snapshot.sheetOrder[0]].cellData[1][1].v = 77;
  if (format === "pptx") {
    const text = Object.values(
      snapshot.slides[snapshot.slideOrder[0]].elements,
    )[0].shapeData.shapeText;
    text.text = marker + text.text;
    text.dataModel.doc.body.dataStream =
      marker + text.dataModel.doc.body.dataStream;
  }
  if (format === "pdf") {
    const page = Object.values(snapshot.document.pages)[0];
    snapshot.editState.overlayObjects.pen = {
      pageId: page.id,
      object: {
        annotationType: "ink",
        bbox: [12700, 12700, 254000, 254000],
        ink: {
          paths: [
            [
              [12700, 12700],
              [254000, 254000],
            ],
          ],
          stroke: { width: 12700, color: "#2563eb" },
        },
      },
    };
  }
  const output = await localExport(request);
  assert.equal(output.kind, "exported", name);
  const bytes = Buffer.from(output.bytes, "base64");
  if (format === "pdf")
    assert.ok(
      (await PDFDocument.load(bytes)).getPages()[0].node.Annots().size(),
    );
  else {
    const a = unzipSync(original),
      b = unzipSync(bytes);
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort());
    assert.equal(
      Object.keys(a).filter((k) => !Buffer.from(a[k]).equals(b[k])).length,
      1,
    );
    if (a["docProps/custom.xml"])
      assert.deepEqual(a["docProps/custom.xml"], b["docProps/custom.xml"]);
    const reopened = await importBuffer(bytes, opts);
    if (format === "docx")
      assert.ok(reopened.body.dataStream.startsWith(marker));
    if (format === "xlsx")
      assert.equal(
        Number(reopened.sheets[reopened.sheetOrder[0]].cellData[1][1].v),
        77,
      );
    if (format === "pptx")
      assert.ok(
        Object.values(
          reopened.slides[reopened.slideOrder[0]].elements,
        )[0].shapeData.shapeText.text.startsWith(marker),
      );
  }
  assert.deepEqual(readFileSync(path), original);
  console.log(name, "OK");
}
