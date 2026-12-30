import { afterEach, assert, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { createCodehubHost } from "../../../src/plugins/host/adapters/codehub.ts";
import { HostResources } from "../../../src/plugins/host/lifecycle/effects.ts";
import type {
  CodehubHost,
  CodehubInstallProgress,
  CodehubInstallResult,
  CodehubRunResult,
} from "../../../src/plugins/host/types.ts";
import { createCodehubCli } from "../../../src/plugins/git/codehub/cli.ts";
import {
  displayReviewBody,
  loadCodehubPersonalInbox,
  readGithubPull,
  repositoryOf,
  githubRepoKey,
  listGithubPullFiles,
  listGithubReviewComments,
} from "../../../src/plugins/git/review/codehubReview.ts";
import { createCodehubReviewWorkspace } from "../../../src/plugins/git/review/githubReviewWorkspace.ts";
import { createReviewGroupPreferences } from "../../../src/plugins/git/review/reviewGroups.ts";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const controller = new AbortController();
const repository = {
  ...repositoryOf("infra/tools/desktop", "open"),
  kind: "cr" as const,
};
const detail = {
  iid: 1832,
  state: "opened",
  diff_refs: { head_sha: "abc" },
  title: "新请求",
};
const result = (data: unknown): CodehubRunResult => ({
  ok: true,
  code: 0,
  stdout: JSON.stringify(data),
  stderr: "",
  durationMs: 1,
});
function fixture(response: (args: readonly string[]) => CodehubRunResult) {
  const host = {
    authStatus: () =>
      Promise.resolve({ configured: true, masked: "********", source: "env" }),
    run: vi.fn((args: readonly string[]) => Promise.resolve(response(args))),
  } satisfies CodehubHost;
  const cli = createCodehubCli(host);
  const review = createCodehubReviewWorkspace(sessionStorage, cli);
  after.push(() => review.dispose());
  return { cli, review, host };
}
const after: (() => void)[] = [];
afterEach(() => {
  vi.mocked(listen).mockReset();
  after.splice(0).forEach((f) => f());
  sessionStorage.clear();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("宿主传递独立参数和超时，省略的工作目录为 null", async () => {
  const invoke = vi.fn().mockResolvedValue(result({}));
  const host = createCodehubHost(invoke);
  await host.authStatus();
  await host.run(["user", "view"]);
  await host.run(
    ["review", "list", "1832", "-p", "infra/tools/desktop"],
    "D:/work",
    5000,
  );
  expect(invoke.mock.calls).toEqual([
    ["codehub_auth_status"],
    ["codehub_run", { args: ["user", "view"], cwd: null, timeoutMs: null }],
    [
      "codehub_run",
      {
        args: ["review", "list", "1832", "-p", "infra/tools/desktop"],
        cwd: "D:/work",
        timeoutMs: 5000,
      },
    ],
  ]);
});
it("先订阅再安装，重复进入共享一次安装及最新进度，完成后解除订阅", async () => {
  const registration = deferred<() => void>();
  const installation = deferred<CodehubInstallResult>();
  const stop = vi.fn();
  vi.mocked(listen).mockReturnValueOnce(registration.promise);
  const invoke = vi.fn().mockReturnValueOnce(installation.promise);
  const { install } = createCodehubCli(createCodehubHost(invoke));
  assert.isDefined(install);
  const first = vi.fn();
  const second = vi.fn();
  const request = install(first);
  const joined = install(second);
  await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce());
  expect(invoke).not.toHaveBeenCalled();
  registration.resolve(stop);
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledExactlyOnceWith("codehub_install"),
  );
  const subscription = vi.mocked(listen).mock.calls[0];
  assert.isDefined(subscription);
  const [event, receive] = subscription;
  expect(event).toBe("aaw://codehub-install");
  const payload: CodehubInstallProgress = {
    stage: "installing",
    message: "正在安装 CodeHub CLI",
    output: "added 1 package",
  };
  receive({ event, id: 1, payload });
  const third = vi.fn();
  const reopened = install(third);
  const success = { installed: true, version: "1.2.3" };
  installation.resolve(success);
  await expect(Promise.all([request, joined, reopened])).resolves.toEqual([
    success,
    success,
    success,
  ]);
  for (const listener of [first, second, third])
    expect(listener).toHaveBeenCalledExactlyOnceWith(payload);
  expect(invoke).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});

it("监听失败时不启动安装，调用异常后释放订阅，再次检测仍可返回缺失依赖", async () => {
  const stop = vi.fn();
  vi.mocked(listen)
    .mockRejectedValueOnce(new Error("监听失败"))
    .mockResolvedValue(stop);
  const missing = { installed: false, missing: ["npm"] };
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error("敏感内容"))
    .mockResolvedValueOnce(missing);
  const { install } = createCodehubCli(createCodehubHost(invoke));
  assert.isDefined(install);
  await expect(install(vi.fn())).rejects.toMatchObject({ kind: "unknown" });
  expect(invoke).not.toHaveBeenCalled();
  await expect(install(vi.fn())).rejects.not.toThrow("敏感内容");
  expect(stop).toHaveBeenCalledOnce();
  const previous = vi.mocked(listen).mock.calls[1];
  assert.isDefined(previous);
  const onRetry = vi.fn();
  const retry = install(onRetry);
  previous[1]({
    event: previous[0],
    id: 1,
    payload: { stage: "failed", message: "上次安装失败" },
  });
  await expect(retry).resolves.toEqual(missing);
  expect(onRetry).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(fixture(() => result([])).cli.install).toBeUndefined();
});

it("安装期间卸载宿主立即解除监听，不等待安装结束或重复释放", async () => {
  const resources = new HostResources();
  const stop = vi.fn();
  vi.mocked(listen).mockResolvedValueOnce(stop);
  const pending = deferred<CodehubInstallResult>();
  const invoke = vi.fn().mockReturnValueOnce(pending.promise);
  const { install } = createCodehubHost(invoke, resources);
  assert.isDefined(install);
  const result = install(vi.fn());
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  await resources.dispose();
  expect(stop).toHaveBeenCalledOnce();
  pending.resolve({ installed: true });
  await expect(result).rejects.toThrow("宿主实例正在卸载");
  expect(stop).toHaveBeenCalledOnce();
});

it("草稿仅从待检视排除，普通标题中提到草稿的开放请求仍可检视", async () => {
  const { review } = fixture((args) => {
    const item = { ...detail, path_with_namespace: "infra/tools/desktop" };
    if (!args.includes("open") || !args.includes("cr")) return result([]);
    return result([
      { ...item, draft: true },
      {
        ...item,
        iid: 1833,
        state: "open",
        title: "修复草稿保存",
        merge_status: "can_be_merged",
      },
    ]);
  });
  const inbox = await loadCodehubPersonalInbox(controller.signal, review.read);
  expect(inbox.inspection.map((item) => item.number)).toEqual([1833]);
  expect(inbox.created).toHaveLength(2);
  expect(inbox.merge).toHaveLength(2);
});

it("只查询三个个人分组，按站点、完整项目路径和编号去重，保留不同站点的同号请求", async () => {
  const { host, review } = fixture((args) => {
    const item = {
      ...detail,
      web_url:
        "https://example.invalid/infra/tools/desktop/-/change_requests/1832",
      pipeline_status: "success",
      notes_count: { notes_count: "2" },
      approved_count: 0,
      author: { username: "sam" },
    };
    return result({
      data: {
        items:
          args.at(-1) === "need_my_review"
            ? [
                item,
                { ...item, iid: 3, state: "merged" },
                { ...item, iid: 4, state: "closed" },
                { ...item, iid: 5, state: undefined },
                { ...item, iid: 6, draft: true },
                { ...item, iid: 7, draft: false, work_in_progress: true },
                { ...item, iid: 8, title: "Draft: 更新" },
                { ...item, iid: 9, title: "[WIP] 更新" },
                { ...item, iid: 10, state: "draft" },
                { ...item, iid: 11, state: "open", is_draft: true },
                { ...item, iid: 12, merged: true },
                { ...item, iid: 13, merged_at: "2026-10-01T10:00:00Z" },
                null,
              ]
            : [],
      },
    });
  });
  const inbox = await loadCodehubPersonalInbox(controller.signal, review.read);
  expect(host.run).toHaveBeenCalledTimes(12);
  expect(host.run).toHaveBeenCalledWith([
    "-H",
    "open",
    "cr",
    "list",
    "--personal",
    "--state",
    "opened",
    "--limit",
    "50",
    "--order-by",
    "updated_at",
    "--sort",
    "desc",
    "--scope",
    "need_my_review",
  ]);
  expect(inbox.merge).toHaveLength(0);
  expect(inbox.created).toHaveLength(0);
  expect(
    inbox.inspection.map((i) => githubRepoKey(i.repository)).sort(),
  ).toEqual(["open#infra/tools/desktop", "yellow#infra/tools/desktop"]);
  expect(inbox.inspection[0]).toMatchObject({
    revision: "abc",
    author: "sam",
    notesCount: 2,
    approvedCount: 0,
    pipelineStatus: "success",
  });
});
it("单站点失败可见且保留其余站点，全部失败显示原因，取消不再调度", async () => {
  const failure = { ...result([]), ok: false, code: 1, stderr: "未授权" };
  const { host, review } = fixture((args) =>
    args[1] === "yellow"
      ? failure
      : result([
          {
            iid: 7,
            state: "open",
            target_project: { path_with_namespace: "team/repo" },
          },
        ]),
  );
  const inbox = await loadCodehubPersonalInbox(controller.signal, review.read);
  expect(inbox.warning).toContain("yellow");
  expect(inbox.created).toHaveLength(1);
  vi.mocked(host.run).mockResolvedValue(failure);
  await expect(
    loadCodehubPersonalInbox(controller.signal, review.read),
  ).rejects.toMatchObject({ kind: "auth" });
  vi.mocked(host.run).mockClear();
  const abort = new AbortController();
  abort.abort();
  await expect(
    loadCodehubPersonalInbox(abort.signal, review.read),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(host.run).not.toHaveBeenCalled();
});
it("项目模式决定 MR 或 CR，详情与文件、行级讨论保留原始站点和旧侧行号", async () => {
  const { cli, host, review } = fixture((args) => {
    if (args.includes("project"))
      return result({
        develop_mode: args.includes("team/repo") ? "normal" : "change",
      });
    if (args.includes("changes"))
      return result({
        changes: [
          {
            old_path: "a",
            new_path: "b",
            renamed_file: true,
            diff: "@@ -1 +1 @@\n-x\n+y\n",
          },
          { old_path: "gone", deleted_file: true },
        ],
      });
    if (args.includes("review"))
      return result({
        discussions: [
          {
            id: "abc",
            notes: [
              { id: 1, system: true, position: { old_path: "a", old_line: 8 } },
              { id: "n-2", body: "注意" },
            ],
          },
        ],
      });
    if (args.includes("view")) return result(detail);
    return result([]);
  });
  await cli.listRequests({ project: "team/repo" });
  expect(host.run).toHaveBeenCalledWith([
    "mr",
    "list",
    "-p",
    "team/repo",
    "--state",
    "opened",
    "--limit",
    "100",
    "--order-by",
    "updated_at",
    "--sort",
    "desc",
  ]);
  await cli.viewRequest("infra/tools/desktop", 1832, undefined, "open");
  expect(host.run).toHaveBeenCalledWith([
    "-H",
    "open",
    "cr",
    "view",
    "1832",
    "-p",
    "infra/tools/desktop",
  ]);
  expect(
    await readGithubPull(repository, 1832, controller.signal, review.read),
  ).toMatchObject({ head: { sha: "abc" }, state: "open" });
  const files = await listGithubPullFiles(
    repository,
    1832,
    controller.signal,
    review.read,
  );
  expect(files.items[0]).toMatchObject({
    filename: "b",
    previous_filename: "a",
    additions: 1,
    deletions: 1,
  });
  expect(files.items[1]?.filename).toBe("gone");
  const notes = await listGithubReviewComments(
    repository,
    1832,
    controller.signal,
    review.read,
  );
  expect(notes.items).toMatchObject([
    { discussion: "abc", body: "注意", path: "a", line: 8, side: "LEFT" },
  ]);
});
it("只读取讨论，保留已解决批注、多个作者及新侧行位置", async () => {
  const { host, review } = fixture(() =>
    result({
      discussions: [
        {
          id: "thread-1",
          resolved: true,
          position: { new_path: "src/main.ts", new_line: 42 },
          notes: [
            {
              id: "a",
              author: { username: "lin" },
              body: "请检查初始值。\n\n<!-- aaw-review:fe7f09c1-d58a-40f6-bda2-c9693988f885 -->",
            },
            { id: "b", author: { username: "sam" }, body: "已处理。" },
            { id: "c", system: true, body: "已解决讨论" },
          ],
        },
      ],
    }),
  );
  const notes = await listGithubReviewComments(
    repository,
    1832,
    controller.signal,
    review.read,
  );
  expect(host.run).toHaveBeenCalledExactlyOnceWith([
    "-H",
    "open",
    "review",
    "list",
    "1832",
    "-p",
    "infra/tools/desktop",
    "--limit",
    "100",
    "--source",
    "all",
  ]);
  const location = {
    discussion: "thread-1",
    resolved: true,
    path: "src/main.ts",
    line: 42,
    side: "RIGHT",
  };
  expect(notes.items).toMatchObject([
    { ...location, user: { login: "lin" } },
    { ...location, user: { login: "sam" } },
  ]);
  expect(notes.items.map(displayReviewBody)).toEqual([
    "请检查初始值。",
    "已处理。",
  ]);
});
it("旧四组顺序保留有效顺序", () => {
  const prefs = createReviewGroupPreferences(sessionStorage);
  sessionStorage.setItem(
    "aaw-desktop/layout/review-group-order/v1/me",
    JSON.stringify(["created", "approval", "inspection", "merge"]),
  );
  expect(prefs.read("me")).toEqual(["created", "inspection", "merge"]);
});
it("CLI 启动失败、无效 JSON 和无法识别的响应都给出明确错误", async () => {
  const { cli, host } = fixture(() => ({
    ...result([]),
    ok: false,
    failure: "spawn",
  }));
  await expect(cli.user()).rejects.toThrow("无法启动 codehub-cli");
  vi.mocked(host.run)
    .mockResolvedValueOnce({ ...result({}), stdout: "not-json" })
    .mockResolvedValueOnce(result({ wrong: true }));
  await expect(cli.user()).rejects.toThrow("JSON");
  await expect(cli.threads("team/project", 1)).rejects.toThrow("列表格式");
});

it("首次打开和重试均指定 Yellow 验证身份，缺少 CLI 时不请求分组", async () => {
  const { review, host } = fixture((args) =>
    result(args.includes("user") ? { username: "me" } : []),
  );
  expect(host.run).not.toHaveBeenCalled();
  vi.mocked(host.run).mockResolvedValueOnce({
    ...result(null),
    ok: false,
    failure: "missing",
  });
  await Promise.all([review.openInbox("me"), review.openInbox("me")]);
  expect(host.run).toHaveBeenCalledTimes(1);
  const viewerArgs = ["-H", "yellow", "user", "view"];
  expect(host.run).toHaveBeenNthCalledWith(1, viewerArgs);
  expect(review.state.getState().inbox).toMatchObject({
    kind: "error",
    error: { kind: "missing" },
  });
  await review.openInbox("me", undefined, true);
  expect(host.run).toHaveBeenNthCalledWith(2, viewerArgs);
  expect(review.state.getState().inbox).toMatchObject({ kind: "ready" });
  await review.openInbox("me");
  expect(host.run).toHaveBeenCalledTimes(14);
});

it("切换账号时丢弃上一个账号尚未返回的身份与分组", async () => {
  const { review, host } = fixture(() => result({ username: "old" }));
  review.setNotesHidden(true);
  const previous = review.openInbox("old");
  review.resetInbox();
  await previous;
  expect(review.state.getState()).toMatchObject({
    notesHidden: false,
    inbox: { kind: "idle" },
    viewer: null,
  });
  expect(host.run).toHaveBeenCalledTimes(1);
});
