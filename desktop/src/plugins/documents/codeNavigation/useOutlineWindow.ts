import type { Grant } from "../search/textLocation.ts";
import type { CandidatePage } from "../../host/types.ts";
import { insidePath, pathKey } from "../../../shared/panelPaths.ts";
type Span = NonNullable<CandidatePage["items"][number]["origin"]>;
export function sameOrigin(a: Span | undefined, b: Span) {
  return (
    !!a &&
    a.start.line === b.start.line &&
    a.start.character === b.start.character &&
    a.end.line === b.end.line &&
    a.end.character === b.end.character
  );
}

export async function inspectWindow(
  grant: Grant,
  view: string,
  path: string,
  source: string,
  page: CandidatePage,
  offset: number,
  relation?: { origin: Span; down: boolean; count: number },
) {
  const { epoch } = page;
  if (
    epoch === undefined ||
    !grant.current() ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw Error("大纲已失效");
  const next = await grant.inspectCode(view, path, source, relation?.origin, {
    epoch,
    offset,
    down: relation?.down,
  });
  if (
    !grant.current() ||
    next.unsupported ||
    next.epoch !== epoch ||
    next.view !== view ||
    next.offset !== offset ||
    (offset === page.nextOffset && next.previousOffset !== page.offset) ||
    (offset === page.previousOffset && next.nextOffset !== page.offset) ||
    next.items.some(
      (item) =>
        !item.range ||
        item.epoch !== epoch ||
        item.dirty ||
        (relation
          ? !insidePath(grant.root, item.path) ||
            !sameOrigin(item.origin, relation.origin) ||
            item.down !== relation.down
          : !item.body || pathKey(item.path) !== pathKey(path)),
    ) ||
    !(await grant.confirm(path, epoch)) ||
    !grant.current()
  )
    throw Error("大纲已失效");
  if (relation) {
    const end = offset + next.items.length;
    if (
      !next.items.length ||
      (next.nextOffset === undefined
        ? end !== relation.count
        : end !== next.nextOffset || end >= relation.count)
    )
      throw Error("关联目标已变化");
    return { ...next, complete: next.complete && page.complete };
  }
  return next;
}
