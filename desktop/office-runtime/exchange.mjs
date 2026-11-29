import { readFileSync, readSync } from "node:fs";
import { UniverInstanceType } from "@univerjs/core";
import {
  ExchangeFormat,
  exportToBuffer,
  getExportQuota,
  importBuffer,
} from "@univerjs-pro/exchange-node";
import "@univerjs-pro/exchange-node/pdf";
import { unzipSync, strFromU8 } from "fflate";
import { preserveDocxCustomProperties } from "./docx-properties.mjs";

const formats = {
  docx: [UniverInstanceType.UNIVER_DOC, ExchangeFormat.DOCX],
  xlsx: [UniverInstanceType.UNIVER_SHEET, ExchangeFormat.XLSX],
  pptx: [UniverInstanceType.UNIVER_SLIDE, ExchangeFormat.PPTX],
  pdf: [UniverInstanceType.UNIVER_PDF, ExchangeFormat.PDF],
};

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
  const selected =
    Object.hasOwn(formats, request.format) && formats[request.format];
  if (!selected) throw new Error("不支持的 Office 格式");
  const [type, format] = selected;
  const diagnostics = [];
  const options = {
    type,
    format,
    onDiagnostics: (items) => diagnostics.push(...items),
  };
  if (request.action === "import") {
    const bytes = Buffer.from(request.bytes, "base64");
    const copyOnly = copyOnlyReason(request.format, bytes);
    const snapshot = await importBuffer(bytes, {
      ...options,
      fileName: request.name,
    });
    return { snapshot, copyOnly };
  }
  if (request.action !== "export") throw new Error("不支持的 Office 操作");
  const quota = await getExportQuota();
  if (quota.remaining === 0) return { kind: "license" };
  const bytes = await exportToBuffer(request.snapshot, options);
  if (
    diagnostics.some(
      ({ code, details }) =>
        details?.status === "blocked" || code === "unsupported_patch_kind",
    )
  ) {
    return { kind: "unsupported" };
  }
  if (diagnostics.some(({ code }) => /watermark/i.test(code)))
    return { kind: "license" };
  const result =
    request.format === "docx" && request.sourceBytes
      ? preserveDocxCustomProperties(
          Buffer.from(request.sourceBytes, "base64"),
          bytes,
        )
      : bytes;
  return { kind: "exported", bytes: result.toString("base64") };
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
