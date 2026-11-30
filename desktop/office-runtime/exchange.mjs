import { readFileSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { localExport } from "./local-export.mjs";
const require = createRequire(import.meta.url);
import { unzipSync, strFromU8 } from "fflate";

function copyOnlyReason(format, bytes) {
  if (format === "pdf") return undefined;
  let reason;
  const entries = unzipSync(bytes, {
    filter(file) {
      if (
        format === "pptx" &&
        /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(file.name)
      )
        reason = "PPTX 含有演讲者备注，当前版本仅支持另存";
      if (format === "xlsx" && /(?:^|\/)vbaProject\.bin$/i.test(file.name))
        reason = "Excel 文件含有 VBA，当前版本仅支持另存";
      if (format !== "docx" || file.name !== "word/document.xml") return false;
      if (file.originalSize > 16 * 1024 * 1024) {
        reason = "无法核对 Word 修订，当前文件仅支持另存";
        return false;
      }
      return true;
    },
  });
  if (
    entries["word/document.xml"] &&
    /<w:(?:ins|del|moveFrom|moveTo)(?:\s|>)/.test(
      strFromU8(entries["word/document.xml"]),
    )
  )
    reason = "DOCX 含有修订记录，当前版本仅支持另存";
  return reason;
}

function readRequest() {
  if (process.platform !== "win32") return readFileSync(0, "utf8");
  // Windows 匿名管道按块读取，避免把 stdin 当作可定位文件。
  const chunks = [];
  const buffer = Buffer.alloc(64 * 1024);
  for (;;) {
    const size = readSync(0, buffer, 0, buffer.length, null);
    if (!size) return Buffer.concat(chunks).toString("utf8");
    chunks.push(Buffer.from(buffer.subarray(0, size)));
  }
}

async function exchange(request) {
  if (!["docx", "xlsx", "pptx", "pdf"].includes(request.format))
    throw new Error("不支持的 Office 格式");
  if (request.action === "import") {
    const bytes = Buffer.from(request.bytes, "base64");
    const copyOnly = copyOnlyReason(request.format, bytes);
    if (request.format === "pptx")
      return { snapshot: { pptxBytes: request.bytes }, copyOnly };
    const { UniverInstanceType } = require("@univerjs/core");
    const {
      ExchangeFormat,
      importBuffer,
    } = require("@univerjs-pro/exchange-node");
    if (request.format === "pdf") require("@univerjs-pro/exchange-node/pdf");
    const type = {
      docx: UniverInstanceType.UNIVER_DOC,
      xlsx: UniverInstanceType.UNIVER_SHEET,
      pdf: UniverInstanceType.UNIVER_PDF,
    }[request.format];
    const snapshot = await importBuffer(bytes, {
      type,
      format: ExchangeFormat[request.format.toUpperCase()],
      fileName: request.name,
    });
    return { snapshot, copyOnly };
  }
  if (request.action !== "export") throw new Error("不支持的 Office 操作");
  return localExport(request);
}

try {
  const request = JSON.parse(readRequest());
  process.stdout.write(JSON.stringify(await exchange(request)));
} catch (error) {
  const code = error?.code;
  process.stdout.write(
    JSON.stringify(
      typeof code === "string" && code.startsWith("LICENSE_")
        ? { kind: "license" }
        : { error: error instanceof Error ? error.message : String(error) },
    ),
  );
}
