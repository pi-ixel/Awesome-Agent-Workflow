import type { GitChange, GitReply, GitSelection } from "../../host/types.ts";
import { parsePatch, type PatchRow } from "../diff/patch.ts";
import { changeKey, type ReviewModel } from "./review.ts";

export type PartialPick = { rows: PatchRow[]; included: Set<number> };
export type Picks = ReadonlyMap<string, PartialPick | null>;

export function commitBlock(c: GitChange, staged: ReadonlySet<string>) {
  if (c.source === "conflict") return "请先解决冲突";
  if (c.oldPath) return "重命名文件请单独处理";
  if (c.source === "branch") return "分支对比不可提交";
  if (c.source !== "staged" && staged.has(c.path))
    return "请先提交同一文件的已暂存版本";
  return "";
}
export const wholeOnly = (patch: string) =>
  /^(?:new file |deleted file |old mode |new mode |rename |copy |GIT binary|Binary files |\\ )/m.test(
    patch,
  );
const modified = (r: PatchRow) => r.kind === "add" || r.kind === "del";
const equal = (a: PatchRow, b: PatchRow) =>
  a.old === b.old &&
  a.next === b.next &&
  a.text.replace(/\r$/, "") === b.text.replace(/\r$/, "");

// Model rows may include extra unchanged context. Group by the actual Git hunk headers.
export function reviewGroups(model: ReviewModel, patch: string) {
  if (wholeOnly(patch)) return;
  const rows = model.rows.filter(modified);
  if (!rows.length) return;
  const groups: number[][] = [];
  let i = 0;
  for (const row of parsePatch(patch)) {
    if (row.kind === "meta" && row.text.startsWith("@@ ")) groups.push([]);
    if (!modified(row)) continue;
    if (!groups.length || !rows[i] || !equal(row, rows[i]!)) return;
    groups.at(-1)!.push(i++);
  }
  if (i !== rows.length) return;
  const index = new Map(rows.map((r, n) => [r, n]));
  const starts = new Map(groups.filter((g) => g.length).map((g) => [g[0]!, g]));
  return { rows, index, starts };
}
export function matchesRows(old: PatchRow[], rows: PatchRow[]) {
  return old.length === rows.length && old.every((r, i) => equal(r, rows[i]!));
}
export function toFiles(changes: GitChange[]): GitSelection[] {
  return changes.map((c) => ({ path: c.path, staged: c.source === "staged" }));
}

// Only the host preview defines patch offsets. Never reuse display row numbers as commit offsets.
export function bindCommit(
  preview: GitReply,
  changes: GitChange[],
  picks: Picks,
) {
  const paths = preview.paths ?? changes.map((c) => c.path);
  const parts = preview.text.split(/^(?=diff --git )/m);
  const sections = new Map<string, { offset: number; body: string }>();
  let offset = 0;
  for (const [i, part] of parts.entries()) {
    const path = paths[i];
    if (path) sections.set(path, { offset, body: part });
    offset += part.split("\n").length - 1;
  }
  const partial = changes.some((c) => picks.get(changeKey(c)));
  const prompt: string[] = [];
  const stale = "所选内容已变化，请刷新差异并重新勾选。";
  if (
    partial &&
    (paths.length !== parts.length || sections.size !== changes.length)
  )
    throw new Error(stale);
  const files = toFiles(changes);
  changes.forEach((c, i) => {
    const part = sections.get(c.path);
    if (!partial) return;
    if (!part) throw new Error(stale);
    const pick = picks.get(changeKey(c));
    if (!pick) {
      prompt.push(part.body);
      return;
    }
    const rows = parsePatch(part.body);
    const edits = rows.flatMap((row, k) => (modified(row) ? [k] : []));
    if (
      wholeOnly(part.body) ||
      !matchesRows(
        pick.rows,
        edits.map((n) => rows[n]!),
      )
    )
      throw new Error(stale);
    const lines = edits.filter((_, j) => pick.included.has(j));
    if (!lines.length || lines.length !== pick.included.size)
      throw new Error(stale);
    files[i]!.lines = lines.map((n) => n + part.offset);
    prompt.push(JSON.stringify(c.path), ...lines.map((n) => rows[n]!.text));
  });
  return { files, prompt: partial ? prompt.join("\n") : preview.text };
}
