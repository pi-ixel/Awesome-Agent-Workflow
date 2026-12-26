import {
  insidePath,
  isAbsolutePath,
  normalizePath,
  pathKey,
  projectFolderPath,
} from "../../../shared/panelPaths.ts";
import type { DefinitionTarget } from "../ui/javaDefinition.ts";
import type { DocumentsService } from "../service.ts";
import { readSmallText, type Grant } from "./textLocation.ts";
export const tabs = ["全部", "类", "文件", "符号", "接口", "操作"] as const;
export type Tab = (typeof tabs)[number];
export type Row = {
  path: string;
  name: string;
  line?: number;
  epoch?: number;
  kind?: string;
  route?: Awaited<ReturnType<Grant["routeSearch"]>>["items"][number]["route"];
  dirty?: boolean;
  range?: DefinitionTarget["range"];
  group?: "最近文件" | "本会话修改";
  action?: "tree" | "text";
};
export function accepts(tab: Tab, row: Row) {
  if (tab === "接口") return /^(interface|trait|http)$/i.test(row.kind ?? "");
  if (tab === "类")
    return /^(class|interface|enum|record|type|struct|trait)$/i.test(
      row.kind ?? "",
    );
  return true;
}
export function landing(row: Row) {
  if (row.action) return "action:" + row.action;
  const path = pathKey(row.path);
  if (!row.kind) return "file:" + path;
  const r = row.range;
  return JSON.stringify(
    r
      ? [
          path,
          ...(row.route ? [row.route.direction, row.name] : []),
          r.start.line,
          r.start.character,
          r.end.line,
          r.end.character,
        ]
      : [path, row.line, row.name, row.kind],
  );
}
// 不用名称合并重载。没有精确范围时保留每一条候选。
export function distinct(rows: Row[]) {
  const seen = new Map<string, number>();
  return rows.flatMap((row) => {
    const key = landing(row),
      n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    if (n && (!row.kind || row.range)) return [];
    return [{ row, key: JSON.stringify([key, n]) }];
  });
}
export function recentRows(
  root: string,
  recent: readonly string[],
  changes: readonly string[],
) {
  const base = projectFolderPath(root);
  function build(files: readonly string[], group: Row["group"]) {
    const out: Row[] = [];
    for (const file of files) {
      if (
        !file ||
        file.split(/[\\/]/).includes("..") ||
        Array.from(file).some(c => c.charCodeAt(0) < 32)
      )
        continue;
      const path = normalizePath(
        isAbsolutePath(file) ? file : base + "/" + file,
      );
      if (!insidePath(base, path) || pathKey(base) === pathKey(path)) continue;
      const name = path.slice(
        normalizePath(base).replace(/\/$/, "").length + 1,
      );
      if (
        name
          .split("/")
          .some((p) => p.toLowerCase() === ".git" || p.includes(":"))
      )
        continue;
      out.push({ path, name, group });
      if (out.length === 50) break;
    }
    return out;
  }
  return [...build(recent, "最近文件"), ...build(changes, "本会话修改")];
}

export async function readRow(
  documents: DocumentsService,
  grant: Grant,
  row: Row,
  active: () => boolean,
): Promise<DefinitionTarget | null> {
  const current = () =>
    active() && grant.current() && insidePath(grant.root, row.path);
  const verify = async () =>
    current() &&
    (row.kind
      ? row.epoch !== undefined && (await grant.confirm(row.path, row.epoch))
      : pathKey((await grant.location(row.path)) ?? "") ===
        pathKey(row.path)) &&
    current();
  if (row.action || row.dirty || !(await verify())) return null;
  if (!row.kind && !documents.textWindow) return null;
  const text = await readSmallText(documents, row.path, current, !row.kind);
  if (text === null || !(await verify())) return null;
  const line = (row.line ?? 1) - 1;
  const start = { line, character: 0 };
  const range = row.range ?? { start, end: start };
  const lines = text.split("\n");
  if (
    line < 0 ||
    range.start.line !== line ||
    range.end.line < line ||
    range.end.line >= lines.length ||
    (range.end.line === line && range.end.character < range.start.character) ||
    [range.start, range.end].some(
      (p) =>
        p.character < 0 ||
        p.character > (lines[p.line]?.replace(/\r$/, "").length ?? -1),
    )
  )
    return null;
  return { path: row.path, text, range };
}
