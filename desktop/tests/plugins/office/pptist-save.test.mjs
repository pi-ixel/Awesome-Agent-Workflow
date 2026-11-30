import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { localExport } from "../../../office-runtime/local-export.mjs";
const require = createRequire(
  new URL("../../../office-runtime/package.json", import.meta.url),
);
const { zipSync, unzipSync, strToU8, strFromU8 } = require("fflate");

test("同名正文、跨页相同形状 ID，仅写入目标页并保留外观和自定义属性", async () => {
  const page =
    '<p:sld xmlns:p="urn:p" xmlns:a="urn:a">' +
    [3, 4]
      .map(
        (id) =>
          '<p:sp><p:cNvPr id="' +
          id +
          '"/><a:p><a:r><a:rPr b="1"/><a:t>原文</a:t></a:r></a:p></p:sp>',
      )
      .join("") +
    "</p:sld>";
  const entries = Object.fromEntries(
    Object.entries({
      "ppt/presentation.xml":
        '<p xmlns:r="urn:r"><sldId r:id="A"/><sldId r:id="B"/></p>',
      "ppt/_rels/presentation.xml.rels":
        '<Relationships><Relationship Id="A" Target="slides/slide7.xml"/><Relationship Id="B" Target="slides/slide3.xml"/></Relationships>',
      "ppt/slides/slide3.xml": page,
      "ppt/slides/slide7.xml": page,
      "docProps/custom.xml": "<props/>",
    }).map(([k, v]) => [k, strToU8(v)]),
  );
  const sourceBytes = Buffer.from(zipSync(entries)).toString("base64");
  const baseline = {
    pptist: 1,
    slides: ["a", "b"].map((id) => ({
      id,
      elements: [3, 4].map((i) => ({
        id: "shape-" + i,
        type: "text",
        left: 50,
        content: "<p><b>原文</b></p>",
      })),
    })),
  };
  const snapshot = structuredClone(baseline);
  snapshot.slides[1].elements[1].content = "<p><b>已交付</b></p>";
  const request = { format: "pptx", baseline, snapshot, sourceBytes };
  const saved = await localExport(request);
  assert.equal(saved.kind, "exported");
  const unpacked = unzipSync(Buffer.from(saved.bytes, "base64"));
  for (const k of Object.keys(entries))
    if (k !== "ppt/slides/slide3.xml")
      assert.deepEqual(unpacked[k], entries[k]);
  const output = strFromU8(unpacked["ppt/slides/slide3.xml"]);
  assert.match(output, /id="3".*原文.*id="4".*已交付/);
  snapshot.slides[1].elements[1].content += "<p><b>下一行</b></p>";
  const multiline = await localExport(request);
  assert.equal(multiline.kind, "exported");
  assert.match(
    strFromU8(
      unzipSync(Buffer.from(multiline.bytes, "base64"))[
        "ppt/slides/slide3.xml"
      ],
    ),
    /已交付.*<a:p>.*b="1".*下一行/,
  );
  snapshot.slides[1].elements[0].left = 60;
  assert.equal((await localExport(request)).kind, "unsupported");
});
test("Excel 同步带引号的跨表引用图表缓存，保留锚点和其他序列", async () => {
  const strings = {
    "xl/workbook.xml": '<workbook xmlns:r="urn:r"><sheet r:id="S"/></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="S" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":
      '<sheet><c r="B2"><v>10</v></c><c r="D2"><f>B2/20</f><v>0.5</v></c></sheet>',
    "xl/drawings/drawing1.xml": "<anchor row='6'/>",
    "xl/charts/chart1.xml":
      "<chart><numRef><f>'我的''项目'!$B$2:$B$3</f><numCache><pt idx='0'><v>10</v></pt><pt idx='1'><v>12</v></pt></numCache></numRef></chart>",
  };
  const sourceBytes = Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(strings).map(([k, v]) => [k, strToU8(v)]),
      ),
    ),
  ).toString("base64");
  const baseline = {
    sheetOrder: ["sheet"],
    sheets: {
      sheet: {
        name: "我的'项目",
        cellData: {
          1: { 1: { v: 10, t: 2 }, 3: { f: "=B2/20", v: 0.5, t: 2 } },
        },
      },
    },
  };
  const snapshot = structuredClone(baseline);
  snapshot.sheets.sheet.cellData[1][1].v = 20;
  snapshot.styles = { inherited: { cl: { rgb: "#1B1C1F" } } };
  snapshot.sheets.sheet.cellData[1][1].s = "inherited";
  snapshot.sheets.sheet.cellData[1][3].v = 1;
  const saved = await localExport({
    format: "xlsx",
    baseline,
    snapshot,
    sourceBytes,
  });
  assert.equal(saved.kind, "exported");
  const bytes = unzipSync(Buffer.from(saved.bytes, "base64"));
  assert.match(
    strFromU8(bytes["xl/worksheets/sheet1.xml"]),
    /<f>B2\/20<\/f><v>1<\/v>/,
  );
  assert.match(
    strFromU8(bytes["xl/charts/chart1.xml"]),
    /<v>20<\/v>.*<v>12<\/v>/,
  );
  assert.equal(
    strFromU8(bytes["xl/drawings/drawing1.xml"]),
    strings["xl/drawings/drawing1.xml"],
  );
});
