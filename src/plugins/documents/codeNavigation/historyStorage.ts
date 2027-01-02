import { insidePath, normalizePath } from "../../../shared/panelPaths.ts";
import { webviewStorage } from "../../host/service.ts";
import type { Grant } from "../search/textLocation.ts";
import type { Place } from "./navigationHistory.ts";

function storage(
  grant: Grant | undefined,
  kind: "queries" | "trail",
  value?: unknown,
) {
  if (!grant?.historyKey || !grant.current()) return;
  const key = "aaw-desktop/navigation.v1/" + grant.historyKey + "/" + kind;
  try {
    if (value !== undefined) {
      webviewStorage.setItem(key, JSON.stringify(value));
      return;
    }
    const raw = webviewStorage.getItem(key);
    if (raw && raw.length <= 262144) return JSON.parse(raw) as unknown;
  } catch {
    /* 配额不足或旧数据损坏时仍允许当前窗口导航。 */
  }
}
// 仅保留已打开结果的短名称查询，全文、正则和路径不落盘。
function names(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw
        .filter(
          (q): q is string =>
            typeof q === "string" &&
            /^@?[\p{L}\p{N}_$][\p{L}\p{N}_.\-$]{0,127}$/u.test(q),
        )
        .slice(0, 50)
    : [];
}
export const readQueries = (grant?: Grant) => names(storage(grant, "queries"));
export const saveQueries = (grant: Grant | undefined, queries: string[]) =>
  storage(grant, "queries", names(queries));

function relative(path: string) {
  return (
    path.length <= 512 &&
    !/[\\:]/.test(path) && !Array.from(path).some(c => c.charCodeAt(0) < 32) &&
    path
      .split("/")
      .every((p) => p && p !== "." && p !== ".." && !/[. ]$/.test(p))
  );
}
function clean(entry: Place, path: string): Place | undefined {
  if (
    !entry ||
    typeof entry.proof !== "string" ||
    !/^[0-9a-f]{64}$/.test(entry.proof) ||
    typeof entry.version !== "string" ||
    !entry.version ||
    entry.version.length > 160
  )
    return;
  const a = entry.range?.start,
    b = entry.range?.end;
  if (
    !a ||
    !b ||
    ![a.line, a.character, b.line, b.character].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    b.line < a.line ||
    (a.line === b.line && b.character <= a.character)
  )
    return;
  const s = entry.scroll;
  return {
    path,
    version: entry.version,
    proof: entry.proof,
    range: {
      start: { line: a.line, character: a.character },
      end: { line: b.line, character: b.character },
    },
    scroll:
      s && Number.isFinite(s.top) && Number.isFinite(s.left)
        ? { top: s.top, left: s.left }
        : undefined,
  };
}
export function saveTrail(
  grant: Grant | undefined,
  entries: Place[],
  index: number,
) {
  if (!grant?.historyKey || !grant.current()) return;
  const root = normalizePath(grant.root).replace(/\/$/, "");
  let at = -1;
  const items: Place[] = [];
  entries.forEach((entry, i) => {
    if (!insidePath(root, entry.path) || entry.version?.startsWith("draft/")) return;
    const path = normalizePath(entry.path).slice(root.length + 1);
    const place = relative(path) && clean(entry, path);
    if (!place) return;
    if (i === index) at = items.length;
    items.push(place);
  });
  storage(grant, "trail", at < 0 ? {} : { at, items });
}
export function restoreTrail(grant: Grant) {
  const data = storage(grant, "trail") as
    { at: number; items: Place[] } | undefined;
  if (
    !data ||
    !Array.isArray(data.items) ||
    data.items.length > 200 ||
    !Number.isInteger(data.at) ||
    !data.items[data.at]
  )
    return;
  const root = normalizePath(grant.root).replace(/\/$/, "");
  const entries: Place[] = [];
  for (const item of data.items) {
    if (typeof item?.path !== "string" || !relative(item.path)) return;
    const path = root + "/" + item.path;
    const place = clean(item, path);
    if (!place || !insidePath(grant.root, path)) return;
    entries.push(place);
  }
  return { entries, index: data.at };
}
