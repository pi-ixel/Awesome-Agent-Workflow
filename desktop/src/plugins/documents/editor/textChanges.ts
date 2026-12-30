import type { DocumentEdit } from "../types.ts";

export const normalizedText = (raw: string) =>
  raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

function offsets(lines: readonly string[]) {
  const result = [0];
  for (const line of lines)
    result.push(result[result.length - 1]! + line.length + 1);
  return result;
}

function unique(lines: readonly string[]) {
  const index = new Map<string, number>();
  lines.forEach((line, i) => index.set(line, index.has(line) ? -1 : i));
  return index;
}

// 只在两个版本中都唯一、顺序一致的行上分段。重复内容不能可靠定位时保留较大的冲突范围。
function changes(before: string, after: string): DocumentEdit[] {
  if (before === after) return [];
  const left = before.split("\n"),
    right = after.split("\n");
  const a = offsets(left),
    b = offsets(right);
  const old = unique(left),
    next = unique(right);
  const result: DocumentEdit[] = [];
  let i = 0,
    j = 0;
  const emit = (from: number, to: number, begin: number, end: number) => {
    while (from < to && begin < end && before[from] === after[begin]) {
      from++;
      begin++;
    }
    if (from === to && begin === end) return;
    while (from < to && begin < end && before[to - 1] === after[end - 1]) {
      to--;
      end--;
    }
    if (from > 0 && /[\uD800-\uDBFF]/.test(before[from - 1]!)) {
      from--;
      begin--;
    }
    if (to < before.length && /[\uDC00-\uDFFF]/.test(before[to]!)) {
      to++;
      end++;
    }
    result.push({ from, to, insert: after.slice(begin, end) });
  };
  for (let n = 0; n < left.length; n++) {
    const line = left[n]!;
    const matching = next.get(line);
    if (old.get(line) !== n || matching === undefined || matching < j) continue;
    // 末尾同文但换行状态不同，交给最后的字符比较处理。
    if (n === left.length - 1 || matching === right.length - 1) break;
    emit(a[i]!, a[n]!, b[j]!, b[matching]!);
    i = n + 1;
    j = matching + 1;
  }
  emit(a[i]!, before.length, b[j]!, after.length);
  return result;
}

/** 同基线的互不相交修改可以合并。相同位置的不同插入或覆盖必须交给用户。 */
export function mergeText(
  base: string,
  local: string,
  disk: string,
): string | undefined {
  if (local === disk || local === base) return disk;
  if (base === disk) return local;
  const operations = [...changes(base, local), ...changes(base, disk)].sort(
    (x, y) => x.from - y.from || x.to - y.to,
  );
  const out: string[] = [];
  let previous: DocumentEdit | undefined;
  for (const change of operations) {
    if (previous) {
      if (
        previous.from === change.from &&
        previous.to === change.to &&
        previous.insert === change.insert
      )
        continue;
      if (previous.to > change.from || previous.from === change.from)
        return undefined;
    }
    out.push(base.slice(previous?.to ?? 0, change.from), change.insert);
    previous = change;
  }
  return out.join("") + base.slice(previous?.to ?? 0);
}

export function restoreLineBreaks(raw: string, text: string): string {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const original = raw.slice(bom.length);
  const breaks = original.match(/\r\n?|\n/g) ?? [];
  const preferred = breaks[0] ?? "\n";
  if (breaks.every((separator) => separator === preferred))
    return bom + text.replace(/\n/g, preferred);
  const base = normalizedText(raw);
  const parts = [bom];
  let index = 0,
    offset = 0;
  for (const { from, to, insert } of changes(base, text)) {
    parts.push(base.slice(offset, from).replace(/\n/g, () => breaks[index++]!));
    const count = base.slice(from, to).match(/\n/g)?.length ?? 0;
    let used = 0;
    parts.push(
      insert.replace(/\n/g, () =>
        used < count
          ? breaks[index + used++]!
          : (breaks[index - 1] ?? preferred),
      ),
    );
    index += count;
    offset = to;
  }
  parts.push(base.slice(offset).replace(/\n/g, () => breaks[index++]!));
  return parts.join("");
}
