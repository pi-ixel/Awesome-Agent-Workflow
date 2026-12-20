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
        "git for-each-ref --format='%(refname)%00%(HEAD)%00%(upstream:short)%00%(worktreepath)%00%(symref)' refs/heads refs/remotes",
      );
      const counts = raw.split(/\r?\n/).some((line) => {
        const [, mark, up] = line.split("\0");
        return mark === "*" && !!up;
      })
        ? await read(
            project,
            "git rev-list --left-right --count 'HEAD...@{upstream}'",
          ).catch(() => "")
        : "";
      const tracking = /^\d+\s+\d+$/.test(counts.trim())
        ? counts.trim().split(/\s+/).map(Number)
        : null;
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .flatMap((line) => {
          const [full = "", mark, up, tree, sym] = line.split("\0");
          return sym
            ? []
            : [
                {
                  name: full.replace(/^refs\/(heads|remotes)\//, ""),
                  current: mark === "*",
                  remote: full.startsWith("refs/remotes/"),
                  upstream: up || null,
                  ...(mark === "*" && tracking
                    ? { tracking: [tracking[0]!, tracking[1]!] as const }
                    : {}),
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
