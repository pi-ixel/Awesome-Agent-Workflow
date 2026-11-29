import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { strToU8, unzipSync, zipSync } from "fflate";

const relationshipsPath = "_rels/.rels";
const contentTypesPath = "[Content_Types].xml";
const relationshipsNamespace =
  "http://schemas.openxmlformats.org/package/2006/relationships";
const contentTypesNamespace =
  "http://schemas.openxmlformats.org/package/2006/content-types";
const customRelationshipTypes = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/custom-properties",
]);
const customContentType =
  "application/vnd.openxmlformats-officedocument.custom-properties+xml";

function parsePart(bytes, namespace, name) {
  if (!bytes) throw new Error(`DOCX 缺少 ${name} 清单`);
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  const document = new DOMParser({
    onError(_level, message) {
      throw new Error(message);
    },
  }).parseFromString(
    new TextDecoder(encoding).decode(bytes),
    "application/xml",
  );
  const root = document.documentElement;
  if (
    document.doctype ||
    root.localName !== name ||
    root.namespaceURI !== namespace
  )
    throw new Error(`DOCX 的 ${name} 清单无效`);
  return root;
}

function relationships(root) {
  return Array.from(
    root.getElementsByTagNameNS(relationshipsNamespace, "Relationship"),
  );
}

function customRelationship(items) {
  return items.find((item) =>
    customRelationshipTypes.has(item.getAttribute("Type")),
  );
}

function propertyPath(relationship) {
  const origin = "https://package.invalid";
  const url = new URL(relationship.getAttribute("Target"), origin);
  if (
    !relationship.hasAttribute("Target") ||
    relationship.getAttribute("TargetMode") === "External" ||
    url.origin !== origin ||
    url.pathname === "/" ||
    url.search ||
    url.hash
  )
    throw new Error("DOCX 自定义属性引用无效");
  return url.pathname.slice(1);
}

function writePart(root) {
  return strToU8(new XMLSerializer().serializeToString(root));
}

export function preserveDocxCustomProperties(source, exported) {
  const sourceRoot = parsePart(
    unzipSync(source, { filter: (entry) => entry.name === relationshipsPath })[
      relationshipsPath
    ],
    relationshipsNamespace,
    "Relationships",
  );
  const sourceRelationship = customRelationship(relationships(sourceRoot));
  if (!sourceRelationship) return exported;

  const sourcePath = propertyPath(sourceRelationship);
  const decodedPath = decodeURI(sourcePath);
  const sourceParts = unzipSync(source, {
    filter: (entry) => entry.name === sourcePath || entry.name === decodedPath,
  });
  const properties = sourceParts[sourcePath] ?? sourceParts[decodedPath];
  if (!properties) throw new Error("DOCX 缺少自定义属性数据");

  const output = unzipSync(exported);
  const outputRoot = parsePart(
    output[relationshipsPath],
    relationshipsNamespace,
    "Relationships",
  );
  const outputRelationships = relationships(outputRoot);
  let relationship = customRelationship(outputRelationships);
  let path;
  if (relationship) {
    path = propertyPath(relationship);
  } else {
    path = "docProps/custom.xml";
    for (let suffix = 1; Object.hasOwn(output, path); suffix += 1)
      path = `docProps/custom-${suffix}.xml`;
    relationship = outputRoot.ownerDocument.createElementNS(
      relationshipsNamespace,
      "Relationship",
    );
    const ids = new Set(
      outputRelationships.map((item) => item.getAttribute("Id")),
    );
    let id = "rIdCustomProperties";
    for (let suffix = 1; ids.has(id); suffix += 1)
      id = `rIdCustomProperties${suffix}`;
    relationship.setAttribute("Id", id);
    relationship.setAttribute("Type", sourceRelationship.getAttribute("Type"));
    relationship.setAttribute("Target", path);
    outputRoot.appendChild(relationship);
  }

  const types = parsePart(
    output[contentTypesPath],
    contentTypesNamespace,
    "Types",
  );
  const partName = `/${path}`;
  let override = Array.from(
    types.getElementsByTagNameNS(contentTypesNamespace, "Override"),
  ).find((item) => item.getAttribute("PartName") === partName);
  if (!override) {
    override = types.ownerDocument.createElementNS(
      contentTypesNamespace,
      "Override",
    );
    override.setAttribute("PartName", partName);
    types.appendChild(override);
  }
  override.setAttribute("ContentType", customContentType);
  output[path] = properties;
  output[relationshipsPath] = writePart(outputRoot);
  output[contentTypesPath] = writePart(types);
  return Buffer.from(zipSync(output));
}
