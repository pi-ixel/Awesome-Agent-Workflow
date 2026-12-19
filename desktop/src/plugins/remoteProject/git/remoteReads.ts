import type { RemoteGitProvider, GitHistoryPage } from "../../host/types.ts";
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
): Pick<RemoteGitProvider, "history" | "inspect" | "branches"> {
  return {
    async branches(project) {
      const raw = await read(
        project,
        "git for-each-ref --format='%(refname)%00%(HEAD)%00%(upstream:short)%00%(worktreepath)%00%(symref)' refs/heads refs/remotes",
      );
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
                  occupied: !!tree && mark !== "*",
                },
              ];
        });
    },
    async history(project, q) {
      const args = [
        "git --literal-pathspecs log --date-order -201 --decorate=short --fixed-strings -i --format=%H%x00%P%x00%s%x00%an%x00%ct%x00%D",
        "--skip=" + Math.max(0, Math.trunc(q.offset ?? 0)),
      ];
      if (q.author) args.push("--author=" + quote(q.author));
      if (q.since) args.push("--since=" + quote(q.since));
      if (q.search) args.push("--grep=" + quote(q.search));
      if (q.branch && /^[a-f0-9]{4,64}$/i.test(q.branch))
        args.push("--no-walk");
      args.push(q.branch ? ref(q.branch) : "--all", "--");
      if (q.path) args.push(file(q.path));
      const lines = (await read(project, args.join(" ")))
        .split(/\r?\n/)
        .filter(Boolean);
      const lanes = [...(q.lanes ?? [])];
      const rows: GitHistoryPage["rows"] = lines.slice(0, 200).map((line) => {
        const [
          hash = "",
          ps = "",
          subject = "",
          author = "",
          time = "",
          refs = "",
        ] = line.split("\0");
        const parents = ps.split(" ").filter(Boolean);
        if (!lanes.some(([id]) => id === hash))
          lanes.push([hash, lanes.length % 6]);
        const col = lanes.findIndex(([id]) => id === hash),
          color = lanes[col]![1],
          before = [...lanes];
        lanes.splice(col, 1);
        parents.forEach((p, i) => {
          if (!lanes.some(([id]) => id === p))
            lanes.splice(col + i, 0, [p, (color + i) % 6]);
        });
        const edges: [number, number, number][] = [];
        before.forEach(([id], from) => {
          for (const dest of from === col ? parents : [id]) {
            const to = lanes.findIndex(([v]) => v === dest);
            if (to >= 0) edges.push([from, to, lanes[to]![1]]);
          }
        });
        return {
          hash: oid(hash),
          parents,
          subject,
          author,
          time: Number(time),
          refs,
          graph: {
            col,
            color,
            width: Math.max(before.length, lanes.length),
            edges,
          },
        };
      });
      return { rows, more: lines.length > 200, lanes };
    },
    inspect(project, q) {
      const cmd =
        q.kind === "detail"
          ? "show --no-ext-diff --no-textconv --format=%B --name-only --first-parent --no-renames " +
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
