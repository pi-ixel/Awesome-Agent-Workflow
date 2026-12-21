import type { RemoteGitProvider } from "../../host/types.ts";
export const quote = (s: string) => {
  if (s.includes("\0")) throw new Error("参数无效");
  return "'" + s.replaceAll("'", "'\\''") + "'";
};
export function file(s: string) {
  if (
    !s ||
    s.startsWith("/") ||
    s
      .split("/")
      .some((x) => !x || x === ".." || x === "." || x.toLowerCase() === ".git")
  )
    throw new Error("无效文件路径");
  return quote(s);
}
export function ref(s: string) {
  if (
    !s ||
    s.startsWith("-") ||
    s.includes("..") ||
    s.includes("@{") ||
    /[\s~^:?*[\\]/.test(s)
  )
    throw new Error("无效引用");
  return quote(s);
}
function oid(s: string) {
  if (!/^[a-f0-9]{4,64}$/i.test(s)) throw new Error("无效提交");
  return s;
}
type Read = (project: string, command: string) => Promise<string>;
export function remoteReads(
  read: Read,
): Pick<RemoteGitProvider, "historyLog" | "inspect" | "branches"> {
  return {
    async branches(project) {
      const raw = await read(
        project,
        "LC_ALL=C git for-each-ref --sort=-committerdate --format='%(refname)%00%(HEAD)%00%(upstream:short)%00%(worktreepath)%00%(symref)%00%(upstream:track,nobracket)' refs/heads refs/remotes",
      );
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .flatMap((line) => {
          const [full = "", mark, up, tree, sym, counts] = line.split("\0");
          const match =
            up &&
            counts !== undefined &&
            /^(?:ahead (\d+))?(?:, )?(?:behind (\d+))?$/.exec(counts);
          return sym
            ? []
            : [
                {
                  name: full.replace(/^refs\/(heads|remotes)\//, ""),
                  current: mark === "*",
                  remote: full.startsWith("refs/remotes/"),
                  upstream: up || null,
                  tracking: match
                    ? ([Number(match[1] ?? 0), Number(match[2] ?? 0)] as const)
                    : null,
                  worktree: tree && mark !== "*" ? tree : null,
                  occupied: !!tree && mark !== "*",
                },
              ];
        });
    },
    async historyLog(project, q) {
      const args = [
        "git --literal-pathspecs log --topo-order -201 --decorate=short --fixed-strings -i --format=%H%x00%P%x00%s%x00%an%x00%ct%x00%D",
        "--skip=" + Math.max(0, Math.trunc(q.offset ?? 0)),
      ];
      if (q.author) args.push("--author=" + quote(q.author));
      if (q.since) args.push("--since=" + quote(q.since));
      if (q.search) args.push("--grep=" + quote(q.search));
      if (q.branch && /^[a-f0-9]{4,64}$/i.test(q.branch))
        args.push("--no-walk");
      args.push(q.branch ? ref(q.branch) : "--all", "--");
      if (q.path) args.push(file(q.path));
      return read(project, args.join(" "));
    },
    inspect(project, q) {
      if (q.kind === "fileImage") {
        const object = oid(q.hash) + (q.parent ? "^1:" : ":") + file(q.path);
        return read(
          project,
          "size=$(git cat-file -s " +
            object +
            ') && [ "$size" -le 1048576 ] && git cat-file blob ' +
            object +
            " | base64",
        ).then((raw) => {
          const data = raw.replace(/\s/g, "");
          if (!data || data.length > 1398104 || data.length % 4) return "";
          const head = atob(data.slice(0, 16));
          const mime = head.startsWith("\x89PNG\r\n\x1a\n")
            ? "png"
            : head.startsWith("\xff\xd8\xff")
              ? "jpeg"
              : /^GIF8[79]a/.test(head)
                ? "gif"
                : head.startsWith("RIFF") && head.slice(8, 12) === "WEBP"
                  ? "webp"
                  : "";
          return mime ? "data:image/" + mime + ";base64," + data : "";
        });
      }
      if (q.kind === "filePatch")
        return read(
          project,
          "git --literal-pathspecs show --root --first-parent --diff-merges=first-parent --format= --patch --no-renames --no-ext-diff --no-textconv --no-color " +
            oid(q.hash) +
            " -- " +
            file(q.path),
        );
      const cmd =
        q.kind === "detail"
          ? "show --no-ext-diff --no-textconv --no-color --format=%H%x00%P%x00%an%x00%ct%x00%s%x00%b --raw --numstat -z --first-parent --no-renames " +
            oid(q.hash) +
            " --"
          : q.kind === "blame"
            ? "blame --line-porcelain --no-textconv " +
              (q.hash ? oid(q.hash) : "") +
              " -- " +
              file(q.path)
            : "diff --no-ext-diff --no-textconv " +
              oid(q.base) +
              " " +
              (q.target ? oid(q.target) : "") +
              " -- " +
              (q.path ? file(q.path) : "");
      return read(project, "git --literal-pathspecs " + cmd);
    },
  };
}
