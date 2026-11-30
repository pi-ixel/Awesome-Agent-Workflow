import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { localExport } from "../../../office-runtime/local-export.mjs";

const require = createRequire(
  new URL("../../../office-runtime/package.json", import.meta.url),
);
const { zipSync, unzipSync, strToU8, strFromU8 } = require("fflate");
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
