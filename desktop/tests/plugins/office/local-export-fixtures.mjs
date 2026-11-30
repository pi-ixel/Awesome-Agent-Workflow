import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { localExport } from "../../../office-runtime/local-export.mjs";
const runtime = new URL(
  "../../../office-runtime/exchange.mjs",
  import.meta.url,
);
const require = createRequire(runtime);
const { zipSync, unzipSync, strFromU8, strToU8 } = require("fflate");
const { PDFDocument } = require("pdf-lib");
const { DOMParser, XMLSerializer } = require("@xmldom/xmldom");
for (const name of [
  "项目周报.docx",
  "交付进度.xlsx",
  "项目复盘.pptx",
  "验收清单.pdf",
]) {
  const path = join(process.argv[2], name),
    original = readFileSync(path),
    format = extname(name).slice(1);
  const sourceBytes = original.toString("base64");
  const child = spawnSync(process.execPath, [fileURLToPath(runtime)], {
    encoding: "utf8",
    input: JSON.stringify({
      action: "import",
      format,
      name,
      bytes: sourceBytes,
    }),
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(child.status, 0, child.stderr);
  const { snapshot: imported } = JSON.parse(child.stdout);
  assert.equal(imported[format + "Bytes"], sourceBytes);
  let baseline = imported,
    snapshot = structuredClone(baseline);
  const marker = "AAW-本地验证";
  if (format === "docx") {
    const parts = unzipSync(original),
      part = "word/document.xml";
    const xml = new DOMParser().parseFromString(
      strFromU8(parts[part]),
      "application/xml",
    );
    xml.getElementsByTagNameNS("*", "t")[0].textContent = marker;
    parts[part] = strToU8(new XMLSerializer().serializeToString(xml));
    snapshot.docxBytes = Buffer.from(zipSync(parts)).toString("base64");
  } else if (format === "xlsx") {
    const parts = unzipSync(original),
      xml = new DOMParser().parseFromString(
        strFromU8(parts["xl/workbook.xml"]),
        "application/xml",
      );
    baseline = {
      ...imported,
      grids: [
        {
          id: "1",
          name: xml
            .getElementsByTagNameNS("*", "sheet")[0]
            .getAttribute("name"),
          celldata: [{ r: 1, c: 1, v: { v: 10 } }],
        },
      ],
    };
    snapshot = structuredClone(baseline);
    snapshot.grids[0].celldata[0].v.v = 77;
  } else if (format === "pdf") {
    snapshot.marks = [
      {
        page: 1,
        kind: "highlight",
        points: [
          [10, 50],
          [60, 50],
          [60, 40],
          [10, 40],
        ],
      },
    ];
  } else {
    // PPTist text edits and reopen are exercised by pptist-save.test.mjs.
    assert.equal(
      (await localExport({ format, sourceBytes, baseline, snapshot })).bytes,
      sourceBytes,
    );
    console.log(name, "原样导入导出通过");
    continue;
  }
  const output = await localExport({ format, sourceBytes, baseline, snapshot });
  assert.equal(output.kind, "exported", name);
  const saved = Buffer.from(output.bytes, "base64");
  if (format === "pdf")
    assert.ok(
      (await PDFDocument.load(saved)).getPages()[0].node.Annots().size(),
    );
  else {
    const before = unzipSync(original),
      after = unzipSync(saved);
    if (before["docProps/custom.xml"])
      assert.deepEqual(
        after["docProps/custom.xml"],
        before["docProps/custom.xml"],
      );
    if (format === "docx")
      assert.ok(strFromU8(after["word/document.xml"]).includes(marker));
    else {
      assert.match(strFromU8(after["xl/worksheets/sheet1.xml"]), /<v>77<\/v>/);
      assert.match(strFromU8(after["xl/charts/chart1.xml"]), />77</);
    }
  }
  assert.deepEqual(readFileSync(path), original);
  console.log(name, "本地保存验证通过");
}
