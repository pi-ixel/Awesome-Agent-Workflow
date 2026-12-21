import type { RemoteProjectRecord } from "../../../src/plugins/remoteProject/types.ts";
import { chmodSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { expect, it, vi, afterEach } from "vitest";
import { spawnSync, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { panelService } from "../../../src/plugins/host/filesystem/panelService.ts";
import { createGitHost } from "../../../src/plugins/host/filesystem/git.ts";
import { createRemoteGitProvider } from "../../../src/plugins/remoteProject/git/remoteGitProvider.ts";
import { formatRemoteProjectPath } from "../../../src/shared/panelPaths.ts";
import type { GitAction } from "../../../src/plugins/host/types.ts";
const project = formatRemoteProjectPath("fixture", "/repo");
const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function setup(subdir = "", empty = false) {
  vi.stubGlobal("crypto", webcrypto);
  const cwd = mkdtempSync(join(tmpdir(), "git-ssh-"));
  dirs.push(cwd);
  if (subdir) mkdirSync(join(cwd, subdir));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const write = (name: string, s: string) => writeFileSync(join(cwd, name), s);
  const read = (name: string) => readFileSync(join(cwd, name), "utf8");
  if (!empty) {
    git("init", "-b", "main");
    git("config", "user.name", "tester");
    git("config", "user.email", "tester@example.com");
    git("config", "core.autocrlf", "false");
    write("a.txt", "first\nsecond\n");
    git("add", ".");
    git("commit", "-m", "initial");
  }
  const shell =
    process.platform === "win32"
      ? join(
          dirname(
            execFileSync("where.exe", ["git"], { encoding: "utf8" }).split(
              /\r?\n/,
            )[0]!,
          ),
          "../bin/bash.exe",
        )
      : "sh";
  const records: RemoteProjectRecord[] = [];
  const provider = createRemoteGitProvider({
    listProjectsForConnection: (id: string) =>
      records.filter((r) => r.connectionId === id),
    addProject: vi.fn((connectionId: string, remoteRoot: string) =>
      Promise.resolve({
        connectionId,
        remoteRoot,
        workspacePath: formatRemoteProjectPath("linked", remoteRoot),
        projectId: "linked",
        agentCwd: "linked",
        name: "linked",
        createdAt: "",
        lastOpenedAt: "",
      }).then((r) => {
        records.push(r);
        return r;
      }),
    ),
    getById: () => ({
      projectId: "fixture",
      connectionId: "local",
      remoteRoot: "/repo",
      workspacePath: project,
      agentCwd: "repo",
      name: "repo",
      createdAt: "",
      lastOpenedAt: "",
    }),
    gitStatus: vi.fn().mockResolvedValue({
      repoRoot: "/repo",
      branch: "main",
      watchPaths: [],
      changes: [],
    }),
    gitDiff: vi.fn(),
    execCommand: ({ command, remoteRoot, connectionId }) => {
      expect([remoteRoot, connectionId]).toEqual(["/repo", "local"]);
      const r = spawnSync(shell, ["-c", command], {
        cwd: join(cwd, subdir),
        encoding: "utf8",
        timeout: 12000,
        env: {
          ...process.env,
          GIT_ALLOW_PROTOCOL: "file",
          GIT_CONFIG_GLOBAL: command.includes("git clone ")
            ? join(cwd, ".git", "config")
            : join(cwd, "empty-config"),
        },
      });
      if (r.error) throw r.error;
      return Promise.resolve({
        opId: "test",
        stdout: r.stdout.slice(0, 262144),
        stderr: r.stderr,
        exitCode: r.status ?? -1,
        timedOut: false,
        truncated: Buffer.byteLength(r.stdout) > 262144,
        cancelled: false,
      });
    },
  });
  const gitGraph = vi.fn((log: string) =>
    Promise.resolve({
      rows: [
        {
          hash: log.split("\0")[0]!,
          subject: "initial",
          author: "tester",
          time: 123,
          parents: [],
          refs: "HEAD",
          graph: { col: 0, width: 1, color: 4, edges: [] },
        },
      ],
      more: false,
      lanes: [],
    }),
  );
  const panel = { ...panelService, gitGraph };
  const host = createGitHost(
    () => false,
    panel,
    () => provider,
  );
  return {
    git,
    write,
    read,
    host,
    gitGraph,
    act: (a: GitAction) => host.action!(project, a),
  };
}
it("SSH 一次读取非当前分支的跟踪差距，并可从所选分支创建而不切换",async()=>{
 const {git,host,act}=setup();
 git("branch","base");
 git("branch","--track","second","base");
 git("commit","--allow-empty","-m","new");
 git("branch","-f","second","HEAD");
 expect(await host.branches!(project)).toContainEqual(expect.objectContaining({name:"second",tracking:[1,0]}));
 await act({kind:"create",branch:"fork",start:"refs/heads/base"});
 expect(git("rev-parse","fork")).toBe(git("rev-parse","base"));
 expect(git("rev-parse","HEAD")).not.toBe(git("rev-parse","base"));
},30000);
// Windows 首次启动 Git Bash、初始化真实仓库及多次查询共用用例预算。
// 保留每个 shell 命令独立的 12 秒超时，启动失败直接报告原始错误。
it("SSH 历史、详情和行追溯使用同一个远端仓库", async () => {
  const { git, host, gitGraph } = setup();
  const hash = git("rev-parse", "HEAD");
  const query = { search: "initial", lanes: [[hash, 4] as [string, number]] };
  const page = await host.history!(project, query);
  expect(gitGraph).toHaveBeenCalledWith(
    expect.stringContaining(hash + "\0\0initial\0tester\0"),
    query,
  );
  expect(page.rows[0]).toMatchObject({
    hash,
    subject: "initial",
    author: "tester",
    graph: { col: 0 },
  });
  const patch = await host.inspect!(project, {
    kind: "filePatch",
    path: "a.txt",
    hash,
  });
  expect(patch).toContain("+++ b/a.txt");
  expect(patch).not.toContain("b/b.txt");
  const detail = await host.inspect!(project, { kind: "detail", hash });
  expect(detail).toContain(hash + "\0\0tester\0");
  expect(detail).toContain(" A\0a.txt\0");
  expect(detail).toContain("2\t0\ta.txt\0");
  expect(
    await host.inspect!(project, { kind: "blame", hash, path: "a.txt" }),
  ).toContain(hash);
}, 20000);

it("插件公开远程历史和分支上游，行追溯只接受项目内路径", async () => {
  const { host, git } = setup();
  git("branch", "topic");
  const { createProjectGitQuery } =
    await import("../../../src/plugins/git/repository/projectQuery.ts");
  const { view } = createProjectGitQuery(project, host);
  expect((await view.history!({})).rows).toHaveLength(1);
  expect(await view.branches!()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "topic", current: false }),
    ]),
  );
  expect(
    await view.inspect!({ kind: "detail", hash: git("rev-parse", "HEAD") }),
  ).toContain("initial");
}, 20000);

it("SSH 按行提交后保留另一行及无关暂存内容，旧预览不得重用", async () => {
  const { act, git, write } = setup();
  write("other", "keep");
  git("add", "other");
  write("a.txt", "new1\nnew2\n");
  const files = [{ path: "a.txt", staged: false }];
  const { token, text } = await act({ kind: "preview", files });
  const lines = text
    .split("\n")
    .flatMap((s, i) => (["-first", "+new1"].includes(s) ? [i] : []));
  await act({
    kind: "commit",
    files: [{ ...files[0]!, lines }],
    message: "first only",
    amend: false,
    token,
  });
  expect(git("show", "HEAD:a.txt")).toBe("new1\nsecond");
  expect(git("diff", "--cached", "--name-only")).toBe("other");
  expect(git("diff")).toContain("+new2");
  await expect(
    act({ kind: "commit", files, message: "stale", amend: false, token }),
  ).rejects.toThrow();
}, 20000);

it("远程分支从创建到重命名、比较、合并和安全删除", async () => {
  const { act, git, write } = setup();
  await act({ kind: "create", branch: "topic" });
  await act({ kind: "rename", branch: "topic", name: "review" });
  git("switch", "review");
  write("test", "ok");
  git("add", ".");
  git("commit", "-m", "remote");
  git("switch", "main");
  expect((await act({ kind: "compare", branch: "review" })).text).toContain(
    "1\t0\ttest\0",
  );
  await act({ kind: "integrate", mode: "merge", target: "review" });
  const { token } = await act({ kind: "delete", branch: "review" });
  expect(git("branch", "--list", "review")).toContain("review");
  await act({ kind: "delete", branch: "review", token });
  expect(git("branch", "--list", "review")).toBe("");
}, 30000);

it("远端冲突三方读取、拒绝覆盖外部编辑并继续合并", async () => {
  const { act, git, write, read, host } = setup();
  git("switch", "-c", "topic");
  write("a.txt", "right\n");
  git("commit", "-am", "topic");
  git("switch", "main");
  write("a.txt", "left\n");
  git("commit", "-am", "main");
  await expect(
    act({ kind: "integrate", mode: "merge", target: "topic" }),
  ).rejects.toThrow();
  expect(await host.status(project)).toMatchObject({
    operation: "merge",
    changes: [{ source: "conflict", path: "a.txt" }],
  });
  const load = () => act({ kind: "conflict", path: "a.txt" });
  const c = await load();
  expect(JSON.parse(c.text)).toMatchObject({
    base: "first\nsecond\n",
    left: "left\n",
    right: "right\n",
  });
  const resolve = (token: string) =>
    act({ kind: "resolve", token, content: "both\n", path: "a.txt" });
  write("a.txt", "external");
  await expect(resolve(c.token)).rejects.toThrow();
  expect(read("a.txt")).toBe("external");
  const done=await resolve((await load()).token);
  expect(done.token).toBeTruthy()
  await act({kind:"unresolve",path:"a.txt",token:done.token})
  await resolve((await load()).token);
  await act({ kind: "resume", operation: "merge", step: "continue" });
  expect(git("show", "HEAD:a.txt")).toBe("both");
}, 30000);

it("远程临时保存预览和恢复并移除后 Hard 回退先核对并保留备份", async () => {
  const { act, git, write, read } = setup();
  const target = git("rev-parse", "HEAD");
  write("a.txt", "two");
  git("commit", "-am", "second");
  write("a.txt", "dirty");
  await act({ kind: "stashSave", message: "test", untracked: false });
  const list = (await act({ kind: "stashes" })).text;
  expect(list).toMatch(/^[a-f0-9]{40} \d+ On .+: test/m);
  const id = list.split(" ")[0]!;
  expect((await act({ kind: "stash", step: "preview", id })).text).toContain(
    "dirty",
  );
  await act({ kind: "stash", step: "pop", id });
  expect(read("a.txt")).toBe("dirty");
  const reset = (token = "") =>
    act({ kind: "reset", mode: "hard", backup: true, target, token });
  const preview = await reset();
  expect(preview.text).toContain("second");
  expect(preview.text.split("\0").slice(0,3)).toEqual(["reset-v1",expect.stringMatching(/^[a-f0-9]{40,64}$/),target]);
  expect(preview.text).toMatch(/\d+\t\d+\t[^\0]+\0/);
  write("a.txt", "new");
  await expect(reset(preview.token)).rejects.toThrow();
  await reset((await reset()).token);
  expect(git("rev-parse", "HEAD")).toBe(target);
  expect(git("stash", "show", "-p")).toContain("+new");
  expect(git("branch", "--list", "aaw-backup/*")).toContain("aaw-backup/");
}, 30000);

it("远程地址、上游、强推租约和拉取策略", async () => {
  const { act, git } = setup();
  await act({
    kind: "saveRemote",
    remote: "team",
    url: "ssh://git@example.org/team",
    edit: false,
  });
  const special = "ssh://git@example.org:443/demo";
  git("config","remote.team.promisor","true");
  git("config","remote."+special+".partialclonefilter","blob:none");
  const list = await act({ kind:"remotes" });
  expect(list.text).toContain("team");
  expect(list.text).not.toContain(special);
  expect(list.partialRemotes).toEqual([special]);
  await act({
    kind: "pushUrl",
    remote: "team",
    url: "ssh://git@example.org/publish",
  });
  expect(
    (
      await act({
        kind: "remoteAddress",
        remote: "team",
        push: true,
        step: "list",
        url: "",
      })
    ).text,
  ).toContain("publish");
  await expect(act({
    kind:"remoteAddress", remote:"team", step:"add", push:true,
    url:"ssh://git@example.org/publish",
  })).rejects.toThrow("已存在");
  await act({ kind: "removeRemote", remote: "team" });
  git("remote", "add", "team", ".");
  git("branch", "review");
  const preview = await act({
    kind: "previewPush",
    remote: "team",
    branch: "review",
  });
  await act({
    kind: "push",
    force: true,
    remote: "team",
    branch: "review",
    token: preview.token,
  });
  await act({ kind: "fetch", prune: true, remote: "team" });
  await act({ kind: "upstream", branch: "main", upstream: "team/review" });
  await act({
    kind: "pull",
    strategy: "rebase",
    remote: "team",
    branch: "review",
  });
  await act({
    kind: "pull",
    strategy: "merge",
    remote: "team",
    branch: "review",
  });
}, 30000);

it("远端文件比较及撤销只影响所选路径，切换可智能携带修改", async () => {
  const { act, git, write, read } = setup();
  const target = git("rev-parse", "HEAD");
  await act({
    kind: "fromCommit",
    mode: "branch",
    name: "review",
    target,
    root: "",
  });
  await act({ kind: "fromCommit", mode: "tag", name: "v1", target, root: "" });
  write("a.txt", "edited");
  expect(
    (
      await act({
        kind: "fileChange",
        mode: "branch",
        reference: "review",
        token: "",
        path: "a.txt",
      })
    ).text,
  ).toContain("+edited");
  await act({ kind: "switch", branch: "review", carry: "smart" });
  expect(read("a.txt")).toBe("edited");
  const discard = (token = "") =>
    act({
      kind: "fileChange",
      mode: "discard",
      reference: "",
      token,
      path: "a.txt",
    });
  const old = await discard();
  write("a.txt", "new");
  await expect(discard(old.token)).rejects.toThrow();
  expect(read("a.txt")).toBe("new");
  await discard((await discard()).token);
  expect(read("a.txt")).toContain("first");
}, 30000);

it("远端工作树按真实清单核对，禁止移除含未保存文件的目录", async () => {
  const { act, git } = setup();
  const root = git("rev-parse", "--show-toplevel") + "/managed";
  git("branch","start");
  git("commit","--allow-empty","-m","later");
  await expect(act({kind:"worktreeTarget",root,branch:"main"})).rejects.toThrow("已存在");
  const preview=await act({kind:"worktreeTarget",root,branch:"feature/demo"});
  expect((await act({kind:"worktrees"})).text).not.toContain(preview.text);
  const { text: path } = await act({
    kind: "worktreeAdd",
    root,
    branch: "feature/demo",
    start:"refs/heads/start",
  });
  expect(path).toBe(preview.text);
  expect(git("rev-parse","feature/demo")).toEqual(git("rev-parse","start"));
  expect((await act({ kind: "worktrees" })).text).toContain("worktree " + path);
  expect((await act({ kind: "worktreeOpen", path })).text).toBe(
    formatRemoteProjectPath("linked", path),
  );
  expect((await act({ kind: "worktrees" })).treeProjects?.[path]).toBe(
    formatRemoteProjectPath("linked", path),
  );
  await expect(
    act({ kind: "worktreeOpen", path: "/unrelated" }),
  ).rejects.toThrow();
  expect(
    (await act({ kind: "worktreeInfo", path, size: true })).text,
  ).toContain("feature/demo");
  writeFileSync(join(path, "dirty"), "keep");
  await expect(act({ kind: "worktreeRemove", path })).rejects.toThrow();
  expect(readFileSync(join(path, "dirty"), "utf8")).toBe("keep");
  rmSync(join(path, "dirty"));
  await act({ kind: "worktreeRemove", path });
  expect(git("worktree", "list")).not.toContain(path);
}, 30000);

it("SSH 克隆只在成功后登记远端目录，同名目录不能覆盖", async () => {
  const { git, act } = setup();
  const dir = mkdtempSync(join(tmpdir(), "origin-"));
  dirs.push(dir);
  git("clone", "--bare", ".", dir);
  git(
    "config",
    "url." + dir.replaceAll("\\", "/") + ".insteadOf",
    "ssh://git@example.org/repo",
  );
  expect((await act({kind:"cloneBranches",url:"ssh://git@example.org/repo"})).text).toBe("main")
  await expect(act({kind:"cloneBranches",url:"--upload-pack=bad"})).rejects.toThrow()
  const clone = () =>
    act({
      kind: "cloneRepo",
      job: "clone-1",
      branch: "main",
      name: "copy",
      url: "ssh://git@example.org/repo",
    });
  expect((await clone()).text).toContain("//aaw-remote/linked/repo/copy");
  await expect(clone()).rejects.toThrow();
  expect(git("-C", "copy", "log", "-1", "--format=%s")).toBe("initial");
}, 30000);

it("首次推送绑定当前分支和上游，切换到同提交的另一分支也使预览失效", async () => {
  const { act, git } = setup();
  git("remote", "add", "team", ".");
  const target = { remote: "team", branch: "publish" };
  const preview = () => act({ kind: "previewPush", ...target });
  const push = (token: string) =>
    act({ kind: "push", ...target, token, force: false });
  const first = await preview();
  git("switch", "-c", "other");
  await expect(push(first.token)).rejects.toThrow("预览");
  await push((await preview()).token);
  expect(git("config", "branch.other.merge")).toBe("refs/heads/publish");
}, 30000);

it("子目录项目提交只修改子目录的同名文件", async () => {
  const { write, git, act } = setup("sub");
  write("a.txt", "outside");
  write("sub/a.txt", "inside");
  const files = [{ path: "a.txt", staged: false }];
  const preview = await act({ kind: "preview", files });
  expect(preview.text).not.toContain("outside");
  expect(preview.paths).toEqual(["a.txt"]);
  await act({
    kind: "commit",
    files,
    token: preview.token,
    amend: false,
    message: "inside",
  });
  expect(git("show", "HEAD:sub/a.txt")).toBe("inside");
  expect(git("show", "HEAD:a.txt")).toContain("first");
}, 30000);

it("子目录冲突不会覆盖根目录的同名文件", async () => {
  const { act, git, write, read } = setup("sub");
  write("sub/a.txt", "base");
  git("add", ".");
  git("commit", "-m", "base");
  git("switch", "-c", "topic");
  write("sub/a.txt", "right");
  git("commit", "-am", "topic");
  git("switch", "main");
  write("sub/a.txt", "left");
  git("commit", "-am", "main");
  await expect(
    act({ kind: "integrate", mode: "merge", target: "topic" }),
  ).rejects.toThrow();
  const preview = await act({ kind: "conflict", path: "a.txt" });
  await act({
    kind: "resolve",
    path: "a.txt",
    content: "resolved",
    token: preview.token,
  });
  expect(read("sub/a.txt")).toBe("resolved");
  expect(read("a.txt")).toContain("first");
}, 30000);

it("远端工作树初始化必须预览授权，脚本被替换后原授权失效", async () => {
  const { act, git } = setup();
  const root = git("rev-parse", "--show-toplevel") + "/managed";
  const { text: path } = await act({
    kind: "worktreeAdd",
    root,
    branch: "feature",
  });
  const init = (token = "") =>
    act({ kind: "worktreeSetup", path, script: "setup.sh", token });
  writeFileSync(join(path, "setup.sh"), "echo first > marker");
  const original = await init();
  expect(original.text).toContain("first");
  writeFileSync(join(path, "setup.sh"), "echo second > marker");
  await expect(init(original.token)).rejects.toThrow();
  expect(() => readFileSync(join(path, "marker"))).toThrow();
  await init((await init()).token);
  expect(readFileSync(join(path, "marker"), "utf8").trim()).toBe("second");
}, 30000);

it("远端空目录初始化后可以首次提交，拒绝重复初始化", async () => {
  const { act, git, write } = setup("", true);
  await act({ kind: "init" });
  await expect(act({ kind: "init" })).rejects.toThrow();
  git("config", "user.name", "tester");
  git("config", "user.email", "test@example.com");
  write("first.txt", "hello");
  const files = [{ path: "first.txt", staged: false }];
  const { token } = await act({ kind: "preview", files });
  await act({ kind: "commit", files, token, amend: false, message: "initial" });
  expect(git("show", "HEAD:first.txt")).toBe("hello");
}, 30000);

it("安全切换遇到未提交改动会告知原因且保留编辑", async () => {
  const { act, git, write, read } = setup();
  git("switch", "-qc", "other");
  write("a.txt", "other");
  git("commit", "-qam", "other");
  git("switch", "-q", "main");
  write("a.txt", "mine");
  await expect(
    act({ kind: "switch", branch: "other", carry: "safe" }),
  ).rejects.toThrow(/未提交/);
  expect(read("a.txt")).toBe("mine");
}, 20000);

it("不同推拉地址只向推送地址写入并读取租约", async () => {
  const { git, act } = setup();
  const bare = () => {
    const d = mkdtempSync(join(tmpdir(), "push-"));
    dirs.push(d);
    git("init", "--bare", d);
    return d.replaceAll("\\", "/");
  };
  const from = bare(),
    to = bare();
  git("remote", "add", "team", from);
  git("remote", "set-url", "--push", "team", to);
  const target = { remote: "team", branch: "publish" };
  const preview = () => act({ kind: "previewPush", ...target });
  await act({
    kind: "push",
    ...target,
    token: (await preview()).token,
    force: false,
  });
  expect(git("ls-remote", from)).toBe("");
  expect((await preview()).remoteOid).toBe(git("rev-parse", "HEAD"));
}, 30000);

it("提交期间原索引被外部更新时不重置新暂存内容", async () => {
  const { act, git, write } = setup();
  write(
    ".git/hooks/post-commit",
    "#!/bin/sh\nunset GIT_INDEX_FILE\necho external > a.txt\ngit add a.txt\n",
  );
  chmodSync(
    join(git("rev-parse", "--show-toplevel"), ".git/hooks/post-commit"),
    0o755,
  );
  git("config", "core.hooksPath", ".git/hooks");
  write("a.txt", "mine");
  const files = [{ path: "a.txt", staged: false }];
  const { token } = await act({ kind: "preview", files });
  await expect(
    act({ kind: "commit", files, token, amend: false, message: "mine" }),
  ).rejects.toThrow(/已提交/);
  expect(git("show", "HEAD:a.txt")).toBe("mine");
  expect(git("show", ":a.txt")).toBe("external");
}, 30000);

it("默认拉取遵守仓库配置的合并策略", async () => {
  const { act, git, write } = setup();
  git("remote", "add", "team", ".");
  git("switch", "-qc", "feature");
  write("b", "b");
  git("add", "b");
  git("commit", "-qm", "feature");
  git("switch", "-q", "main");
  write("a.txt", "mine");
  git("commit", "-qam", "mine");
  git("config", "pull.rebase", "false");
  await act({
    kind: "pull",
    strategy: "default",
    remote: "team",
    branch: "feature",
  });
  expect(git("rev-parse", "HEAD^2")).toBe(git("rev-parse", "feature"));
}, 30000);

it("远端大差异在真实传输上限下逐页无损拼接中文长行", async () => {
  const { host, write, git } = setup();
  write("a.txt", "🙂中文".repeat(220000) + "\n");
  const change = {
    source: "unstaged" as const,
    status: "M",
    path: "a.txt",
    oldPath: null,
  };
  const expected = execFileSync("git", ["diff", "--no-color", "--", "a.txt"], {
    cwd: git("rev-parse", "--show-toplevel"),
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  let page = await host.diff(project, change);
  expect(page?.next).toBeDefined();
  let actual = page.patch;
  for (let i = 0; page.next && i < 30; i++) {
    page = await host.diff(project, { ...change, cursor: page.next });
    actual += page.patch;
  }
  expect(page.next).toBeUndefined();
  expect(actual.length).toBe(expected.length);
  expect(actual === expected).toBe(true);
}, 60000);

it("远端暂存分页拒绝拼接同长度的新版本", async () => {
  const { host, write, git } = setup();
  write("a.txt", "a".repeat(220000));
  git("add", "a.txt");
  write("a.txt", "unstaged");
  const change = {
    source: "staged" as const,
    status: "M",
    path: "a.txt",
    oldPath: null,
  };
  const first = await host.diff(project, change);
  expect(first.next).toBeDefined();
  write("a.txt", "b".repeat(220000));
  git("add", "a.txt");
  await expect(
    host.diff(project, { ...change, cursor: first.next }),
  ).rejects.toThrow(/已变化/);
}, 30000);

it("远端分支分页只对比共同祖先到 HEAD，排除工作区编辑", async () => {
  const { host, git, write } = setup();
  git("branch", "base");
  git("branch", "--set-upstream-to=base");
  write("a.txt", "committed".repeat(25000));
  git("commit", "-qam", "ahead");
  write("a.txt", "uncommitted");
  const page = await host.diff(project, {
    source: "branch",
    status: "M",
    path: "a.txt",
    oldPath: null,
  });
  expect(page?.next).toBeDefined();
  expect(page.patch.includes("+committed")).toBe(true);
  expect(page.patch.includes("uncommitted")).toBe(false);
}, 30000);

it("远端新文件支持分页并保留带空格和单引号的文件名", async () => {
  const { host, write } = setup();
  const path = "a b'c.txt";
  write(path, "Hello\n".repeat(40000));
  const page = await host.diff(project, {
    source: "untracked",
    status: "?",
    path,
    oldPath: null,
  });
  expect(page?.next).toBeDefined();
  expect(page.patch.includes("--- /dev/null")).toBe(true);
  expect(page.patch.includes("+Hello")).toBe(true);
  expect(page.untrackedLines).toBe(40000);
}, 30000);

it("SSH 切换远程分支首次建立跟踪，再次使用原本地分支，目标错误时不动文件", async () => {
  const { act, git, write, read } = setup();
  git("remote", "add", "origin", ".");
  git("update-ref", "refs/remotes/origin/feature/ui", "HEAD");
  const pick = {
    kind: "switch",
    branch: "origin/feature/ui",
    carry: "safe",
  } as const;
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  await act({ ...pick, branch: "origin/main" });
  await act(pick);
  expect(git("branch", "--show-current")).toBe("feature/ui");
  git("commit", "--allow-empty", "-m", "local");
  const tip = git("rev-parse", "HEAD");
  await act({ ...pick, branch: "origin/main" });
  expect(git("branch", "--show-current")).toBe("main");
  expect(git("for-each-ref", "--format=%(upstream)", "refs/heads/main")).toBe(
    "",
  );
  await act(pick);
  expect(git("rev-parse", "HEAD")).toBe(tip);
  git("update-ref", "refs/remotes/other/feature/ui", "HEAD");
  write("a.txt", "mine");
  await expect(
    act({ ...pick, branch: "other/feature/ui", carry: "stash" }),
  ).rejects.toThrow();
  await expect(
    act({ ...pick, branch: "origin/gone", carry: "smart" }),
  ).rejects.toThrow();
  expect(read("a.txt")).toBe("mine");
  expect(git("stash", "list")).toBe("");
}, 30000);

it("SSH 同名本地和远程分支分别切换，过期选择不能变成创建", async () => {
  const { act, git, write, read } = setup();
  git("remote", "add", "origin", ".");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("branch", "origin/main");
  const pick = {
    kind: "switch",
    branch: "origin/main",
    carry: "safe",
  } as const;
  await expect(act(pick)).rejects.toThrow("同名");
  await act({ ...pick, source: "local" });
  expect(git("branch", "--show-current")).toBe("origin/main");
  await act({ ...pick, source: "remote" });
  expect(git("branch", "--show-current")).toBe("main");
  git("branch", "-d", "origin/main");
  await expect(act({ ...pick, source: "local" })).rejects.toThrow("目标分支");
  git("update-ref", "refs/remotes/origin/修复/一", "HEAD");
  write("a.txt", "mine\n");
  await act({
    ...pick,
    branch: "origin/修复/一",
    carry: "smart",
    source: "remote",
  });
  expect(git("branch", "--show-current")).toBe("修复/一");
  expect(read("a.txt")).toBe("mine\n");
}, 30000);

it("SSH 图片按提交与首父读取，忽略工作区和非图片",async()=>{
  const {host,git,write}=setup();
  const path="my icon.webp";
  for(const v of ["one","two"]){
    write(path,"RIFF0000WEBP"+v);
    git("add",path);
    git("commit","-m",v);
  }
  const hash=git("rev-parse","HEAD");
  write(path,"different");
  for(const parent of [true,false]){
    expect(await host.inspect!(project,{kind:"fileImage",path,hash,parent})).toBe("data:image/webp;base64,"+btoa("RIFF0000WEBP"+(parent?"one":"two")));
  }
  expect(await host.inspect!(project,{kind:"fileImage",path:"a.txt",hash,parent:false})).toBe("");
});
