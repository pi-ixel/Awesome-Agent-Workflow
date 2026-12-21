import { buildDiffRows } from "../../../shared/diffRows.ts";
export type Source = {
  base: string | null;
  left: string;
  right: string;
  current: string;
};
type Change = { start: number; end: number; side: number; value: string };
function changes(base: string, text: string, side: number) {
  const out: Change[] = [];
  let pos = 0,
    next = 0,
    item: Change | undefined;
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(base),
    b = lines(text);
  for (const row of buildDiffRows(base, text, Infinity).rows) {
    if (row.type === "context") {
      pos += a[row.oldNo! - 1]!.length;
      next++;
      item = undefined;
      continue;
    }
    if (!item) {
      item = { start: pos, end: pos, value: "", side };
      out.push(item);
    }
    if (row.type === "del") {
      pos += a[row.oldNo! - 1]!.length;
      item.end = pos;
    }
    if (row.type === "add") item.value += b[next++];
  }
  return out;
}
function fromStages(src: Source) {
  const text = src.base ?? "";
  const edits = [
    ...changes(text, src.left, 0),
    ...changes(text, src.right, 1),
  ].sort((a, b) => a.start - b.start);
  const groups: Change[][] = [];
  let end = -1;
  for (const e of edits) {
    if (e.start > end) groups.push([]);
    groups.at(-1)!.push(e);
    end = Math.max(end, e.end);
  }
  let cursor = 0,
    line = 0;
  const blocks = groups.map((group) => {
    const start = group[0]!.start,
      end = Math.max(...group.map((c) => c.end));
    const sides = [0, 1].map((i) => {
      let part = text.slice(start, end);
      for (const e of group.filter((c) => c.side === i).reverse())
        part =
          part.slice(0, e.start - start) + e.value + part.slice(e.end - start);
      return part;
    });
    const pending = sides.map(
      (v, i) => v !== text.slice(start, end) && (!i || v !== sides[0]),
    );
    line += text.slice(cursor, start).split("\n").length - 1;
    cursor = start;
    return {
      baseLine: line,
      baseLines: text.slice(start, end).split("\n").length - 1,
      manual: false,
      start,
      end,
      sides,
      pending,
      taken: [false, false],
      conflict: pending.every(Boolean),
    };
  });
  return { text, blocks };
}
export type Merge = ReturnType<typeof fromStages> & { crlf?: boolean };
export function decide(m: Merge, k: number, j: number, take: boolean): Merge {
  const b = m.blocks[k];
  if (!b?.pending[j]) return m;
  const taken = b.taken.map((v, i) => (i === j ? take : v));
  const value = take
    ? b.sides.filter((_, i) => taken[i]).join("")
    : m.text.slice(b.start, b.end);
  const delta = value.length - (b.end - b.start);
  return {
    ...m,
    text: m.text.slice(0, b.start) + value + m.text.slice(b.end),
    blocks: m.blocks.map((c, i) =>
      i < k
        ? c
        : i === k
          ? {
              ...b,
              end: b.end + delta,
              taken,
              pending: b.pending.map((v, n) => n !== j && v),
            }
          : { ...c, start: c.start + delta, end: c.end + delta },
    ),
  };
}
export function autoApply(m: Merge) {
  return m.blocks.reduce(
    (r, b, k) =>
      !b.conflict && b.pending.some(Boolean)
        ? decide(r, k, b.pending.indexOf(true), true)
        : r,
    m,
  );
}
export function manual(m: Merge, text: string): Merge {
  let start = 0,
    end = m.text.length;
  const delta = text.length - end;
  while (start < end && m.text[start] === text[start]) start++;
  while (
    end > start &&
    end + delta > start &&
    m.text[end - 1] === text[end + delta - 1]
  )
    end--;
  return {
    ...m,
    text,
    blocks: m.blocks.map((b) => {
      if (b.end < start) return b;
      if (b.start > end)
        return { ...b, start: b.start + delta, end: b.end + delta };
      return {
        ...b,
        start: Math.min(start, b.start),
        end: Math.max(end, b.end) + delta,
        manual: true,
        conflict: true,
        pending: [true, true],
        taken: [false, false],
      };
    }),
  };
}

// Compare the existing worktree against Git's automatic merge, preserving
// edits made outside unresolved regions without applying unrelated hunks.
export function serializeMerge(m: Merge) {
  return m.crlf ? m.text.replace(/\r?\n/g, "\r\n") : m.text;
}
export function openMerge(src: Source): Merge {
  const clean = (v: string) => v.replace(/\r\n/g, "\n");
  const normalized = {
    base: src.base == null ? null : clean(src.base),
    left: clean(src.left),
    right: clean(src.right),
    current: clean(src.current),
  };
  return {
    ...project(normalized),
    crlf: src.current.includes("\r\n") && !/(?<!\r)\n/.test(src.current),
  };
}
function project(src: Source): Merge {
  const model = fromStages(src);
  const conflicts = model.blocks.filter((b) => b.conflict);
  let i = 0;
  const projected = src.current.replace(
    /^<{7,} [^\n]*\n[\s\S]*?^={7,}\r?\n[\s\S]*?^>{7,} [^\n]*(?:\n|$)/gm,
    () => {
      const block = conflicts[i++];
      return block ? model.text.slice(block.start, block.end) : "";
    },
  );
  if (!i) return model;
  if (i !== conflicts.length) return { text: src.current, blocks: [] };
  const expected = autoApply(model);
  if (projected === expected.text) return model;
  let state = expected;
  for (const change of changes(expected.text, projected, 0).reverse()) {
    state = manual(
      state,
      state.text.slice(0, change.start) +
        change.value +
        state.text.slice(change.end),
    );
  }
  return state;
}
