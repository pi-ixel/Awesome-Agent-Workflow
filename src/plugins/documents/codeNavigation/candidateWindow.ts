import type { Grant } from "../search/textLocation.ts";
import type { CandidatePage } from "../../host/types.ts";
import { isMapperXml } from "../../../shared/codeOptions.ts";
import { insidePath } from "../../../shared/panelPaths.ts";

const index = (value?: number) =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0;

// A definition page is never a direct destination, even with a single exact row.
// Check the complete window before exposing any of its labels, hints or paths.
export function validDefinitionPage(grant: Grant, page: CandidatePage, offset: number) {
  return grant.current() && index(page.epoch) && index(page.ticket) &&
    page.offset === offset && typeof page.complete === "boolean" &&
    page.status === (page.complete ? "ok" : "partial") &&
    (page.previousOffset === undefined || (index(page.previousOffset) && page.previousOffset < offset)) &&
    (page.nextOffset === undefined || (index(page.nextOffset) && page.nextOffset > offset)) &&
    Array.isArray(page.items) && page.items.every((row) => {
      const { start, end } = row.range ?? {};
      return row.epoch === page.epoch && typeof row.exact === "boolean" &&
        typeof row.path === "string" && insidePath(grant.root, row.path) &&
        !row.path.split(/[\\/]/).includes("..") &&
        (!/\.xml$/i.test(row.path) || isMapperXml(grant.root, row.path)) &&
        typeof row.name === "string" && start && end &&
        index(start.line) && index(start.character) && index(end.line) &&
        index(end.character) && row.line === start.line + 1 &&
        (end.line > start.line || (end.line === start.line && end.character >= start.character));
    });
}

export function definitionReason(page: CandidatePage) {
  if (page.complete) return;
  const reason = typeof page.reason === "string" ? page.reason.trim() : "";
  // Provider messages can contain diagnostics with local paths. Do not echo them.
  if (!reason || /[\\/\r\n]/.test(reason)) return "定义的工作区覆盖不完整";
  return reason.split("。").map((part) => {
    if (part === "missing dependency or invalid source") return "模块、依赖或源码未能完整解析";
    if (part === "ambiguous or incomplete static resolution") return "静态分析存在歧义或覆盖不完整";
    if (part === "ambiguous or conditional") return "存在歧义或条件编译分支";
    return part;
  }).join("。");
}

export async function turnCandidate(
  grant: Grant,
  op: "definition" | "implementation" | "typeDefinition" | "references" | "documentSymbol",
  path: string,
  source: string,
  position: { line: number; character: number },
  page: CandidatePage,
  offset: number,
) {
  const { ticket, epoch, previousOffset, nextOffset } = page;
  if (
    ticket === undefined ||
    epoch === undefined ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    (offset !== previousOffset && offset !== nextOffset) ||
    !grant.current()
  )
    throw Error("候选已失效");
  const next = await grant.candidates(op, path, source, position, {
    ticket,
    epoch,
    offset,
  });
  if (
    !grant.current() ||
    next.epoch !== epoch ||
    next.ticket !== ticket ||
    next.offset !== offset ||
    ((op === "definition" || op === "typeDefinition") && !validDefinitionPage(grant, next, offset)) ||
    next.items.some((item) => item.epoch !== epoch) ||
    (offset === previousOffset ? next.nextOffset : next.previousOffset) !==
      page.offset ||
    !(await grant.confirm(path, epoch)) ||
    !grant.current()
  )
    throw Error("候选已失效");
  return next;
}
