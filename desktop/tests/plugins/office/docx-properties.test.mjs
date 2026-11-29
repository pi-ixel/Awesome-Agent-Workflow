import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { preserveDocxCustomProperties } from "../../../office-runtime/docx-properties.mjs";

const require = createRequire(
  new URL("../../../office-runtime/package.json", import.meta.url),
);
const { DOMParser } = require("@xmldom/xmldom");
const { strFromU8, strToU8, unzipSync, zipSync } = require("fflate");
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
const typeNs = "http://schemas.openxmlformats.org/package/2006/content-types";
const propertyRel =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const propertyType =
  "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const manifest = "[Content_Types].xml";
const rels = "_rels/.rels";
const body = "word/document.xml";
const path = "docProps/custom.xml";
const properties = strToU8(
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
    '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="交付状态"><vt:lpwstr>已审核</vt:lpwstr></property>' +
    '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="周次"><vt:i4>42</vt:i4></property></Properties>',
);

const relationship = (id, type, target) =>
  `<r:Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
const relationshipPart = (...rows) =>
  strToU8(
    `<r:Relationships xmlns:r="${relNs}">${rows.join("")}</r:Relationships>`,
  );
const source = zipSync({
  [rels]: relationshipPart(
    relationship("rId1", propertyRel, "/meta/%E5%B1%9E%E6%80%A7.xml"),
  ),
  "meta/属性.xml": properties,
});
const output = {
  [rels]: relationshipPart(
    relationship("rIdCustomProperties", "urn:main", body),
  ),
  [manifest]: strToU8(`<t:Types xmlns:t="${typeNs}"/>`),
  [body]: strToU8("<document>交付负责人：李明（演示）</document>"),
};
const parse = (data) =>
  new DOMParser().parseFromString(strFromU8(data), "application/xml");

test("重新登记原件属性并保留已编辑的正文和现有关系", () => {
  const result = unzipSync(
    preserveDocxCustomProperties(source, zipSync(output)),
  );
  assert.deepEqual(result[path], properties);
  assert.deepEqual(result[body], output[body]);
  const entries = Array.from(
    parse(result[rels]).getElementsByTagNameNS(relNs, "Relationship"),
  );
  assert.deepEqual(
    entries.map((entry) => entry.getAttribute("Id")),
    ["rIdCustomProperties", "rIdCustomProperties1"],
  );
  assert.equal(entries[0].getAttribute("Target"), body);
  assert.equal(entries[1].getAttribute("Type"), propertyRel);
  assert.equal(entries[1].getAttribute("Target"), path);
  const override = parse(result[manifest]).getElementsByTagNameNS(
    typeNs,
    "Override",
  )[0];
  assert.equal(override.getAttribute("PartName"), `/${path}`);
  assert.equal(override.getAttribute("ContentType"), propertyType);
});

test("再次保存沿用自定义属性关系且不会重复登记", () => {
  const copy = preserveDocxCustomProperties(source, zipSync(output));
  const saved = unzipSync(preserveDocxCustomProperties(copy, copy));
  assert.deepEqual(saved[path], properties);
  assert.deepEqual(saved[body], output[body]);
  assert.equal(
    parse(saved[rels]).getElementsByTagNameNS(relNs, "Relationship").length,
    2,
  );
  assert.equal(
    parse(saved[manifest]).getElementsByTagNameNS(typeNs, "Override").length,
    1,
  );
});

test("原件无属性时直接沿用导出结果，属性引用缺失时拒绝导出", () => {
  const exported = zipSync(output);
  assert.equal(
    preserveDocxCustomProperties(
      zipSync({ [rels]: relationshipPart() }),
      exported,
    ),
    exported,
  );
  const missing = zipSync({
    [rels]: relationshipPart(relationship("rId1", propertyRel, path)),
  });
  assert.throws(
    () => preserveDocxCustomProperties(missing, exported),
    /缺少自定义属性数据/,
  );
});
