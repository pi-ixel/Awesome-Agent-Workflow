import { file, quote } from "./remoteReads.ts";
import type { GitAction } from "../../host/types.ts";
type Selection = Extract<GitAction, { kind: "preview" | "commit" }>;
type Run = (cmd: string, write?: boolean, raw?: boolean) => Promise<string>;
function chosen(patch: string, paths: string[], a: Selection) {
  const sections = patch.split(/(?=^diff --git )/m);
  if (sections.length !== paths.length)
    throw new Error("无法无损拆分，请重新预览");
  let index = 0;
  return sections
    .map((part, i) => {
      const selection = a.files.find((f) => f.path === paths[i]);
      if (!selection) throw new Error("文件已变化");
      const lines = part.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      const start = index;
      index += lines.length;
      if (!selection.lines) return part;
      const keep = new Set(selection.lines);
      if (!keep.size) return "";
      if (/^(new file|deleted file|old mode|Binary files|\\ )/m.test(part))
        throw new Error("此文件仅支持完整提交");
      let hunk = false;
      const out = lines.map((s, k) => {
        if (s.startsWith("@@ ")) hunk = true;
        if (!hunk && s.startsWith("index ")) return "";
        if (!hunk || !/^[-+]/.test(s) || keep.delete(start + k)) return s;
        return s.startsWith("-") ? " " + s.slice(1) : "";
      });
      // Align selected replacements with the deleted lines in each contiguous run.
      for (let n = 0; n < lines.length; n++) {
        if (!lines[n]!.startsWith("@@ ")) continue;
        for (n++; n < lines.length && !lines[n]!.startsWith("@@ ");) {
          if (!lines[n]!.startsWith("-")) {
            n++;
            continue;
          }
          const first = n;
          while (lines[n]?.startsWith("-")) n++;
          const plus = n;
          while (lines[n]?.startsWith("+")) n++;
          if (plus - first === n - plus) {
            const block = out.slice(first, n);
            for (let j = first; j < plus; j++) {
              out[first + 2 * (j - first)] = block[j - first]!;
              out[first + 2 * (j - first) + 1] =
                block[plus - first + j - first]!;
            }
          }
        }
        n--;
      }
      if (keep.size) throw new Error("预览行已改变");
      return out.join("");
    })
    .join("");
}
export async function remoteCommit(a: Selection, run: Run) {
  if (
    !a.files.length ||
    new Set(a.files.map((f) => f.path)).size !== a.files.length
  )
    throw new Error("请为每个文件选择一个来源");
  const list = (staged: boolean) =>
    a.files
      .filter((f) => f.staged === staged)
      .map((f) => '"$prefix"' + file(f.path))
      .join(" ");
  const work = list(false),
    staged = list(true);
  const setup = `set -e
export GIT_LITERAL_PATHSPECS=1
prefix=$(git rev-parse --show-prefix)
cd "$(git rev-parse --show-toplevel)"
d=$(mktemp -d)
trap 'rm -f "$d/i" "$d/i.lock" "$d/p"; rmdir "$d"' EXIT
branch=$(git symbolic-ref HEAD)
head=$(git rev-parse --verify HEAD 2>/dev/null || echo unborn)
test -z "$(git ls-files -u)"
for state in MERGE_HEAD REVERT_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply; do test ! -e "$(git rev-parse --git-path "$state")"; done
${work ? "git diff --quiet --cached -- " + work : ""}
src_index=$(git rev-parse --git-path index)
if test -f "$src_index"; then cp "$src_index" "$d/i"; fi
export GIT_INDEX_FILE="$d/i"
idx=$(git write-tree)
base(){ if test "$head" = unborn; then git read-tree --empty; else git read-tree -i -m "$head"; fi; }
base
${staged ? 'git restore --staged --source="$idx" -- ' + staged : ""}
${work ? "git add -A -- " + work : ""}
git diff --cached --no-ext-diff --no-textconv --no-renames --binary > "$d/p"
test -s "$d/p"
stamp=$(git hash-object "$d/p")
token="$branch:$head:$idx:$stamp"`;
  if (a.kind === "preview") {
    const raw = await run(
      setup +
        '\nprintf "%s\\0" "$token"\ngit diff --cached --relative="$prefix" --no-renames --name-only -z\nprintf "\\0"\ncat "$d/p"',
      false,
      true,
    );
    const split = raw.indexOf("\0\0");
    if (split < 0) throw new Error("预览不完整");
    const [token = "", ...paths] = raw.slice(0, split).split("\0");
    return {
      token,
      paths,
      text: raw.slice(split + 2),
      head: "",
      remoteOid: "",
    };
  }
  if (!a.message.trim() || !a.token) throw new Error("需要提交信息和预览");
  const preview = await remoteCommitPreview(a, run);
  if (preview.token !== a.token) throw new Error("预览已过期");
  const partial = a.files.some((f) => f.lines);
  const patch = partial ? chosen(preview.text, preview.paths, a) : "";
  if (partial && !patch) throw new Error("请先选中修改");
  const cmd =
    setup +
    `
test "$token" = ${quote(a.token)}
${partial ? "base\nprintf %s " + quote(patch) + " | git apply --cached --recount --whitespace=nowarn -" : ""}
test "$(git symbolic-ref HEAD)" = "$branch"
test "$(git rev-parse --verify HEAD 2>/dev/null || echo unborn)" = "$head"
test "$(unset GIT_INDEX_FILE; git write-tree)" = "$idx"
git commit ${a.amend ? "--amend" : ""} -m ${quote(a.message)}
unset GIT_INDEX_FILE
if test "$(git write-tree)" != "$idx" || test "$(git symbolic-ref HEAD)" != "$branch"; then echo AAW_INDEX_CHANGED >&2; exit 79; fi
${work ? "git reset -q HEAD -- " + work : ""}`;
  if (new TextEncoder().encode(cmd).length > 96000)
    throw new Error("所选补丁过大，请缩小范围");
  await run(cmd, true);
  return { text: "远端提交完成", token: "", head: "", remoteOid: "" };
}
async function remoteCommitPreview(
  a: Selection,
  run: Run,
): Promise<{ text: string; token: string; paths: string[] }> {
  const r = await remoteCommit({ kind: "preview", files: a.files }, run);
  if (!("paths" in r) || !r.paths) throw new Error("预览失败");
  return { ...r, paths: r.paths };
}
