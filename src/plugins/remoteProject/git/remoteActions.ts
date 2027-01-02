import type { GitAction, GitReply } from "../../host/types.ts";
import { ref, quote, file } from "./remoteReads.ts";
type Run = (cmd: string, write?: boolean, raw?: boolean) => Promise<string>;
function reply(text: string, token = ""): GitReply {
  return { text, token, remoteOid: "", head: "" };
}
async function switchBranch(
  { branch, carry, source }: Extract<GitAction, { kind: "switch" }>,
  run: Run,
  onTarget: (name: string) => void,
) {
  if (!["safe", "smart", "stash"].includes(carry))
    throw new Error("无效的切换参数");
  ref(branch);
  const short = branch.slice(branch.indexOf("/") + 1);
  const exact = "refs/heads/" + branch;
  const remote = "refs/remotes/" + branch;
  const local = "refs/heads/" + short;
  const format =
    "--format=%(refname)%09%(upstream)%09%(HEAD)%09%(if)%(worktreepath)%(then)busy%(end)%09%(if)%(symref)%(then)sym%(else)direct%(end)";
  const rows = (
    await run(
      "git for-each-ref " + [format, exact, remote, local].map(quote).join(" "),
      false,
      true,
    )
  )
    .split(/\r?\n/)
    .map((row) => row.split("\t"));
  const find = (name: string) => rows.find((row) => row[0] === name);
  if (!source && find(exact) && find(remote))
    throw new Error("存在同名本地和远程分支，请在分支列表中选择");
  let existing = source === "remote" ? undefined : find(exact);
  let name = branch;
  if (!existing) {
    if (
      source === "local" ||
      short === branch ||
      find(remote)?.[4] !== "direct"
    )
      throw new Error("未找到目标分支，请刷新分支列表");
    name = short;
    existing = find(local);
    if (existing?.[1] && existing[1] !== remote)
      throw new Error(
        "本地分支 " + name + " 已跟踪其他分支，请直接选择本地分支或另建分支",
      );
  }
  if (existing?.[2] === "*") return reply("已在目标分支");
  if (existing?.[3] === "busy")
    throw new Error("分支 " + name + " 已在其他工作树中使用，请打开对应工作树");
  const cmd = existing
    ? "git switch --no-guess " + ref(name)
    : "git switch --track -c " + ref(name) + " " + ref(remote);
  onTarget(name);
  if (carry === "safe") await run(cmd, true);
  else
    await run(
      `set -e
before=$(git stash list -1 --format=%H)
git stash push -u -m "AAW switch"
saved=$(git stash list -1 --format=%H)
${cmd}
${carry === "smart" ? 'if test -n "$saved" && test "$saved" != "$before"; then test "$(git rev-parse refs/stash)" = "$saved"; git stash pop --index; fi' : ""}`,
      true,
    );
  return reply("远端操作完成");
}
export async function remoteAction(a: GitAction, run: Run, onTarget: (name:string)=>void) {
  const write = async (cmd: string) => {
    await run(cmd, true);
    return reply("远端操作完成");
  };
  const url = (value: string) => {
    if (
      !/^(?:https:\/\/[^/@\s]+\/|ssh:\/\/(?:[\w.-]+@)?[^/@\s]+\/|[\w.-]+@[\w.-]+:)[^\s]+$/.test(
        value,
      )
    )
      throw new Error("请使用 HTTPS 或 SSH 地址，勿嵌入凭据");
    return quote(value);
  };
  switch (a.kind) {
    case "init":
      return write(
        "if git rev-parse --git-dir >/dev/null 2>&1; then exit 1; fi; git init",
      );
    case "worktrees":
      return reply(await run("git worktree list --porcelain -z", false, true));
    case "worktreeTarget":
    case "worktreeAdd":
    case "fromCommit": {
      if (a.kind === "fromCommit" && a.mode !== "worktree") {
        if (!/^[a-f0-9]{40,64}$/.test(a.target)) throw new Error("无效提交");
        if (a.mode === "detach")
          return write("git switch --detach " + a.target);
        if (a.mode === "tag" || a.mode === "branch")
          return write("git " + a.mode + " " + ref(a.name) + " " + a.target);
        throw new Error("无效操作");
      }
      const name = a.kind === "fromCommit" ? a.name : a.branch;
      if (
        a.root &&
        (!/^(?:\/|[A-Za-z]:\/)/.test(a.root) ||
          a.root.split("/").includes(".."))
      )
        throw new Error("请选择远端绝对目录");
      const target = "refs/heads/" + name;
      const existing = await run(
        "git check-ref-format --branch " + ref(name) +
          " >/dev/null && git for-each-ref --format='%(refname)' " + ref(target),
      );
      if (existing.split(/\r?\n/).includes(target))
        throw new Error("本地分支已存在，请填写新分支名称或打开已有工作树");
      const start = a.kind==="fromCommit"?ref(a.target):a.kind==="worktreeAdd" && a.start?ref(a.start):"HEAD";
      const path = await run(
        `set -e
common=$(git rev-parse --path-format=absolute --git-common-dir)
key=$(printf %s "$common"|git hash-object --stdin)
target=${a.root ? quote(a.root) : '"$HOME/.aaw/worktrees"'}/"$key"/${quote(name.replace(/[^a-zA-Z0-9_-]/g, "_"))}
test ! -e "$target" && test ! -L "$target" || exit 1
${a.kind==="worktreeTarget"?'printf %s "$target"':`git worktree add -b ${ref(name)} "$target" ${start} >&2
git -C "$target" rev-parse --show-toplevel`}`,
        a.kind!=="worktreeTarget",
      );
      return reply(path);
    }
    case "worktreeInfo":
    case "worktreeRemove": {
      const rows = (
        await run("git worktree list --porcelain -z", false, true)
      ).split("\0\0");
      const index = rows.findIndex(
        (row) => row.split("\0")[0] === "worktree " + a.path,
      );
      if (index < 0 || !a.path || a.path.startsWith("-"))
        throw new Error("未找到工作树");
      const path = quote(a.path);
      if (a.kind === "worktreeInfo")
        return reply(
          await run(
            "git -C " +
              path +
              " status --short --branch" +
              (a.size ? " && du -sk " + path : ""),
          ),
        );
      if (index === 0 || rows[index]!.includes("\0locked"))
        throw new Error("不能移除主工作树或已锁定工作树");
      return write(`set -e
p=${path}
test -f "$p/.git"
test "$(git rev-parse --show-toplevel)" != "$p"
dir=$(git -C "$p" rev-parse --absolute-git-dir)
for f in "$dir"/*.lock "$dir"/MERGE_HEAD "$dir"/sequencer "$dir"/CHERRY_PICK_HEAD "$dir"/REVERT_HEAD "$dir"/rebase-*; do test ! -e "$f"; done
dirty=$(git -C "$p" status --porcelain --ignored -uall)
test -z "$dirty"
git worktree remove -- "$p"`);
    }
    case "switch":
      return switchBranch(a, run, onTarget);
    case "fileChange": {
      const path = file(a.path);
      const diff = "git --literal-pathspecs diff --no-ext-diff --no-textconv ";
      if (a.mode !== "discard")
        return reply(
          await run(
            diff +
              (a.mode === "head" ? "HEAD" : ref(a.reference)) +
              " -- " +
              path,
          ),
        );
      const check = `set -e
git --literal-pathspecs ls-files --error-unmatch -- ${path} >/dev/null
idx=$(git write-tree)
stamp="$idx:$(git hash-object --no-filters -- ${path})"
`;
      if (a.token)
        return write(
          check +
            'test "$stamp" = ' +
            quote(a.token) +
            "; git --literal-pathspecs restore --worktree -- " +
            path,
        );
      const [token, ...lines] = (
        await run(check + 'echo "$stamp"; ' + diff + "-- " + path)
      ).split("\n");
      return reply(lines.join("\n"), lines.length ? token : "");
    }
    case "remotes": {
      const text = await run("git remote");
      if (!text) return reply("");
      const keys = new Set((await run("git config --name-only --null --list",false,true)).split("\0"));
      const partialRemotes:string[]=[];
      const names=text.split(/\r?\n/).filter(name=>{
        const prefix="remote."+name+".";
        if (keys.has(prefix+"url") || keys.has(prefix+"pushurl") ||
          !(keys.has(prefix+"promisor") || keys.has(prefix+"partialclonefilter"))) return true;
        partialRemotes.push(name.replace(/(https?:\/\/)[^/\s]+@/gi,"$1***@").replace(/[?#].*/,""));
        return false;
      });
      return {...reply(names.join("\n")), partialRemotes};
    }
    case "saveRemote":
      return write(
        "git remote " +
          (a.edit ? "set-url " : "add ") +
          ref(a.remote) +
          " " +
          url(a.url),
      );
    case "pushUrl":
      return write(
        "git remote set-url --push " + ref(a.remote) + " " + url(a.url),
      );
    case "removeRemote":
      return write("git remote remove " + ref(a.remote));
    case "remoteAddress": {
      const flag = a.push ? "--push " : "";
      const list = async () =>
        run("git remote get-url " + flag + "--all " + ref(a.remote));
      if (a.step === "list")
        return reply(
          (await list())
            .replace(/(https?:\/\/)[^/\s]+@/gi, "$1***@")
            .replace(/[?#].*/g, ""),
        );
      if (a.step === "test") {
        await run(
          "GIT_TERMINAL_PROMPT=0 git ls-remote " + ref(a.remote) + " HEAD",
        );
        return reply("连接成功");
      }
      const urls = (await list()).split(/\r?\n/);
      if (a.step === "remove") {
        if (!urls.includes(a.url) || urls.length < 2)
          throw new Error("需保留至少一个地址");
        return write(
          "git remote set-url " +
            flag +
            "--delete " +
            ref(a.remote) +
            " " +
            quote("^" + a.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$"),
        );
      }
      if (a.step !== "add" || urls.includes(a.url))
        throw new Error("远程地址已存在或操作无效");
      return write(
        "git remote set-url " +
          flag +
          "--add " +
          ref(a.remote) +
          " " +
          url(a.url),
      );
    }
    case "stashSave":
      return write(
        "git stash push " +
          (a.untracked ? "-u " : "") +
          (a.message.trim() ? "-m " + quote(a.message.trim()) : ""),
      );
    case "stashes":
      return reply(await run("git stash list --format='%H %ct %gs'"));
    case "stash": {
      if (!/^[a-f0-9]{40,64}$/.test(a.id)) throw new Error("无效的临时保存记录");
      if (a.step === "preview")
        return reply(await run("git stash show --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ -p -u " + a.id));
      if (!["drop", "pop", "apply"].includes(a.step))
        throw new Error("无效临时保存操作");
      return write(`set -e
slot=$(git stash list --format='%H %gd' | awk '$1 == "${a.id}" {print $2;exit}')
test -n "$slot"
test "$(git rev-parse --verify "$slot")" = ${a.id}
git stash ${a.step} "$slot"`);
    }
    case "reset": {
      if (!["soft", "mixed", "hard"].includes(a.mode))
        throw new Error("无效回退");
      const check = `set -e
for f in MERGE_HEAD REVERT_HEAD CHERRY_PICK_HEAD rebase-merge rebase-apply sequencer index.lock; do test ! -e "$(git rev-parse --git-path "$f")"; done
head=$(git rev-parse HEAD)
branch=$(git symbolic-ref HEAD)
dest=$(git rev-parse --verify ${ref(a.target)}^{commit})
idx=$(git write-tree)
diff=$(git diff --binary --no-ext-diff --no-textconv HEAD -- | git hash-object --stdin)
status=$(git status --porcelain -uall)
stamp="$branch:$head:$dest:$idx:$diff:${a.mode}:${a.backup}:$(printf %s "$status"|git hash-object --stdin)"
`;
      if (!a.token) {
        const [token, ...rows] = (
          await run(
            check +
              'echo "$stamp"; printf "reset-v1\\0%s\\0%s\\0" "$head" "$dest"; git log --oneline "$dest..$head" --; printf "\\0%s\\0" "$status"; git diff --no-ext-diff --no-textconv --no-color --raw --numstat -z --no-renames "$head" "$dest" --',
            false,
            true,
          )
        ).split("\n");
        return reply(rows.join("\n"), token);
      }
      const backup =
        a.mode === "hard" && a.backup
          ? `name=aaw-backup/$(date +%s)-$$
git branch "$name" "$head"
if test -n "$status"; then git stash push -u -m "$name"; test -z "$(git status --porcelain -uall)"; fi
echo "$name"`
          : "";
      const out = await run(
        check +
          'test "$stamp" = ' +
          quote(a.token) +
          "\n" +
          backup +
          "\ngit reset --" +
          a.mode +
          ' "$dest"',
        true,
      );
      return reply(backup ? "备份分支 " + out.split("\n")[0] : "回退完成");
    }
    case "resume": {
      if (
        !["merge", "rebase", "cherry-pick", "revert"].includes(a.operation) ||
        !["skip", "abort", "continue"].includes(a.step) ||
        (a.operation === "merge" && a.step === "skip")
      )
        throw new Error("无效恢复操作");
      return write("GIT_EDITOR=true git " + a.operation + " --" + a.step);
    }
    case "unresolve":
    case "resolve":
    case "conflict": {
      const path = file(a.path);
      const guard = `set -e
export GIT_LITERAL_PATHSPECS=1
prefix=$(git rev-parse --show-prefix)
cd "$(git rev-parse --show-toplevel)"
p="$prefix"${path}
test -f "$p" && test ! -L "$p" || exit 1
test "$(cd -P "$(dirname -- "./$p")" && pwd -P)" = "$(dirname -- "$(pwd -P)/$p")"
test ! -e "$(git rev-parse --git-path index.lock)"
fingerprint(){
 test -n "$(git ls-files --resolve-undo -- "$p")" || return 1
 { git rev-parse HEAD; git ls-files --stage --resolve-undo -z -- "$p"; git hash-object --no-filters -- "$p"; } | git hash-object --stdin
}
` ;
      if(a.kind==="unresolve")return write(guard+'case "$p" in -*) exit 1;; esac\ntest "$(fingerprint)" = '+quote(a.token)+' && git update-index --unresolve "$p" && test -n "$(git ls-files -u -- "$p")"')
      const check=guard+`left=$(git rev-parse --verify ":2:$p")
right=$(git rev-parse --verify ":3:$p")
base=$(git rev-parse --verify -q ":1:$p" || true)
stamp="$base:$left:$right:$(git hash-object --no-filters -- "$p")"
`;
      if (a.kind === "resolve") {
        if (new TextEncoder().encode(a.content).length > 96000)
          throw new Error("文件过大，请在远端解决");
        const receipt=await run(
          check +
            'test "$stamp" = ' +
            quote(a.token) +
            "\nprintf %s " +
            quote(a.content) +
            ' > "$p"\ngit add -- "$p"\ntest -z "$(git ls-files -u -- "$p")"\nfingerprint || true',true,
        );return reply("已标记解决",receipt.trim());
      }
      const raw = await run(
        check +
          'printf "%s\\0" "$stamp"; if test -n "$base"; then git cat-file blob "$base"; fi; printf "\\0"; git cat-file blob "$left"; printf "\\0"; git cat-file blob "$right"; printf "\\0"; cat "./$p"',
        false,
        true,
      );
      const [token, base, left, right, current, ...rest] = raw.split("\0");
      if (!token || current === undefined || rest.length)
        throw new Error("仅支持完整的文本冲突");
      return reply(JSON.stringify({ base: token.startsWith(":") ? null : base, left, right, current }), token);
    }
    case "create":
      if (a.start !== undefined && !/^refs\/(heads|remotes)\//.test(a.start))
        throw new Error("无效的起始分支");
      return write("git branch " + ref(a.branch) + (a.start ? " " + ref(a.start) : ""));
    case "rename":
      return write("git branch -m " + ref(a.branch) + " " + ref(a.name));
    case "upstream":
      return write(
        "git branch --set-upstream-to=" + ref(a.upstream) + " " + ref(a.branch),
      );
    case "compare":
      return reply(
        await run(
          "git diff --no-ext-diff --no-textconv --no-color --raw --numstat -z --no-renames HEAD " +
            ref(a.branch) +
            " --",
          false,
          true,
        ),
      );
    case "integrate": {
      const mode = {
        merge: "merge --no-edit",
        rebase: "rebase",
        "cherry-pick": "cherry-pick",
        revert: "revert --no-edit",
      }[a.mode];
      return write("GIT_EDITOR=true git " + mode + " " + ref(a.target));
    }
    case "delete": {
      const target = ref("refs/heads/" + a.branch);
      const check =
        "set -e; b=$(git symbolic-ref HEAD); h=$(git rev-parse HEAD); t=$(git rev-parse --verify " +
        target +
        '); stamp="$b:$h:$t"; ';
      if (!a.token) {
        const [token = "", ...body] = (
          await run(
            check +
              'echo "$stamp"; git log --oneline --name-status "$h..$t" --',
          )
        ).split("\n");
        return reply(
          "删除 " +
            a.branch +
            " · " +
            token.split(":").pop() +
            "\n" +
            (body.join("\n") || "无独有提交"),
          token,
        );
      }
      return write(
        check +
          'test "$stamp" = ' +
          quote(a.token) +
          "; git branch -d " +
          ref(a.branch),
      );
    }
  }
}
