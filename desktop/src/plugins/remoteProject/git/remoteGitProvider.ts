import { pullOptions } from "../../../shared/git/pullOptions.ts";
import { readRemoteDiff } from "./remoteDiff.ts";
import { remoteAction } from "./remoteActions.ts";
import { remoteCommit } from "./remoteCommit.ts";
import { file, quote, ref, remoteReads } from "./remoteReads.ts";
import type { RemoteProjectService } from "../service.ts";
import type {
  GitChange,
  GitDiff,
  GitSnapshot,
  RemoteGitProvider,
} from "../../host/types.ts";
import { parseRemoteProjectPath } from "../../../shared/panelPaths.ts";
import type { RemoteProjectRecord } from "../types.ts";

export interface RemoteGitBackend {
  listProjectsForConnection?: RemoteProjectService["listProjectsForConnection"];
  cancelCommand?: RemoteProjectService["cancelCommand"];
  addProject?: RemoteProjectService["addProject"];
  execCommand?: RemoteProjectService["execCommand"];
  getById(projectId: string): RemoteProjectRecord | null;
  gitStatus(connectionId: string, remoteRoot: string): Promise<GitSnapshot>;
  gitDiff(
    connectionId: string,
    remoteRoot: string,
    change: GitChange,
  ): Promise<GitDiff>;
}

function resolveRemoteProject(
  backend: RemoteGitBackend,
  virtualProjectPath: string,
): RemoteProjectRecord {
  const parsed = parseRemoteProjectPath(virtualProjectPath);
  if (!parsed) {
    throw new Error(`无效的远程项目路径：${virtualProjectPath}`);
  }
  const record = backend.getById(parsed.projectId);
  if (!record) {
    throw new Error(`未找到远程项目记录（${parsed.projectId}）`);
  }
  return record;
}

export function createRemoteGitProvider(
  backend: RemoteGitBackend,
): RemoteGitProvider {
  type InFlight = {
    unknown: boolean;
    workspace: string;
    targetBranch?: string;
    pull?: { remote: string; branch: string };
    push?: { endpoint: string; remote: string; dest: string; head: string };
  };
  const clones = new Map<string, { job: string; cancelled: boolean }>();
  const approvals = new Map<string, string>();
  const pending = new Map<string, InFlight>();
  const key = (record: RemoteProjectRecord) => {
    for (const [id, entry] of pending)
      if (entry.workspace === record.workspacePath) return id;
    return JSON.stringify([record.connectionId, record.remoteRoot]);
  };
  return {
    ...(backend.execCommand &&
      remoteReads(async (project, command) => {
        const { remoteRoot, connectionId } = resolveRemoteProject(
          backend,
          project,
        );
        const result = await backend.execCommand?.({
          connectionId,
          remoteRoot,
          command,
          timeoutSec: 90,
        });
        if (
          !result ||
          result.cancelled ||
          result.timedOut ||
          result.exitCode !== 0 ||
          result.truncated
        )
          throw new Error(
            result?.truncated
              ? "远端输出过大，请缩小查询范围"
              : "远端 Git 读取失败",
          );
        return result.stdout;
      })),
    cloneHost(project) {
      return resolveRemoteProject(backend,project).connectionId;
    },
    async action(project, action) {
      const record = resolveRemoteProject(backend, project);

      if (!backend.execCommand) throw new Error("远端执行不可用");
      const safe = (value: string) =>
        /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(
          value,
        ) && !value.includes("..");

      const exec = backend.execCommand.bind(backend);
      const id = key(record);
      if (action.kind === "cloneStatus") {
        const task = clones.get(id);
        if (!task || task.job !== action.job) throw new Error("克隆任务不存在");
        if (action.cancel) {
          task.cancelled = true;
          await backend.cancelCommand?.(task.job);
        }
        return {
          text: task.cancelled ? "正在取消…" : "正在远端克隆…",
          token: "",
          remoteOid: "",
          head: "",
        };
      }
      const previous = pending.get(id);
      const readOnly =
        [
          "remotes",
          "worktreeInfo",
          "worktreeTarget",
          "worktrees",
          "stashes",
        ].includes(action.kind) ||
        (action.kind === "stash" && action.step === "preview") ||
        (action.kind === "delete" && !action.token) ||
        ["compare", "conflict", "previewPush", "preview", "cloneBranches"].includes(
          action.kind,
        ) ||
        (action.kind === "remoteAddress" &&
          (action.step === "list" || action.step === "test"));
      if (previous && !readOnly)
        throw new Error(
          previous.unknown
            ? "上次操作结果未知，请先刷新核对"
            : "当前仓库正在执行 Git 操作",
        );
      const entry: InFlight = {
        unknown: false,
        workspace: record.workspacePath,
      };
      if (!readOnly) pending.set(id, entry);
      async function run(command: string, write = false, raw = false) {
        const result = await Promise.resolve()
          .then(() =>
            exec({
              connectionId: record.connectionId,
              remoteRoot: record.remoteRoot,
              command,
              timeoutSec: 90,
            }),
          )
          .catch(() => null);
        if (
          !result ||
          result.cancelled ||
          result.timedOut ||
          result.exitCode < 0
        ) {
          entry.unknown = write;
          throw new Error(
            write
              ? "SSH 操作结果未知，请重连后刷新核对，未自动重试"
              : "远端读取中断，请重试",
          );
        }
        if (
          result.exitCode !== 0 &&
          /overwritten|local changes|would be lost|覆盖/i.test(result.stderr)
        )
          throw new Error("未提交的更改可能被覆盖，请先临时保存或提交");
        if (
          result.exitCode === 79 &&
          result.stderr.includes("AAW_INDEX_CHANGED")
        )
          throw new Error(
            "已提交，但分支或暂存区已改变，未重置暂存内容。请刷新核对，勿重复提交。",
          );
        if (
          result.exitCode !== 0 &&
          /divergent branches|fast-forward is not possible|Not possible to fast-forward/i.test(
            result.stderr,
          )
        )
          throw new Error("分支已分叉，请选择合并或变基策略");
        if (result.exitCode !== 0 || result.truncated)
          throw new Error("远端 Git 操作失败，请检查分支、工作区与凭据");
        return raw ? result.stdout : result.stdout.trim();
      }
      try {
        if(action.kind==="cloneBranches"){
          if(!/^(?:https:\/\/[^/@\s]+\/|ssh:\/\/(?:[\w.-]+@)?[^/@\s]+\/|[\w.-]+@[\w.-]+:)[^\s]+$/.test(action.url))throw new Error("请检查 HTTPS 或 SSH 地址")
          const refs=await run("GIT_TERMINAL_PROMPT=0 git ls-remote --heads -- "+quote(action.url))
          const text=refs.split(/\r?\n/).flatMap(line=>line.split("\trefs/heads/").slice(1)).join("\n")
          return {text,token:"",remoteOid:"",head:""}
        }
        if (action.kind === "cloneRepo") {
          if (
            !backend.addProject ||
            !action.job ||
            !/^[a-z0-9-]+$/i.test(action.job) ||
            !safe(action.name) ||
            action.name.includes("/") ||
            !/^(?:https:\/\/[^/@\s]+\/|ssh:\/\/(?:[\w.-]+@)?[^/@\s]+\/|[\w.-]+@[\w.-]+:)[^\s]+$/.test(
              action.url,
            )
          )
            throw new Error("请检查目录名和 HTTPS / SSH 地址");
          const task = { job: action.job, cancelled: false };
          clones.set(id, task);
          try {
            const command =
              "test ! -e " +
              quote(action.name) +
              " && test ! -L " +
              quote(action.name) +
              " && GIT_TERMINAL_PROMPT=0 git clone " +
              (action.branch ? "--branch " + ref(action.branch) + " " : "") +
              "-- " +
              quote(action.url) +
              " " +
              quote(action.name);
            const result = await exec({
              connectionId: record.connectionId,
              remoteRoot: record.remoteRoot,
              opId: action.job,
              command,
              timeoutSec: 150,
            }).catch(() => null);
            if (task.cancelled || result?.cancelled)
              throw new Error("克隆已取消，请核对远端目录");
            if (!result || result.exitCode < 0 || result.timedOut) {
              entry.unknown = true;
              throw new Error("克隆结果未知，请核对远端目录");
            }
            if (result.exitCode)
              throw new Error("克隆失败，请检查权限与同名目录");
            const target = await backend.addProject(
              record.connectionId,
              record.remoteRoot.replace(/\/$/, "") + "/" + action.name,
            );
            return {
              text: target.workspacePath,
              token: "",
              remoteOid: "",
              head: "",
            };
          } finally {
            clones.delete(id);
          }
        }
        const unsupported = new Error("不支持的 SSH 操作或引用");
        if (
          "remote" in action &&
          (!safe(action.remote) || action.remote.includes("/"))
        )
          throw unsupported;
        if ("branch" in action && action.kind !== "switch" && !safe(action.branch)) throw unsupported;
        if (action.kind === "commit" || action.kind === "preview")
          return await remoteCommit(action, run);
        if (action.kind === "worktreeOpen") {
          const trees = await run(
            "git worktree list --porcelain -z",
            false,
            true,
          );
          if (
            !backend.addProject ||
            !trees
              .split("\0\0")
              .some((row) => row.split("\0")[0] === "worktree " + action.path)
          )
            throw new Error("请选择当前仓库的工作树");
          const target =
            action.path === record.remoteRoot
              ? record
              : await backend.addProject(record.connectionId, action.path);
          return {
            text: target.workspacePath,
            head: "",
            token: "",
            remoteOid: "",
          };
        }
        if (action.kind === "worktreeSetup") {
          const { path, script, token } = action;
          const rows = (
            await run("git worktree list --porcelain -z", false, true)
          ).split("\0\0");
          if (
            !rows
              .slice(1)
              .some((row) => row.split("\0")[0] === "worktree " + path) ||
            !script.endsWith(".sh")
          )
            throw new Error("仅支持关联工作树的 .sh 初始化脚本");
          const signature = JSON.stringify([id, path, script]);
          const command = `set -e
cd ${quote(path)}
p=${file(script)}
test -f "$p" && test ! -L "$p" || exit 1
test "$(cd -P "$(dirname -- "./$p")" && pwd -P)" = "$(dirname -- "$(pwd -P)/$p")"
d=$(mktemp -d)
trap 'rm -f "$d/init"; rmdir "$d"' EXIT
cat "./$p" > "$d/init"
stamp=$(git hash-object --no-filters "$d/init")
`;
          if (!token) {
            const raw = await run(
              command + 'echo "$stamp"; cat "$d/init"',
              false,
              true,
            );
            const i = raw.indexOf("\n");
            if (i < 0 || raw.includes("\0"))
              throw new Error("无法预览初始化脚本");
            const consent = crypto.randomUUID();
            approvals.set(
              id,
              JSON.stringify([signature, consent, raw.slice(0, i)]),
            );
            return {
              text: raw.slice(i + 1),
              token: consent,
              head: "",
              remoteOid: "",
            };
          }
          const [key, granted, hash] = JSON.parse(
            approvals.get(id) ?? "[]",
          ) as string[];
          approvals.delete(id);
          if (key !== signature || granted !== token || !hash)
            throw new Error("请重新预览脚本");
          await run(
            command + 'test "$stamp" = ' + quote(hash) + '; sh "$d/init" >&2',
            true,
          );
          return { text: "初始化完成", token: "", head: "", remoteOid: "" };
        }
        const extra = await remoteAction(action, run, (name) => { entry.targetBranch = name; });
        if (extra && action.kind === "worktrees") {
          const paths = new Set(
            extra.text.split("\0\0").map((row) => row.split("\0")[0]?.slice(9)),
          );
          return {
            ...extra,
            treeProjects: Object.fromEntries(
              (backend.listProjectsForConnection?.(record.connectionId) ?? [])
                .filter(
                  (p) =>
                    p.connectionId === record.connectionId &&
                    paths.has(p.remoteRoot),
                )
                .map((p) => [p.remoteRoot, p.workspacePath]),
            ),
          };
        }
        if (extra) return extra;
        let command: string;
        if (action.kind === "fetch")
          command =
            "git fetch " + (action.prune ? "--prune " : "") + action.remote;
        else if (action.kind === "pull") {
          const flags = pullOptions(action)
          command = ["git pull", ...flags, action.remote, action.branch].join(" ");
        }
        else if (action.kind === "previewPush" || action.kind === "push") {
          const dest = "refs/heads/" + action.branch;
          const remote = action.remote;
          const head = await run("git rev-parse HEAD");
          const current = await run("git branch --show-current");
          if (!safe(current)) throw new Error("请先切换到本地分支");
          const tracking = await run(
            "git for-each-ref --format='%(upstream)' refs/heads/" + current,
          );
          const url = await run("git remote get-url --push --all " + remote);
          if (!url || url.includes("\n"))
            throw new Error("SSH 推送需要唯一的推送地址");
          const endpoint =
            url === (await run("git remote get-url --all " + remote))
              ? remote
              : `-- "$(git remote get-url --push ${remote})"`;
          const remoteOid =
            (await run("git ls-remote --refs " + endpoint + " " + dest)).split(
              /\s/,
            )[0] ?? "";
          const validOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
          if (!validOid.test(head) || (remoteOid && !validOid.test(remoteOid)))
            throw new Error("无效的提交标识");
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(
              JSON.stringify([
                id,
                current,
                tracking,
                head,
                url,
                remote,
                dest,
                remoteOid,
              ]),
            ),
          );
          const token = Array.from(new Uint8Array(digest), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          if (action.kind === "previewPush") {
            const outgoing = await run(
              "git log --oneline --name-status " +
                (remoteOid ? remoteOid + ".." : "") +
                head +
                " --",
            );
            const lost =
              remoteOid && remoteOid !== head
                ? await run(
                    "git log --oneline --name-status " +
                      head +
                      ".." +
                      remoteOid +
                      " --",
                  )
                : "";
            return {
              head,
              remoteOid,
              setUpstream: !tracking,
              token,
              text:
                (remoteOid || "新分支") +
                " → " +
                head +
                "\n" +
                outgoing +
                (lost ? "\n强推将移除以下远端独有提交及其变更\n" + lost : ""),
            };
          }
          if (action.token !== token)
            throw new Error("推送目标或提交已变化，请重新预览");
          entry.push = { remote, dest, head, endpoint };
          command =
            "git push " +
            (tracking ? "" : "--set-upstream ") +
            (action.force
              ? "--force-with-lease=" + dest + ":" + remoteOid + " "
              : "") +
            remote +
            " " +
            (tracking ? head : "refs/heads/" + current) +
            ":" +
            dest;
        } else throw unsupported;
        if (action.kind === "pull")
          entry.pull = { remote: action.remote, branch: action.branch };
        await run(command, true);
        return {
          text: command + " 已完成",
          head: "",
          remoteOid: "",
          token: "",
        };
      } finally {
        if (!entry.unknown && pending.get(id) === entry) pending.delete(id);
      }
    },
    async status(project: string): Promise<GitSnapshot> {
      const record = resolveRemoteProject(backend, project);
      const id = key(record);
      const unknown = pending.get(id)?.unknown ? pending.get(id) : undefined;
      let snapshot = await backend.gitStatus(
        record.connectionId,
        record.remoteRoot,
      );
      if (
        snapshot.repoRoot &&
        backend.execCommand &&
        !unknown &&
        snapshot.operation === undefined
      ) {
        const meta = await backend
          .execCommand({
            connectionId: record.connectionId,
            remoteRoot: record.remoteRoot,
            timeoutSec: 30,
            command: `set -e
for state in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
 if test -e "$(git rev-parse --git-path "$state")"; then
 echo "$state"
 git diff --relative --name-only --diff-filter=U -z --
 break
 fi
done`,
          })
          .catch(() => null);
        if (
          meta &&
          !meta.exitCode &&
          !meta.cancelled &&
          !meta.timedOut &&
          !meta.truncated
        ) {
          const [state, ...rest] = meta.stdout.split("\n");
          const operation = state?.startsWith("rebase-")
            ? "rebase"
            : state === "MERGE_HEAD"
              ? "merge"
              : state === "REVERT_HEAD"
                ? "revert"
                : state === "CHERRY_PICK_HEAD"
                  ? "cherry-pick"
                  : null;
          if (operation) {
            const paths = rest.join("\n").split("\0").filter(Boolean);
            snapshot = {
              ...snapshot,
              operation,
              changes: [
                ...snapshot.changes.filter((c) => !paths.includes(c.path)),
                ...paths.map((path) => ({
                  path,
                  oldPath: null,
                  source: "conflict" as const,
                  status: "冲突",
                })),
              ],
            };
          }
        } else
          snapshot = { ...snapshot, watchWarning: "无法核对远端 Git 进行状态" };
      }
      let watchWarning = snapshot.watchWarning;
      if (
        unknown?.targetBranch &&
        snapshot.repoRoot &&
        pending.get(id) === unknown
      ) {
        watchWarning =
          snapshot.branch === unknown.targetBranch
            ? "已切换到 " + snapshot.branch
            : "当前分支与目标不一致，请核对工作区";
      }
      const check = unknown?.push ?? unknown?.pull;
      if (
        unknown &&
        check &&
        snapshot.repoRoot &&
        pending.get(id) === unknown
      ) {
        const read = async (command: string) => {
          const result = await backend
            .execCommand?.({
              connectionId: record.connectionId,
              remoteRoot: record.remoteRoot,
              command,
              timeoutSec: 30,
            })
            .catch(() => null);
          if (
            !result ||
            result.exitCode !== 0 ||
            result.cancelled ||
            result.timedOut ||
            result.truncated
          )
            return undefined;
          return result.stdout.trim().split(/\s/)[0];
        };
        const dest =
          "dest" in check ? check.dest : "refs/heads/" + check.branch;
        const head =
          "head" in check ? check.head : await read("git rev-parse HEAD");
        const tip = await read(
          "git ls-remote --refs " +
            (unknown.push?.endpoint ?? check.remote) +
            " " +
            dest,
        );
        if (!head || tip === undefined)
          return {
            ...snapshot,
            repoRoot: record.workspacePath,
            watchPaths: [],
            watchWarning:
              (unknown.push ? "推送" : "拉取") + "结果未知，请刷新核对远端分支",
          };
        watchWarning = unknown.pull
          ? tip === head
            ? "HEAD 已与 " + check.remote + "/" + unknown.pull.branch + " 一致"
            : "HEAD 与远端分支不一致，请核对后再操作"
          : tip === head
            ? "远端分支已指向预览提交"
            : "远端分支与预览提交不一致，请核对后重新预览";
      }
      if (unknown && snapshot.repoRoot && pending.get(id) === unknown)
        pending.delete(id);
      return {
        ...snapshot,
        ...(watchWarning ? { watchWarning } : {}),
        // 映射到虚拟项目路径，确保 Git 面板点击变更文件时跳回同一 projectId 下的远程文件预览。
        repoRoot: snapshot.repoRoot ? record.workspacePath : null,
        watchPaths: [],
      };
    },
    async diff(project: string, change: GitChange): Promise<GitDiff> {
      const record = resolveRemoteProject(backend, project);
      if (
        backend.execCommand &&
        (change.source === "staged" ||
          change.source === "unstaged" ||
          change.source === "branch" ||
          change.source === "untracked")
      ) {
        const result = await readRemoteDiff(change, (command) =>
          backend.execCommand!({
            command,
            remoteRoot: record.remoteRoot,
            connectionId: record.connectionId,
            timeoutSec: 90,
          }),
        );
        if (result) return result;
      }
      return backend.gitDiff(record.connectionId, record.remoteRoot, change);
    },
  };
}
