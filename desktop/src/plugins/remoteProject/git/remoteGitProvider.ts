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
    push?: { remote: string; dest: string; head: string };
  };
  const pending = new Map<string, InFlight>();
  const key = (record: RemoteProjectRecord) => {
    for (const [id, entry] of pending)
      if (entry.workspace === record.workspacePath) return id;
    return JSON.stringify([record.connectionId, record.remoteRoot]);
  };
  return {
    async action(project, action) {
      const record = resolveRemoteProject(backend, project);

      if (!backend.execCommand) throw new Error("远端执行不可用");
      const safe = (value: string) =>
        /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(
          value,
        ) && !value.includes("..");

      const exec = backend.execCommand.bind(backend);
      const id = key(record);
      const previous = pending.get(id);
      if (previous)
        throw new Error(
          previous.unknown
            ? "上次操作结果未知，请先刷新核对"
            : "当前仓库正在执行 Git 操作",
        );
      const entry: InFlight = {
        unknown: false,
        workspace: record.workspacePath,
        targetBranch: action.kind === "switch" ? action.branch : undefined,
      };
      pending.set(id, entry);
      async function run(command: string, write = false) {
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
        if (result.exitCode !== 0 || result.truncated)
          throw new Error("远端 Git 操作失败，请检查分支、工作区与凭据");
        return result.stdout.trim();
      }
      try {
        const unsupported = new Error("不支持的 SSH 操作或引用");
        if (
          "remote" in action &&
          (!safe(action.remote) || action.remote.includes("/"))
        )
          throw unsupported;
        if ("branch" in action && !safe(action.branch)) throw unsupported;
        let command: string;
        if (action.kind === "fetch" && !action.prune)
          command = "git fetch " + action.remote;
        else if (action.kind === "switch" && action.carry === "safe")
          command = "git switch " + action.branch;
        else if (action.kind === "pull" && action.strategy === "default")
          command = "git pull --ff-only " + action.remote + " " + action.branch;
        else if (
          action.kind === "previewPush" ||
          (action.kind === "push" && !action.force)
        ) {
          const dest = "refs/heads/" + action.branch;
          const remote = action.remote;
          const head = await run("git rev-parse HEAD");
          const url = await run("git remote get-url --push --all " + remote);
          if (
            !url ||
            url.includes("\n") ||
            url !== (await run("git remote get-url --all " + remote))
          )
            throw new Error("SSH 推送需要唯一且一致的拉取和推送地址");
          const remoteOid =
            (await run("git ls-remote --refs " + remote + " " + dest)).split(
              /\s/,
            )[0] ?? "";
          const validOid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
          if (!validOid.test(head) || (remoteOid && !validOid.test(remoteOid)))
            throw new Error("无效的提交标识");
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(
              JSON.stringify([id, head, url, remote, dest, remoteOid]),
            ),
          );
          const token = Array.from(new Uint8Array(digest), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          if (action.kind === "previewPush")
            return {
              head,
              remoteOid,
              token,
              text: (remoteOid || "新分支") + " → " + head,
            };
          if (action.token !== token)
            throw new Error("推送目标或提交已变化，请重新预览");
          entry.push = { remote, dest, head };
          command = "git push " + remote + " " + head + ":" + dest;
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
        if (!entry.unknown) pending.delete(id);
      }
    },
    async status(project: string): Promise<GitSnapshot> {
      const record = resolveRemoteProject(backend, project);
      const id = key(record);
      const unknown = pending.get(id)?.unknown ? pending.get(id) : undefined;
      const snapshot = await backend.gitStatus(
        record.connectionId,
        record.remoteRoot,
      );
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
          "git ls-remote --refs " + check.remote + " " + dest,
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
      return backend.gitDiff(record.connectionId, record.remoteRoot, change);
    },
  };
}
