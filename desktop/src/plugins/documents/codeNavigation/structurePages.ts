import type { CandidatePage } from "../../host/types.ts";
import { pathKey } from "../../../shared/panelPaths.ts";
type Row = CandidatePage["items"][number];

export function matchesStructure(item: Row, key: string, lines: string[]) {
  return (
    !key ||
    [
      item.name,
      item.owner,
      item.kind,
      item.signature,
      item.returns,
      lines[item.line - 1],
    ].some((value) => value?.toLowerCase().includes(key))
  );
}

type Reader = (page: CandidatePage, offset: number) => Promise<CandidatePage>;

export async function* structurePages(
  first: CandidatePage,
  read: Reader,
  valid: () => boolean,
) {
  let page = first;
  while (valid()) {
    yield page;
    const offset = page.nextOffset;
    if (offset === undefined || !valid()) return;
    if (!Number.isSafeInteger(offset) || offset <= (page.offset ?? 0))
      throw Error("结构游标已失效");
    page = await read(page, offset);
  }
}

export async function structureWindow(
  first: CandidatePage,
  read: Reader,
  valid: () => boolean,
  options: {
    path: string;
    lines: string[];
    key: string;
    owner?: Row;
    offset: number;
    selected?: string;
  },
): Promise<CandidatePage | undefined> {
  const { owner, key, lines, path, selected } = options;
  const width = first.nextOffset ?? Math.max(1, first.items.length);
  let offset = options.offset;
  let skipped = 0;
  let found = !selected;
  let matches: Row[] = [];
  let complete = true;
  let reason = first.reason;
  const parents = new Map<string, Row>();
  const result = (more: boolean): CandidatePage => ({
    ...first,
    items: matches,
    offset,
    complete,
    reason,
    previousOffset: offset > 0 ? Math.max(0, offset - width) : undefined,
    nextOffset: more ? offset + width : undefined,
  });
  // 只保存命中窗口和跨页尚未闭合的父声明，遇到首个额外命中即可提供下一页。
  let fallback: CandidatePage | undefined;
  for await (const page of structurePages(first, read, valid)) {
    if (owner && owner.epoch !== page.epoch) throw Error("父声明已失效");
    const items = page.items.filter(
      (item) =>
        pathKey(item.path) === pathKey(path) &&
        item.epoch === page.epoch &&
        !item.dirty &&
        item.range &&
        item.line === item.range.start.line + 1,
    );
    items.sort(
      (a, b) =>
        a.line - b.line || a.range!.start.character - b.range!.start.character,
    );
    complete &&= page.complete && items.length === page.items.length;
    reason ??= page.reason;
    const local = new Map(items.map((row) => [row.symbolId, row]));
    for (const item of items) {
      const start = item.range!.start;
      for (const [id, row] of parents) {
        const end = row.body!.end;
        if (
          end.line < start.line ||
          (end.line === start.line && end.character <= start.character)
        )
          parents.delete(id);
      }
      if (item.symbolId && item.body) parents.set(item.symbolId, item);
      if (
        owner &&
        (item.parentId !== owner.symbolId ||
          !/method|function|constructor/i.test(item.kind))
      )
        continue;
      const parent =
        owner ??
        (item.parentId
          ? (local.get(item.parentId) ?? parents.get(item.parentId))
          : undefined);
      const row = parent ? { ...item, owner: parent.name } : item;
      if (!matchesStructure(row, key, lines)) continue;
      if (skipped < offset) {
        skipped++;
        continue;
      }
      if (matches.length === width) {
        if (found) return result(true);
        fallback ??= result(true);
        offset += width;
        skipped = offset;
        matches = [];
      }
      if (selected && row.symbolId === selected) found = true;
      matches.push(row);
    }
    if (
      !key &&
      !owner &&
      found &&
      matches.length === width &&
      page.nextOffset !== undefined
    )
      return result(true);
  }
  if (!valid()) return;
  return !found && fallback ? fallback : result(false);
}
