import type { CandidatePage } from "../../host/types.ts";

export function singleTarget(op: string, page: CandidatePage) {
  const [row] = page.items;
  if (page.nextOffset !== undefined || page.previousOffset !== undefined ||
      ((op === "implementation" || op === "typeDefinition") && !page.complete)) return;
  if (op === "references" || page.items.length !== 1 || !row?.range ||
      row.dirty || page.epoch === undefined || row.epoch !== page.epoch ||
      (page.total ?? 1) > 1 || page.offset || page.unsupported) return;
  // Existing native HTTP bridge emits this suffix exclusively for http::precise.
  if (op === "routes")
    return row.kind === "HTTP" && row.name.endsWith(" · 静态") && row.exact !== false ? row : undefined;
  return row.exact === true ? row : undefined;
}
