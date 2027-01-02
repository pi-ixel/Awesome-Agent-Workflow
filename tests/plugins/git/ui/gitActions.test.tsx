import {
  render,
  fireEvent,
  screen,
  within,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { GitActions } from "../../../../src/plugins/git/ui/GitActions.tsx";
import type { GitAction } from "../../../../src/plugins/host/types.ts";

afterEach(cleanup);
it("SSH 工作区开放完整入口并保留切换确认",()=>{
const path=formatRemoteProjectPath("full","/repo")
const execute=vi.fn().mockResolvedValue({text:"origin",token:"",head:"",remoteOid:""})
render(<GitActions project={path} busy={()=>false} data={{repoRoot:path,changes:[],branch:"main",operation:"merge",watchPaths:[]}} query={{history:vi.fn(),execute,refresh:()=>Promise.resolve(),subscribe:()=>()=>{},invalidate:()=>{},getSnapshot:()=>({loading:false})}}/>)
for(const label of ["合并中","提交","临时保存","回退","分支管理"])expect(screen.getByText(label)).toBeVisible()
fireEvent.click(screen.getByText("分支管理"))
fireEvent.change(screen.getByLabelText("目标分支"),{target:{value:"topic"}})
fireEvent.click(screen.getByText("切换"))
expect(screen.getByText("确认执行")).toBeVisible()
expect(execute).not.toHaveBeenCalled()
})
function setup(
  assist?: (prompt: string, signal: AbortSignal) => Promise<string>,
  multi=false,
  notify?: (message:string,error:boolean,action?:{label:string;run:()=>void})=>void,
) {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      text: a.kind === "remotes" ? "origin" : "@@ -1 +1 @@\n-old\n+new\n",
      ...(multi?{paths:["a.ts","b.ts"],text:["a","b"].map(n=>"diff --git a/"+n+".ts b/"+n+".ts\n--- a/"+n+".ts\n+++ b/"+n+".ts\n@@ -1 +1 @@\n-old"+n+"\n+new"+n+"\n").join("")}:{}),
      head: "abc",
      token: "preview",
      remoteOid: "",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      notify={notify}
      assist={assist}
      query={query}
      project="D:/repo"
      busy={() => true}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        upstream:"origin/main",
        watchPaths: [],
        changes: [
          ...(multi?[{source:"staged" as const,status:"M",path:"b.ts",oldPath:null}]:[]),
          { source: "unstaged", status: "M", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  return execute;
}
it("预览后按行提交，提交并推送仍须预览远端", async () => {
  const execute = setup();
  fireEvent.click(screen.getByText("提交"));
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("M · a.ts"));
  fireEvent.change(screen.getByLabelText("提交信息"), {
    target: { value: "fix" },
  });
  fireEvent.click(screen.getByText("预览所选变更"));
  fireEvent.click(await screen.findByLabelText("选择行 2"));
  fireEvent.click(screen.getByText("提交并推送"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "commit",
        token: "preview",
        files: [{ path: "a.ts", staged: false, lines: [1] }],
      }),
    ),
  );
  await screen.findByText("预览推送");
  expect(execute.mock.calls.some(([a]) => a.kind === "push")).toBe(false);
});
it("会话执行期间禁止拉取", async () => {
  const execute = setup();
  fireEvent.click(screen.getByText("拉取"));
  await screen.findByText("origin");
  expect(screen.getByRole("button",{name:"拉取分支"})).toHaveTextContent("main");
  expect(screen.getByText("拉取更新")).toBeEnabled();
  fireEvent.click(screen.getByText("拉取更新"));
  expect(screen.getByRole("alert").textContent).toContain("运行中的会话");
  expect(execute.mock.calls.map(([a]) => a.kind)).toEqual(["remotes"]);
});

it("合并冲突按区块接受传入内容，确认解决后才写入", async () => {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      head: "",
      remoteOid: "",
      token: "v1",
      text:
        a.kind === "conflict"
          ? JSON.stringify({
              base: "before\nbase\n", left: "before\nlocal\n",
              right: "before\nother\n",
              current:
                "before\n<<<<<<< HEAD\nlocal\n=======\nother\n>>>>>>> topic\n",
            })
          : "已标记解决",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      query={query}
      project="D:/repo"
      busy={() => false}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation: "merge",
        watchPaths: [],
        changes: [
          { source: "conflict", status: "UU", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText("解决冲突"));
  fireEvent.click(await screen.findByText("手动合并"));
  fireEvent.click(await screen.findByLabelText("接受右侧第 1 处"));
  expect(screen.getByRole("button",{name:"应用更改"})).toHaveProperty("disabled",true);
  fireEvent.click(screen.getByLabelText("忽略左侧第 1 处"));
  expect(screen.getByText(/传入版本.*topic/)).toBeTruthy();
  expect(screen.getByLabelText("合并结果")).toHaveProperty(
    "value",
    "before\nother\n",
  );
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("应用更改"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "resolve",
      path: "a.ts",
      content: "before\nother\n",
      token: "v1",
    }),
  );
});

function recovery(operation?: "merge" | "rebase", busy=false) {
  const id = "d".repeat(40);
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      head: "",
      remoteOid: "",
      token: "verified",
      text:
        a.kind === "stashes"
          ? id + " note"
          : a.kind === "reset"
            ? "a.ts"
            : "preview",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      query={query}
      project="D:/repo"
      busy={() => busy}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation,
        watchPaths: [],
        changes: [],
      }}
    />,
  );
  return { execute, id };
}
it("合并不能跳过，中止需要确认，取消不会执行", async () => {
  const { execute } = recovery("merge");
  fireEvent.click(screen.getByText("合并中"));
  expect(screen.queryByText("跳过")).toBeNull();
  fireEvent.click(screen.getByText("中止"));
  fireEvent.click(screen.getByText("返回"));
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("中止"));
  fireEvent.click(screen.getByText("确认执行"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "resume",
      operation: "merge",
      step: "abort",
    }),
  );
});

it("临时保存可先预览再弹出，确认指向原记录", async () => {
  const { execute, id } = recovery();
  fireEvent.click(screen.getByText("临时保存"));
  await screen.findByText("preview");
  fireEvent.click(screen.getByLabelText("note 更多操作"));
  fireEvent.click(await screen.findByText("恢复并移除"));
  expect(execute).not.toHaveBeenCalledWith({ kind: "stash", id, step: "pop" });
  fireEvent.click(screen.getByRole("button", { name: "恢复并移除" }));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({ kind: "stash", id, step: "pop" }),
  );
});

it("回退默认 Mixed，先预览实际文件，确认后绑定预览令牌", async () => {
  const { execute } = recovery();
  fireEvent.click(screen.getByText("回退"));
  fireEvent.change(screen.getByLabelText("目标提交"), {
    target: { value: "abc1234" },
  });
  fireEvent.click(screen.getByText("预览回退"));
  await screen.findByText("a.ts");
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("执行回退"));
  fireEvent.click(screen.getByText("确认执行"));
  await waitFor(() =>
    expect(execute).toHaveBeenLastCalledWith({
      kind: "reset",
      mode: "mixed",
      target: "abc1234",
      token: "verified",
      backup: false,
    }),
  );
});

it("变基确认展示源分支和目标分支", async () => {
  const { execute } = recovery();
  fireEvent.click(screen.getByText("分支管理"));
  fireEvent.change(screen.getByLabelText("目标分支"), {
    target: { value: "topic" },
  });
  fireEvent.click(screen.getByText("变基"));
  await screen.findByText(/main.*topic/);
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认执行"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "integrate",
      mode: "rebase",
      target: "topic",
    }),
  );
});

it("冲突读取失败可以留在窗口中重试，不提交旧内容", async () => {
  const execute = vi
    .fn()
    .mockRejectedValueOnce(new Error("文件正在使用"))
    .mockResolvedValue({
      text: JSON.stringify({ left: "a", right: "b", current: "final" }),
      token: "v2",
    });
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  const notify = vi.fn();
  render(
    <GitActions
      query={query}
      notify={notify}
      project="D:/repo"
      busy={() => false}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation: "merge",
        watchPaths: [],
        changes: [
          { source: "conflict", status: "UU", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText("解决冲突"));
  fireEvent.click(await screen.findByText("手动合并"));
  await screen.findByText(/文件正在使用/);
  expect(screen.getByText("外部处理后刷新")).toBeTruthy();
  expect(screen.queryByText("标记解决")).toBeNull();
  fireEvent.click(screen.getByText("重新读取"));
  expect(await screen.findByLabelText("合并结果")).toHaveProperty(
    "value",
    "final",
  );
  expect(notify).not.toHaveBeenCalled();
});

it("新增远程先保存仓库地址，再单独设置推送目标",async()=>{
 const execute=setup();
 fireEvent.click(screen.getByText("远程仓库"));
 await screen.findByText("origin");
 fireEvent.click(screen.getByText("新增远程"));
 fireEvent.change(screen.getByLabelText("远程名称"),{target:{value:"fork"}});
 fireEvent.change(screen.getByLabelText("仓库地址"),{target:{value:"https://example.org/repo"}});
 fireEvent.click(screen.getByText("高级选项"));
 fireEvent.change(screen.getByLabelText("独立推送地址"),{target:{value:"ssh://git@example.org/fork"}});
 fireEvent.click(screen.getByText("添加远程"));
 await waitFor(()=>expect(execute).toHaveBeenCalledWith({kind:"pushUrl",remote:"fork",url:"ssh://git@example.org/fork"}));
 expect(execute.mock.calls.map(([a])=>a.kind).filter(k=>k==="saveRemote"||k==="pushUrl")).toEqual(["saveRemote","pushUrl"]);
});

function delayRemoteAddress() {
  const execute = setup();
  const reply = (text: string) => ({
    text,
    head: "",
    token: "",
    remoteOid: "",
  });
  let finish!: () => void;
  const reading = new Promise<ReturnType<typeof reply>>((resolve) => {
    finish = () => resolve(reply("https://example.org/original"));
  });
  execute.mockImplementation((a) =>
    a.kind === "remoteAddress" ? reading : Promise.resolve(reply("origin")),
  );
  return { execute, finish };
}

it.each([true, false])(
  "读取远程地址时打开编辑器，保留手动填写的内容 (%s)",
  async (typed) => {
    const { finish } = delayRemoteAddress();
    fireEvent.click(screen.getByText("远程仓库"));
    fireEvent.click(await screen.findByLabelText("编辑 origin"));
    const field = screen.getByLabelText("仓库地址");
    if (typed)
      fireEvent.change(field, {
        target: { value: "https://example.org/edit" },
      });
    finish();
    await screen.findByText("https://example.org/original");
    expect(field).toHaveValue(
      typed ? "https://example.org/edit" : "https://example.org/original",
    );
    if (!typed)
      expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  },
);

it.each([true, false])(
  "为已有远程单独设置推送地址，延迟读取为 %s",
  async (delayed) => {
    const { execute, finish } = delayed
      ? delayRemoteAddress()
      : { execute: setup(), finish: () => undefined };
    fireEvent.click(screen.getByText("远程仓库"));
    fireEvent.click(await screen.findByLabelText("编辑 origin"));
    fireEvent.click(screen.getByText("高级选项"));
    fireEvent.change(screen.getByLabelText("独立推送地址"), {
      target: { value: "ssh://git@example.org/fork" },
    });
    fireEvent.click(screen.getByText("保存"));
    finish();
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({
        kind: "pushUrl",
        remote: "origin",
        url: "ssh://git@example.org/fork",
      }),
    );
    expect(execute.mock.calls.some(([a]) => a.kind === "saveRemote")).toBe(
      false,
    );
  },
);

import { formatRemoteProjectPath } from "../../../../src/shared/panelPaths.ts";
it("SSH 获取面板不展示自动获取设置", () => {
  const project = formatRemoteProjectPath("ssh1", "/repo");
  const setAutoFetch = vi.fn();
  render(
    <GitActions
      project={project}
      busy={() => false}
      data={{ repoRoot: project, branch: "main", changes: [], watchPaths: [] }}
      query={{
        execute: vi.fn(),
        setAutoFetch,
        autoFetch: () => true,
        refresh: () => Promise.resolve(),
        subscribe: () => () => {},
        invalidate: () => {},
        getSnapshot: () => ({ loading: false }),
      }}
    />,
  );
  fireEvent.click(screen.getByText("获取"));
  expect(screen.queryByText(/每 10 分钟自动获取/)).toBeNull();
  expect(setAutoFetch).not.toHaveBeenCalled();
});

it("SSH 仅展示支持的操作，确认目标后才切换", async () => {
  const execute = vi
    .fn()
    .mockResolvedValue({ text: "ok", head: "", remoteOid: "", token: "" });
  const path = formatRemoteProjectPath("ssh1", "/repo");
  render(
    <GitActions
      project={path}
      busy={() => false}
      data={{ repoRoot: path, branch: "main", changes: [], watchPaths: [] }}
      query={{
        execute,
        refresh: () => Promise.resolve(),
        subscribe: () => () => {},
        invalidate: () => {},
        getSnapshot: () => ({ loading: false }),
      }}
    />,
  );
  expect(screen.queryByText("提交")).toBeNull();
  fireEvent.click(screen.getByText("分支管理"));
  fireEvent.change(screen.getByLabelText("目标分支"), {
    target: { value: "topic" },
  });
  fireEvent.click(screen.getByText("切换"));
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认执行"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "switch",
      branch: "topic",
      carry: "safe",
    }),
  );
});

it("SSH 只允许快进拉取和预览后普通推送", async () => {
  const execute = vi.fn().mockResolvedValue({
    text: "main 到 review",
    head: "abc",
    remoteOid: "",
    token: "preview",
  });
  const path = formatRemoteProjectPath("ssh1", "/repo");
  render(
    <GitActions
      project={path}
      busy={() => false}
      data={{ repoRoot: path, branch: "main", changes: [], watchPaths: [] }}
      query={{
        execute,
        refresh: () => Promise.resolve(),
        subscribe: () => () => {},
        invalidate: () => {},
        getSnapshot: () => ({ loading: false }),
      }}
    />,
  );
  fireEvent.click(screen.getByText("拉取"));
  expect(screen.getByText("仅快进拉取")).toBeVisible();
  fireEvent.click(screen.getByText("推送"));
  fireEvent.click(screen.getByText("预览推送"));
  await screen.findByText("main 到 review");
  expect(screen.queryByText("带租约强推")).toBeNull();
  fireEvent.click(screen.getByText("确认推送"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "push",
      remote: "origin",
      branch: "main",
      force: false,
      token: "preview",
    }),
  );
});
it("分别查看 Fetch、Push 地址和测试连接，删除需确认", async () => {
  const execute = setup();
  fireEvent.click(screen.getByText("远程仓库"));
  fireEvent.click(await screen.findByLabelText("编辑 origin"));
  fireEvent.click(screen.getByText("高级选项"));
  execute.mockResolvedValue({
    text: "https://example.org/a",
    head: "",
    token: "",
    remoteOid: "",
  });
  fireEvent.click(screen.getByText("查看推送地址"));
  await screen.findByText("https://example.org/a");
  expect(execute).toHaveBeenCalledWith({
    kind: "remoteAddress",
    remote: "origin",
    step: "list",
    push: true,
    url: "",
  });
  fireEvent.click(screen.getByText("测试连接"));
  await waitFor(() =>
    expect(execute).toHaveBeenCalledWith({
      kind: "remoteAddress",
      remote: "origin",
      step: "test",
      push: false,
      url: "",
    }),
  );
  fireEvent.change(screen.getByLabelText("其他地址"), {
    target: { value: "https://example.org/a" },
  });
  await waitFor(()=>expect(screen.getByRole("button",{name:"移除拉取地址"})).toBeEnabled());
  fireEvent.click(screen.getByText("移除拉取地址"));
  expect(screen.getByText("确认移除")).toBeVisible();
});

it("主动生成只发送勾选行，改选后标记过期", async () => {
  const assist = vi.fn(() => Promise.resolve("fix: 删除旧值"));
  setup(assist);
  for (const name of ["提交", "M · a.ts", "预览所选变更"])
    fireEvent.click(screen.getByText(name));
  fireEvent.click(await screen.findByLabelText("选择行 2"));
  expect(assist).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("生成提交信息"));
  await screen.findByDisplayValue("fix: 删除旧值");
  expect(assist).toHaveBeenCalledWith(
    expect.stringContaining("-old"),
    expect.any(AbortSignal),
  );
  expect(assist).not.toHaveBeenCalledWith(
    expect.stringContaining("+new"),
    expect.anything(),
  );
  fireEvent.click(screen.getByLabelText("选择行 2"));
  expect(screen.getByText(/提交信息已过期/)).toBeTruthy();
});
it("冲突建议可拒绝，整文件接受后可撤销", async () => {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      head: "",
      remoteOid: "",
      token: "v1",
      text:
        a.kind === "conflict"
          ? JSON.stringify({
              base: "before\nbase\n", left: "before\nlocal\n",
              right: "before\nother\n",
              current:
                "before\n<<<<<<< HEAD\nlocal\n=======\nother\n>>>>>>> topic\n",
            })
          : "已标记解决",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      assist={() => Promise.resolve("建议结果")}
      query={query}
      project="D:/repo"
      busy={() => false}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation: "merge",
        watchPaths: [],
        changes: [
          { source: "conflict", status: "UU", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText("解决冲突"));
  fireEvent.click(await screen.findByText("手动合并"));

  const result = await screen.findByLabelText<HTMLTextAreaElement>("合并结果");
  await screen.findByLabelText("接受右侧第 1 处");
  const original = result.value;
  fireEvent.click(await screen.findByText("建议当前冲突"));
  fireEvent.click(await screen.findByText("拒绝建议"));
  expect(result.value).toBe(original);
  fireEvent.click(screen.getByText("建议当前冲突"));
  fireEvent.click(await screen.findByText("接受建议"));
  expect(result.value).toBe("before\n建议结果\n");
  fireEvent.click(screen.getByText("撤销"));
  fireEvent.click(screen.getByText("建议整文件"));
  fireEvent.click(await screen.findByText("接受建议"));
  expect(result.value).toBe("建议结果");
  fireEvent.click(screen.getByText("撤销"));
  expect(result.value).toBe(original);
  expect(execute.mock.calls.every(([a]) => a.kind === "conflict")).toBe(true);
});

it("悬浮菜单重命名保留所选分支，需用户填写名称",async()=>{
 const execute=vi.fn()
 render(<GitActions project="D:/repo" data={{repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}} query={{execute,getSnapshot:()=>({loading:false}),invalidate:vi.fn(),refresh:()=>Promise.resolve(),subscribe:()=>()=>{}}} request={{revision:1,source:"branch",intent:{mode:"rename",branch:"topic"}}}/>)
 await screen.findByRole("heading",{name:"重命名"})
 expect(screen.getByText("topic")).toBeVisible()
 expect(execute).not.toHaveBeenCalled()
})

it("从历史检出前明确说明分离 HEAD，取消没有写入",async()=>{
 const execute=vi.fn()
 const target="a".repeat(40)
 render(<GitActions project="D:/repo" data={{repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}} query={{execute,getSnapshot:()=>({loading:false}),invalidate:vi.fn(),refresh:()=>Promise.resolve(),subscribe:()=>()=>{}}} command={{mode:"detach",target}}/>)
 await screen.findByText(/分离 HEAD/)
 fireEvent.click(screen.getByText("返回"))
 expect(execute).not.toHaveBeenCalled()
})

it("文件撤销先展示差异",async()=>{
 const execute=vi.fn().mockResolvedValue({text:"+draft",token:"rev"})
 render(<GitActions project="D:/repo" data={{repoRoot:"D:/repo",branch:"main",changes:[],watchPaths:[]}} query={{execute,getSnapshot:()=>({loading:false}),invalidate:vi.fn(),refresh:()=>Promise.resolve(),subscribe:()=>()=>{}}} request={{revision:1,source:"branch",file:"a.txt",fileAction:"discard"}}/>)
 fireEvent.click(await screen.findByText("预览撤销"))
 await screen.findByText("+draft")
 expect(execute).toHaveBeenCalledTimes(1)
})

it("跨文件按行选择，放大还原保留草稿与每个文件的选择",async()=>{
 const execute=setup(undefined,true)
 for(const text of ["提交","已暂存 · b.ts","M · a.ts","预览所选变更"])fireEvent.click(screen.getByText(text))
 fireEvent.change(screen.getByLabelText("提交信息"),{target:{value:"two"}})
 fireEvent.click(await screen.findByLabelText("选择行 5"))
 fireEvent.click(screen.getByLabelText("选择行 10"))
 fireEvent.click(screen.getByText("放大"))
 fireEvent.click(screen.getByText("还原"))
 fireEvent.click(screen.getByText("提交并推送"))
 await waitFor(()=>expect(execute).toHaveBeenCalledWith(expect.objectContaining({kind:"commit",message:"two",files:[{path:"b.ts",staged:true,lines:[11]},{path:"a.ts",staged:false,lines:[4]}]})))
})

it("超过两千行的预览也能跨页选择，保留原始行号",async()=>{
 const execute=setup()
 for(const text of ["提交","M · a.ts"])fireEvent.click(screen.getByText(text))
 execute.mockResolvedValueOnce({text:"@@ -1 +1,2101 @@\n-old\n"+Array.from({length:2101},(_,i)=>"+line"+i).join("\n"),head:"abc",token:"long",remoteOid:""})
 fireEvent.change(screen.getByLabelText("提交信息"),{target:{value:"big"}})
 fireEvent.click(screen.getByText("预览所选变更"))
 fireEvent.click(await screen.findByLabelText("选择变更块 0"))
 fireEvent.click(screen.getByText("末页"))
 fireEvent.click(screen.getByLabelText("选择行 2102"))
 fireEvent.click(screen.getByText("提交并推送"))
 await waitFor(()=>expect(execute).toHaveBeenCalledWith(expect.objectContaining({kind:"commit",files:[{path:"a.ts",staged:false,lines:[2102]}]})))
})

it("获取认证失败后可检查远程配置，只有显式重试才会再次获取",async()=>{
 const execute=setup()
 execute.mockResolvedValueOnce({text:"origin\nbackup",head:"",token:"",remoteOid:""})
 fireEvent.click(screen.getByText("获取"))
 await screen.findByText("获取远程更新")
 await waitFor(()=>expect(execute).toHaveBeenCalledWith({kind:"remotes"}))
 execute.mockRejectedValueOnce(new Error("Authentication failed"))
 fireEvent.click(screen.getByText("获取远程更新"))
 await screen.findByText("检查远程配置")
 const attempts=()=>execute.mock.calls.filter(([a])=>a.kind==="fetch")
 expect(attempts()).toHaveLength(1)
 fireEvent.click(screen.getByText("重试获取"))
 await waitFor(()=>expect(attempts()).toHaveLength(2))
})

it("删除分支先显示影响，再用预览令牌确认", async()=>{
 const {execute}=recovery()
 fireEvent.click(screen.getByText("分支管理"))
 fireEvent.change(screen.getByLabelText("目标分支"),{target:{value:"topic"}})
 fireEvent.click(screen.getByText("删除"))
 await screen.findByText("preview")
 expect(execute).toHaveBeenCalledTimes(1)
 fireEvent.click(screen.getByText("确认执行"))
 await waitFor(()=>expect(execute).toHaveBeenLastCalledWith({kind:"delete",branch:"topic",token:"verified"}))
})

it("提交中取消在安全点停止，不进入推送也不回滚提交",async()=>{
 const execute=setup()
 for(const name of ["提交","M · a.ts"])fireEvent.click(screen.getByText(name))
 fireEvent.change(screen.getByLabelText("提交信息"),{target:{value:"keep"}})
 fireEvent.click(screen.getByText("预览所选变更"))
 await screen.findByLabelText("选择行 2")
 let done!:()=>void
 execute.mockImplementationOnce(()=>new Promise(resolve=>{done=()=>resolve({text:"本地已提交",head:"abc",remoteOid:"",token:""})}))
 fireEvent.click(screen.getByText("提交并推送"))
 fireEvent.click(screen.getByText("取消操作"))
 expect(screen.getByRole("status").textContent).toContain("安全点")
 done()
 await screen.findByText(/本地已提交/)
 expect(screen.queryByText("预览推送")).toBeNull()
 expect(execute.mock.calls.map(([a])=>a.kind)).toEqual(["preview","commit"])
})

it("获取失败只在弹窗内提供重试，关闭后不保留旧操作",async()=>{
 const notify=vi.fn()
 const execute=setup(undefined,false,notify)
 execute.mockResolvedValueOnce({text:"origin\nbackup",head:"",token:"",remoteOid:""})
 for(const name of ["获取"])fireEvent.click(screen.getByText(name))
 await screen.findByText("获取远程更新")
 execute.mockRejectedValueOnce(new Error("network failed"))
 fireEvent.click(screen.getByText("获取远程更新"))
 await screen.findByText("重试获取")
 expect(notify).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole("button",{name:"关闭"}))
 expect(screen.queryByText("重试获取")).toBeNull()
 expect(execute.mock.calls.filter(([a])=>a.kind==="fetch")).toHaveLength(1)
})

it("重复获取失败仍只有一个重试入口",async()=>{
 const notify=vi.fn()
 const execute=setup(undefined,false,notify)
 execute.mockResolvedValueOnce({text:"origin\nbackup",head:"",token:"",remoteOid:""})
 for(const name of ["获取"])fireEvent.click(screen.getByText(name))
 await screen.findByText("获取远程更新")
 for(let i=0;i<2;i++){
 execute.mockRejectedValueOnce(new Error("network failed"))
 fireEvent.click(screen.getByText("获取远程更新"))
 await screen.findByText("重试获取")
 }
 expect(notify).not.toHaveBeenCalled()
 expect(screen.getAllByText("重试获取")).toHaveLength(1)
 expect(execute.mock.calls.filter(([a])=>a.kind==="fetch")).toHaveLength(2)
})

it("拉取只能选当前远程的已知分支，策略随确认一起提交",async()=>{
 const execute=vi.fn().mockResolvedValue({text:"origin",head:"",token:"",remoteOid:""})
 render(<GitActions project="D:/repo" busy={()=>false} data={{repoRoot:"D:/repo",changes:[],branch:"main",watchPaths:[]}}
 query={{branches:()=>Promise.resolve(["origin/feature/ui","another/topic"].map(name=>({name,current:false,remote:true,upstream:null}))),execute,refresh:()=>Promise.resolve(),subscribe:()=>()=>{},invalidate:()=>{},getSnapshot:()=>({loading:false})}}/>)
 fireEvent.click(screen.getByText("拉取"))
 await screen.findByText("origin")
 expect(screen.getByRole("button",{name:"拉取更新"})).toBeDisabled()
 expect(screen.queryByRole("textbox",{name:"拉取分支"})).toBeNull()
 fireEvent.click(screen.getByRole("button",{name:"拉取分支"}))
 fireEvent.click(await screen.findByText("feature/ui"))
 expect(screen.queryByText("topic")).toBeNull()
 expect(screen.getByText("当前分支")).toBeVisible()
 fireEvent.click(screen.getByText("高级选项"))
 fireEvent.click(screen.getByRole("checkbox",{name:"不自动提交"}))
 fireEvent.click(screen.getByText("拉取更新"))
 expect(execute).toHaveBeenCalledWith({kind:"pull",branch:"feature/ui",remote:"origin",strategy:"default",noCommit:true,noVerify:false})
})

it("运行中会话仍可读取临时保存的差异，确认恢复时重新检查占用", async () => {
  const { execute } = recovery(undefined, true);
  fireEvent.click(screen.getByText("临时保存"));
  await screen.findByText("preview");
  fireEvent.click(screen.getByLabelText("note 更多操作"));
  const menu=await screen.findByRole("menu");
  fireEvent.click(within(menu).getByText("恢复并保留"));
  const dialog=screen.getByRole("dialog",{name:"恢复并保留"});
  fireEvent.click(within(dialog).getByRole("button",{name:"恢复并保留"}));
  expect(await within(dialog).findByText(/当前目录有运行中的会话/)).toBeVisible();
  expect(execute).toHaveBeenCalledTimes(2);
});

it.each(["local", "remote"] as const)(
  "切换菜单保留同名分支的来源 %s",
  async (source) => {
    const execute = vi
      .fn()
      .mockResolvedValue({
        text: "已切换",
        head: "",
        token: "",
        remoteOid: "",
      });
    const query = {
      branches: () =>
        Promise.resolve([true, false].map((remote) => ({
          name: "origin/main",
          remote,
          current: false,
          upstream: null,
        }))),
      execute,
      refresh: () => Promise.resolve(),
      subscribe: () => () => {},
      invalidate: () => {},
      getSnapshot: () => ({ loading: false }),
    };
    render(
      <GitActions
        section="branches"
        project="D:/repo"
        busy={() => false}
        data={{
          repoRoot: "D:/repo",
          changes: [],
          branch: "topic",
          watchPaths: [],
        }}
        query={query}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "选择分支 topic" }));
    fireEvent.change(await screen.findByLabelText("搜索分支"), {
      target: { value: "origin/main" },
    });
    const local = await screen.findByText("origin/main · 本地");
    const remote = screen.getByText("origin/main · 远程");
    fireEvent.click(source === "local" ? local : remote);
    fireEvent.click(await screen.findByRole("button", { name: "切换" }));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith({
        kind: "switch",
        branch: "origin/main",
        source,
        carry: "safe",
      }),
    );
  },
);
it("整文件接受传入版本必须确认且取消不写入", async () => {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      head: "",
      remoteOid: "",
      token: "v1",
      text:
        a.kind === "conflict"
          ? JSON.stringify({
              base: "before\nbase\n", left: "before\nlocal\n",
              right: "before\nother\n",
              current:
                "before\n<<<<<<< HEAD\nlocal\n=======\nother\n>>>>>>> topic\n",
            })
          : "已标记解决",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  render(
    <GitActions
      query={query}
      project="D:/repo"
      busy={() => false}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation: "merge",
        watchPaths: [],
        changes: [
          { source: "conflict", status: "UU", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  fireEvent.click(screen.getByText("解决冲突"));
  fireEvent.click(screen.getByText("接受传入"))
  fireEvent.click(await screen.findByText("取消"))
  expect(execute.mock.calls.every(([a])=>a.kind==="conflict")).toBe(true)
  fireEvent.click(screen.getByText("接受传入"))
  fireEvent.click(await screen.findByText("确认替换"))
  await waitFor(()=>expect(execute).toHaveBeenCalledWith({kind:"resolve",path:"a.ts",content:"before\nother\n",token:"v1"}))
  await screen.findByText("撤销解决")
  expect(screen.queryByText("手动合并")).toBeNull()
  fireEvent.click(screen.getByText("撤销解决"))
  await waitFor(()=>expect(execute).toHaveBeenCalledWith({kind:"unresolve",path:"a.ts",token:"v1"}))
})
it("工作台重建后同一 Git 查询恢复已编辑草稿", async () => {
  const execute = vi.fn((a: GitAction) =>
    Promise.resolve({
      head: "",
      remoteOid: "",
      token: "v1",
      text:
        a.kind === "conflict"
          ? JSON.stringify({
              base: "before\nbase\n", left: "before\nlocal\n",
              right: "before\nother\n",
              current:
                "before\n<<<<<<< HEAD\nlocal\n=======\nother\n>>>>>>> topic\n",
            })
          : "已标记解决",
    }),
  );
  const query = {
    execute,
    getSnapshot: () => ({ loading: false }),
    invalidate: vi.fn(),
    refresh: () => Promise.resolve(),
    subscribe: () => () => {},
  };
  const mount=()=>render(
    <GitActions
      query={query}
      project="D:/repo"
      busy={() => false}
      data={{
        repoRoot: "D:/repo",
        branch: "main",
        operation: "merge",
        watchPaths: [],
        changes: [
          { source: "conflict", status: "UU", path: "a.ts", oldPath: null },
        ],
      }}
    />,
  );
  const open=async()=>{
    fireEvent.click(screen.getByText("解决冲突"))
    fireEvent.click(screen.getByText("手动合并"))
    return await screen.findByLabelText("合并结果")
  }
  const view=mount()
  fireEvent.change(await open(),{target:{value:"manual draft"}})
  fireEvent.click(screen.getByText("保存并关闭"))
  view.unmount()
  mount()
  expect(await open()).toHaveProperty("value","manual draft")
})

it("单远程获取等待用户确认并传递清理选项", async()=>{
 const execute=setup()
 fireEvent.click(screen.getByText("获取"))
 await screen.findByText("origin")
 expect(execute.mock.calls.map(([a])=>a.kind)).toEqual(["remotes"])
 fireEvent.click(screen.getByLabelText("清理远程已删除分支的本地跟踪记录"))
 fireEvent.click(screen.getByText("获取远程更新"))
 await vi.waitFor(()=>expect(execute).toHaveBeenCalledWith({kind:"fetch",remote:"origin",prune:true}))
})
it("返回修改推送目标时必须再次预览",async()=>{
 const execute=setup()
 fireEvent.click(screen.getByText("推送"))
 await screen.findByText("origin")
 fireEvent.click(screen.getByText("预览推送"))
 fireEvent.click(await screen.findByText("上一步"))
 expect(screen.queryByText("确认推送")).toBeNull()
 fireEvent.change(screen.getByLabelText("新远程分支"),{target:{value:"new-topic"}})
 fireEvent.click(screen.getByText("预览推送"))
 await screen.findByText("确认推送")
 expect(execute.mock.calls.map(([a])=>a.kind)).toEqual(["remotes","previewPush","previewPush"])
 expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({branch:"new-topic"})
})

it("获取进行中切走页签，后台失败只发送一次全局反馈", async () => {
  const notify = vi.fn();
  let reject!: (error: Error) => void;
  const execute = vi.fn().mockResolvedValueOnce({text:"origin", head:"",token:"",remoteOid:""})
    .mockImplementationOnce(() => new Promise((_, fail) => {reject=fail;}));
  const query = {execute, getSnapshot:()=>({loading:false}),invalidate:vi.fn(),refresh:()=>Promise.resolve(),subscribe:()=>()=>{}};
  const panel=(visible:boolean)=><GitActions visible={visible} notify={notify} project="D:/repo" busy={()=>false} data={{repoRoot:"D:/repo",branch:"main",watchPaths:[],changes:[]}} query={query}/>;
  const view=render(panel(true));
  fireEvent.click(screen.getByText("获取"));
  fireEvent.click(await screen.findByText("获取远程更新"));
  await waitFor(()=>expect(execute).toHaveBeenCalledTimes(2));
  view.rerender(panel(false));
  reject(new Error("network failed"));
  await waitFor(()=>expect(notify).toHaveBeenCalledWith(expect.stringContaining("network failed"),true));
  expect(notify).toHaveBeenCalledTimes(1);
});
