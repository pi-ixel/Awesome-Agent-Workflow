import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { localExport } from "../../../office-runtime/local-export.mjs";

const require = createRequire(
  new URL("../../../office-runtime/package.json", import.meta.url),
);
const { zipSync, unzipSync, strToU8, strFromU8 } = require("fflate");
test("共享主公式重算、替换或清除后，从属公式仍可从保存文件解析", async () => {
  const book = new ExcelJS.Workbook(),
    ws = book.addWorksheet("进度");
  ws.getCell("A1").value = 2;
  ws.getCell("A2").value = 3;
  ws.fillFormula("B1:B2", "A1*2", [4, 6], "shared");
  const sourceBytes = Buffer.from(await book.xlsx.writeBuffer()).toString(
    "base64",
  );
  const baseline = {
    grids: [
      {
        id: "1",
        name: "进度",
        celldata: [
          { r: 0, c: 0, v: { v: 2 } },
          { r: 0, c: 1, v: { v: 4, f: "=A1*2" } },
          { r: 1, c: 0, v: { v: 3 } },
          { r: 1, c: 1, v: { v: 6, f: "=A2*2" } },
        ],
      },
    ],
  };
  for (const master of [{ v: 8, f: "=A1*2" }, { v: 12, f: "=A1*3" }, null]) {
    const snapshot = structuredClone(baseline);
    const cells = snapshot.grids[0].celldata;
    cells[0].v.v = 4;
    if (master) cells[1].v = master;
    else cells.splice(1, 1);
    const result = await localExport({
      format: "xlsx",
      sourceBytes,
      baseline,
      snapshot,
    });
    assert.equal(result.kind, "exported");
    const saved = new ExcelJS.Workbook();
    await saved.xlsx.load(Buffer.from(result.bytes, "base64"));
    assert.equal(saved.worksheets[0].getCell("B2").formula, "A2*2");
    assert.equal(saved.worksheets[0].getCell("B1").formula, master?.f.slice(1));
  }
});
test("整段替换保留继承样式、自定义属性及关联文件，改变节格式时保留草稿", async () => {
  const part = "word/document.xml",
    meta = "docProps/custom.xml";
  const entries = {
    [part]: strToU8(
      '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>周报</w:t></w:r></w:p></w:body></w:document>',
    ),
    [meta]: strToU8("<custom>original</custom>"),
    "_rels/.rels": strToU8("<relationships/>"),
  };
  const sourceBytes = Buffer.from(zipSync(entries)).toString("base64");
  const baseline = {
    body: {
      dataStream: "周报\r\n",
      paragraphs: [{ startIndex: 2 }],
      sectionBreaks: [{ startIndex: 3 }],
      textRuns: [{ st: 0, ed: 2, directTextStyle: {} }],
    },
  };
  const snapshot = {
    body: {
      dataStream: "项目周报\r\n",
      paragraphs: [{ startIndex: 4 }],
      sectionBreaks: [{ startIndex: 5 }],
      textRuns: [],
    },
  };
  const request = { format: "docx", sourceBytes, baseline, snapshot };
  const result = await localExport(request);
  assert.equal(result.kind, "exported");
  const output = unzipSync(Buffer.from(result.bytes, "base64"));
  assert.match(strFromU8(output[part]), /项目周报/);
  assert.deepEqual(output[meta], entries[meta]);
  assert.deepEqual(output["_rels/.rels"], entries["_rels/.rels"]);
  snapshot.body.sectionBreaks[0].marginTop = 100;
  assert.equal((await localExport(request)).kind, "unsupported");
});
