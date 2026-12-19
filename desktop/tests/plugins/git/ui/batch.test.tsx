import { it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { GitBatch } from "../../../../src/plugins/git/ui/GitBatch.tsx";
it("显式选择两个仓库，部分失败后仅重试失败仓库", async () => {
  const ok = { text: "", token: "", head: "", remoteOid: "" };
  const first = vi.fn().mockResolvedValue(ok);
  const second = vi
    .fn()
    .mockRejectedValueOnce(new Error("连接失败"))
    .mockResolvedValue(ok);
  const query = (path: string) => ({
    isTrusted: () => true,
    execute: path === "a" ? first : second,
    refresh: async () => {},
    subscribe: () => () => {},
    invalidate: () => {},
    getSnapshot: () => ({
      loading: false,
      data: {
        branch: "main",
        repoRoot: path,
        upstream: "origin/main",
        changes: [],
        watchPaths: [],
      },
    }),
  });
  render(<GitBatch paths={["a", "b"]} query={query} busy={() => false} />);
  fireEvent.click(screen.getByText("批量操作"));
  for (const path of ["a", "b"])
    fireEvent.click(await screen.findByLabelText(path));
  fireEvent.click(screen.getByText("执行 Fetch"));
  fireEvent.click(await screen.findByText("重试失败项"));
  await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(2));
  expect(first).toHaveBeenCalledTimes(1);
});
it("批量推送需要逐仓库预览，再显式确认，忙碌时拒绝切换", async () => {
  const execute = vi.fn().mockResolvedValue({
    text: "2 commits",
    token: "lease",
    head: "abc",
    remoteOid: "old",
  });
  const query = () => ({
    isTrusted: () => true,
    execute,
    refresh: async () => {},
    subscribe: () => () => {},
    invalidate: () => {},
    getSnapshot: () => ({
      loading: false,
      data: {
        branch: "main",
        repoRoot: "repo",
        upstream: "origin/main",
        changes: [],
        watchPaths: [],
      },
    }),
  });
  render(<GitBatch paths={["repo"]} query={query} busy={() => true} />);
  fireEvent.click(screen.getAllByText("批量操作").at(-1)!);
  fireEvent.click(await screen.findByLabelText("repo"));
  fireEvent.click(screen.getByText("预览 Push"));
  await screen.findByText("2 commits");
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("确认 Push"));
  await vi.waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "push",
      branch: "main",
      remote: "origin",
      token: "lease",
      force: false,
    }),
  );
  fireEvent.change(screen.getByLabelText("目标分支"), {
    target: { value: "dev" },
  });
  fireEvent.click(screen.getByText("切换分支"));
  fireEvent.click(screen.getByText("确认切换分支"));
  await screen.findByText(/运行中的会话/);
  expect(execute).toHaveBeenCalledTimes(2);
});
import { createProjectGitQuery } from "../../../../src/plugins/git/repository/projectQuery.ts";
import { formatRemoteProjectPath } from "../../../../src/shared/panelPaths.ts";
it("远程审查允许用户确认 Fetch，断连后刷新核对且不重试", async () => {
  const path = formatRemoteProjectPath("ssh1", "/repo");
  const action = vi.fn().mockRejectedValue(new Error("结果未知"));
  const status = vi.fn().mockResolvedValue({
    repoRoot: path,
    branch: "main",
    changes: [],
    watchPaths: [],
  });
  const { view } = createProjectGitQuery(path, {
    status,
    action,
    watch: vi.fn(),
  });
  const off = view.subscribe(() => {});
  await vi.waitFor(() => expect(view.getSnapshot().data?.repoRoot).toBe(path));
  view.authorize!();
  status.mockClear();
  await expect(
    view.execute!({ kind: "fetch", remote: "origin", prune: false }),
  ).rejects.toThrow("结果未知");
  expect(status).toHaveBeenCalled();
  expect(action).toHaveBeenCalledTimes(1);
  off();
});
it("部分预览失败后保留成功令牌，重试后再统一确认", async () => {
  const ok = {
    text: "预览完成",
    token: "lease",
    head: "abc",
    remoteOid: "old",
  };
  const a = vi.fn().mockResolvedValue(ok),
    b = vi.fn().mockRejectedValueOnce(new Error("断连")).mockResolvedValue(ok);
  const query = (path: string) => ({
    isTrusted: () => true,
    execute: path === "left" ? a : b,
    refresh: async () => {},
    subscribe: () => () => {},
    invalidate: () => {},
    getSnapshot: () => ({
      loading: false,
      data: {
        branch: "main",
        repoRoot: path,
        upstream: "origin/main",
        changes: [],
        watchPaths: [],
      },
    }),
  });
  render(<GitBatch paths={["left", "right"]} query={query} />);
  fireEvent.click(screen.getAllByText("批量操作").at(-1)!);
  for (const path of ["left", "right"])
    fireEvent.click(await screen.findByLabelText(path));
  fireEvent.click(screen.getByText("预览 Push"));
  fireEvent.click(await screen.findByText("重试失败项"));
  fireEvent.click(await screen.findByText("确认 Push"));
  await vi.waitFor(() => expect(a).toHaveBeenCalledTimes(2));
  expect(b).toHaveBeenCalledTimes(3);
});
it("批量选择前可单独信任未打开过的仓库", () => {
  let trusted = false;
  const query = () => ({
    authorize: () => {
      trusted = true;
    },
    isTrusted: () => trusted,
    execute: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
    invalidate: () => {},
    getSnapshot: () => ({
      loading: false,
      data: { branch: "main", repoRoot: "repo", changes: [], watchPaths: [] },
    }),
  });
  render(<GitBatch paths={["repo"]} query={query} />);
  fireEvent.click(screen.getAllByText("批量操作").at(-1)!);
  expect(trusted).toBe(false);
  fireEvent.click(screen.getByText("信任仓库"));
  expect(trusted).toBe(true);
});

it("SSH 断连后不能被后台定时器再次 Fetch", async () => {
  const path = formatRemoteProjectPath("ssh1", "/repo");
  const action = vi.fn().mockRejectedValue(new Error("断连"));
  const status = vi.fn().mockResolvedValue({
    repoRoot: path,
    branch: "main",
    changes: [],
    watchPaths: [],
  });
  const { view } = createProjectGitQuery(path, {
    status,
    action,
    watch: vi.fn(),
  });
  const off = view.subscribe(() => {});
  await vi.waitFor(() => expect(view.getSnapshot().data?.repoRoot).toBe(path));
  vi.useFakeTimers();
  try {
    view.authorize!();
    await expect(
      view.execute!({ kind: "fetch", remote: "origin", prune: false }),
    ).rejects.toThrow("断连");
    await vi.advanceTimersByTimeAsync(600001);
    expect(action).toHaveBeenCalledTimes(1);
  } finally {
    off();
    vi.useRealTimers();
  }
});

it("批量取消等待在途写入，保留成功并标明未执行仓库", async () => {
  let finish!: () => void;
  const execute = vi.fn(
    () =>
      new Promise<{
        text: string;
        token: string;
        head: string;
        remoteOid: string;
      }>((resolve) => {
        finish = () =>
          resolve({ text: "ok", token: "", head: "", remoteOid: "" });
      }),
  );
  const query = (path: string) => ({
    execute,
    isTrusted: () => true,
    refresh: async () => {},
    invalidate: vi.fn(),
    subscribe: () => () => {},
    getSnapshot: () => ({
      loading: false,
      data: { branch: "main", repoRoot: path, changes: [], watchPaths: [] },
    }),
  });
  render(<GitBatch paths={["a", "b", "c"]} query={query} />);
  for (const label of ["批量操作", "a", "b", "c", "执行 Fetch"])
    fireEvent.click(screen.queryByText(label) ?? screen.getByLabelText(label));
  await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByText("取消后续操作"));
  finish();
  await screen.findByText("成功");
  expect(screen.getAllByText("已取消")).toHaveLength(2);
  expect(execute).toHaveBeenCalledOnce();
});

it("批量 SSH 写入结果未知时单独标记，不能作为失败项重试", async () => {
  const execute = vi
    .fn()
    .mockRejectedValue(
      new Error("SSH 操作结果未知，请重连后刷新核对，未自动重试"),
    );
  const path = formatRemoteProjectPath("ssh1", "/repo");
  const query = () => ({
    execute,
    isTrusted: () => true,
    refresh: async () => {},
    invalidate: vi.fn(),
    subscribe: () => () => {},
    getSnapshot: () => ({
      loading: false,
      data: { branch: "main", repoRoot: path, changes: [], watchPaths: [] },
    }),
  });
  render(<GitBatch paths={[path]} query={query} busy={() => false} />);
  fireEvent.click(screen.getByText("批量操作"));
  fireEvent.click(await screen.findByLabelText(path));
  fireEvent.click(screen.getByText("Pull"));
  fireEvent.click(screen.getByText("确认 Pull"));
  await screen.findByText(/结果未知/);
  expect(screen.queryByText("重试失败项")).toBeNull();
  expect(execute).toHaveBeenCalledOnce();
});

it("同仓库批量操作期间，其他入口不能重复提交写入，结束后解锁", async () => {
  const path = "D:/repo";
  const status = vi.fn().mockResolvedValue({
    repoRoot: path,
    branch: "main",
    changes: [],
    watchPaths: [],
  });
  let finish!: () => void;
  const action = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ text: "完成", token: "", head: "", remoteOid: "" });
        }),
    )
    .mockResolvedValue({ text: "完成", token: "", head: "", remoteOid: "" });
  const { view } = createProjectGitQuery(path, {
    status,
    action,
    watch: vi.fn(),
  });
  const off = view.subscribe(() => {});
  try {
    await vi.waitFor(() =>
      expect(view.getSnapshot().data?.repoRoot).toBe(path),
    );
    view.authorize!();
    const fetch = () =>
      view.execute!({ kind: "fetch", remote: "origin", prune: false });
    const first = fetch();
    await expect(fetch()).rejects.toThrow(/正在执行/);
    expect(action).toHaveBeenCalledOnce();
    finish();
    await first;
    await fetch();
    expect(action).toHaveBeenCalledTimes(2);
  } finally {
    off();
  }
});

it("确认 Pull 后预检发现上游变化，不拉取未确认的目标", async () => {
  let upstream = "origin/main";
  const execute = vi.fn();
  const query = () => ({
    execute,
    isTrusted: () => true,
    refresh: () => {
      upstream = "team/other";
      return Promise.resolve();
    },
    invalidate: vi.fn(),
    subscribe: () => () => {},
    getSnapshot: () => ({
      loading: false,
      data: {
        branch: "main",
        repoRoot: "repo",
        upstream,
        changes: [],
        watchPaths: [],
      },
    }),
  });
  render(<GitBatch paths={["repo"]} query={query} busy={() => false} />);
  fireEvent.click(screen.getByText("批量操作"));
  fireEvent.click(await screen.findByLabelText("repo"));
  fireEvent.click(screen.getByText("Pull"));
  fireEvent.click(screen.getByText("确认 Pull"));
  await screen.findByText(/目标已变化/);
  expect(execute).not.toHaveBeenCalled();
  expect(screen.queryByText("重试失败项")).toBeNull();
});

it("操作记录保留安全的成功摘要，隐藏 URL、授权头和带引号的令牌",async()=>{
 const action=vi.fn().mockResolvedValue({text:'已获取 https://user:pass@example.org/repo token="two words"\nAuthorization: Basic abc',head:"",remoteOid:"",token:""})
 const {view}=createProjectGitQuery("D:/repo",{action,status:vi.fn().mockResolvedValue({repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}),watch:vi.fn()})
 const off=view.subscribe(()=>{})
 try{
 await vi.waitFor(()=>expect(view.getSnapshot().data?.branch).toBe("main"))
 view.authorize!()
 await view.execute!({kind:"fetch",remote:"origin",prune:false})
 const detail=view.getSnapshot().log?.[0]?.detail
 expect(detail).toContain("已获取")
 expect(detail).not.toMatch(/words|user:pass|abc/)
 }finally{off()}
})

it("日志显示真实退出码、脱敏命令，未确认写入不伪造状态",async()=>{
 const action=vi.fn().mockRejectedValueOnce(new Error("Git fetch 失败（128） Authorization: Basic confidential")).mockRejectedValueOnce(new Error("结果未知"))
 const {view}=createProjectGitQuery("D:/repo",{action,status:vi.fn().mockResolvedValue({repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}),watch:vi.fn()})
 const off=view.subscribe(()=>{})
 try{
 await vi.waitFor(()=>expect(view.getSnapshot().data?.branch).toBe("main"))
 view.authorize!()
 const fetch=()=>view.execute!({kind:"fetch",remote:"origin",prune:true})
 await expect(fetch()).rejects.toThrow("128")
 expect(view.getSnapshot().log?.[0]).toMatchObject({command:"git fetch --prune origin",exitCode:128})
 expect(JSON.stringify(view.getSnapshot().log)).not.toContain("confidential")
 await expect(fetch()).rejects.toThrow("结果未知")
 expect(view.getSnapshot().log?.[0]?.exitCode).toBeNull()
 }finally{off()}
})

it("保留原生命令退出码和耗时，过滤诊断信息",async()=>{
 const action=vi.fn().mockResolvedValue({text:"Git 操作完成",token:"",remoteOid:"",head:"",commands:[{command:"git push",ms:124,exitCode:0,detail:"诊断输出 1 行 Authorization: Basic private"}]})
 const {view}=createProjectGitQuery("D:/repo",{action,status:vi.fn().mockResolvedValue({repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}),watch:vi.fn()})
 const off=view.subscribe(()=>{})
 try{
 await vi.waitFor(()=>expect(view.getSnapshot().data?.branch).toBe("main"))
 view.authorize!()
 await view.execute!({kind:"push",remote:"origin",branch:"main",force:false,token:"hidden"})
 expect(view.getSnapshot().log?.[0]).toMatchObject({ms:124,exitCode:0})
 expect(view.getSnapshot().log?.[0]?.detail).toContain("诊断输出")
 expect(JSON.stringify(view.getSnapshot().log)).not.toMatch(/private|hidden/)
 }finally{off()}
})
