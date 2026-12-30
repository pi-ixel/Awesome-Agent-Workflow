import type { GitChange, GitDiff } from "../../host/types.ts";
import type { RemoteExecResult } from "../types.ts";
import { file } from "./remoteReads.ts";

// project/exec 标准输出上限为 256 KiB，预留 Base64 编码、换行和元数据空间。
const pageBytes = 180 * 1024;

export async function readRemoteDiff(
  change: GitChange,
  exec: (command: string) => Promise<RemoteExecResult>,
): Promise<GitDiff | undefined> {
  const offset = change.cursor?.[0] ?? 0;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= Number.MAX_SAFE_INTEGER
  )
    throw new Error("无效差异位置");
  const paths = [file(change.path)];
  if (change.oldPath) paths.push(file(change.oldPath));
  const diff =
    change.source === "untracked"
      ? `f=${file(change.path)}
test -f "$f" && test ! -L "$f" || exit 1
test -n "$(git --literal-pathspecs ls-files --others --exclude-standard -- "$f")"
git diff --no-index --no-color --no-ext-diff --no-textconv -- /dev/null "$f" > "$p" || test "$?" = 1`
      : `git --literal-pathspecs diff --no-color --no-ext-diff --no-textconv --find-renames --unified=3 ${change.source === "staged" ? "--cached" : change.source === "branch" ? "@{upstream}...HEAD" : ""} -- ${paths.join(" ")} > "$p"`;
  const command = `set -e
p=$(mktemp)
trap 'rm -f "$p"' EXIT
${diff}
git hash-object --no-filters "$p"
wc -c < "$p"
tail -c +${offset + 1} "$p" | head -c ${pageBytes} | base64`;
  const result = await exec(command);
  if (
    result.cancelled ||
    result.timedOut ||
    result.exitCode !== 0 ||
    result.truncated
  )
    throw new Error("远端差异读取不完整，请重试");
  const [stamp, size, ...content] = result.stdout.split(/\r?\n/);
  const total = Number(size);
  if (change.cursor && (change.cursor[1] !== stamp || offset >= total))
    throw new Error("远端差异已变化，请重新加载");
  if (
    !stamp ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(stamp) ||
    !Number.isSafeInteger(total) ||
    total < offset
  )
    throw new Error("远端差异不可用，请重新加载");
  const bytes = Uint8Array.from(atob(content.join("")), (c) => c.charCodeAt(0));
  if (bytes.length !== Math.min(pageBytes, total - offset))
    throw new Error("远端差异读取不完整，请重试");
  const more = offset + bytes.length < total;
  const patch = new TextDecoder("utf-8", {
    ignoreBOM: true,
    fatal: true,
  }).decode(bytes, { stream: more });
  if (!offset && /^Binary files .* differ$/m.test(patch)) return undefined;
  const hunk =
    change.source === "untracked" && !offset
      ? /^@@ -0,0 \+1(?:,(\d+))? @@/m.exec(patch)
      : null;
  return {
    patch,
    untrackedLines: hunk ? Number(hunk[1] ?? 1) : undefined,
    notice: null,
    next: more
      ? [offset + new TextEncoder().encode(patch).length, stamp]
      : undefined,
  };
}
