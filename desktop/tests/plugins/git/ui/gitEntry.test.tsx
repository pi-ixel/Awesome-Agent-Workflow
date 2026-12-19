import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BranchList, GitEntry } from "../../../../src/plugins/git/ui/GitEntry.tsx";
import { createProjectGitQuery } from "../../../../src/plugins/git/repository/projectQuery.ts";

afterEach(() => {
  vi.useRealTimers();
});
function setup() {
  vi.useFakeTimers();
  const branches = vi.fn(() => Promise.resolve([
    { name: "main", remote: false, current: true, upstream: "origin/main", tracking: [2, 1] as const },
    { name: "origin/topic", remote: true, current: false, upstream: null },
  ]));
  const { view } = createProjectGitQuery("D:/repo", {
    status: vi.fn(),
    watch: vi.fn(),
    branches,
  });
  const open = vi.fn(),
    openBranches = vi.fn();
  const r = render(
    <GitEntry query={view} open={open} openBranches={openBranches}>
      仓库
    </GitEntry>,
  );
  return {
    row: screen.getByText("仓库"),
    open,
    openBranches,
    branches,
    view,
    ...r,
  };
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
it("直接点击仍打开变更，短暂停留不拉取分支", async () => {
  const { row, open, branches } = setup();
  fireEvent.mouseEnter(row);
  await tick(179);
  fireEvent.click(row);
  await tick(500);
  expect(open).toHaveBeenCalledOnce();
  expect(branches).not.toHaveBeenCalled();
});
it("移入菜单保持打开，离开延时关闭，多次悬停不读取分支", async () => {
  const { row, branches } = setup();
  fireEvent.mouseEnter(row);
  await tick(180);
  const panel = screen.getByRole("region");
  fireEvent.mouseLeave(row);
  await tick(300);
  fireEvent.mouseEnter(panel);
  await tick(500);
  expect(screen.getByRole("button", { name: "查看全部分支" })).toBeVisible();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByText("本地分支")).toBeNull();
  expect(screen.queryByText("分支列表")).toBeNull();
  expect(branches).not.toHaveBeenCalled();
  fireEvent.mouseLeave(panel);
  await tick(320);
  expect(screen.queryByRole("region")).toBeNull();
  fireEvent.mouseEnter(row);
  await tick(180);
  expect(branches).not.toHaveBeenCalled();
});
it("方向键打开，Escape 返回仓库，分支入口独立跳转", async () => {
  const { row, openBranches } = setup();
  fireEvent.keyDown(row, { key: "ArrowDown" });
  await tick(0);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.activeElement).toBe(row);
  fireEvent.keyDown(row, { key: "ArrowDown" });
  await tick(0);
  fireEvent.click(screen.getByRole("button", { name: "查看全部分支" }));
  expect(screen.queryByRole("region")).toBeNull();
  expect(openBranches).toHaveBeenCalledOnce();
});
it("同仓库并发合并，失效后重新读取，失败不缓存", async () => {
  const { view, branches } = setup();
  await Promise.all([view.branches?.(), view.branches?.()]);
  expect(branches).toHaveBeenCalledOnce();
  view.invalidate();
  branches.mockRejectedValueOnce(new Error("busy"));
  await expect(view.branches?.()).rejects.toThrow("busy");
  await view.branches?.();
  expect(branches).toHaveBeenCalledTimes(3);
});

it("右栏显示当前分支的上下游统计，支持远程分支筛选", async () => {
  const { view } = setup();
  render(<BranchList query={view} onBranch={vi.fn()} />);
  await tick(1);
  expect(screen.getByLabelText("领先 2，落后 1")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "topic" } });
  expect(screen.queryByText("main")).toBeNull();
  expect(screen.getByText("origin/topic")).toBeVisible();
});

it("打开分支二级菜单后 Esc 只关闭当前层",async()=>{
 const {view}=setup()
 render(<BranchList query={view} onBranch={vi.fn()} />)
 await tick(1)
 fireEvent.click(screen.getByLabelText("分支操作 origin/topic"))
 expect(screen.getByText("切换")).toBeTruthy()
 fireEvent.keyDown(document,{key:"Escape"})
 expect(screen.queryByText("切换")).toBeNull()
 expect(screen.getByText("origin/topic")).toBeTruthy()
})

it("收藏与最近使用分组，已占用分支禁止切换",async()=>{
 const {view,branches}=setup()
 const favorites:string[]=[]
 Object.assign(view,{branchGroups:()=>({favorites,recent:["origin/topic"]}),favoriteBranch:(name:string)=>favorites.push(name)})
 branches.mockResolvedValueOnce([{name:"other",current:false,upstream:"origin/other",remote:false,occupied:true},{name:"origin/topic",current:false,remote:true,upstream:null}] as Awaited<ReturnType<typeof branches>>)
 render(<BranchList query={view} onBranch={vi.fn()} />)
 await tick(1)
 expect(screen.getByText("最近使用")).toBeTruthy()
 fireEvent.click(screen.getByLabelText("收藏 other"))
 expect(screen.getByText("收藏分支")).toBeTruthy()
 fireEvent.click(screen.getByLabelText("分支操作 other"))
 expect(screen.getByText("切换").closest("button")).toBeDisabled()
})

it("重开会话可从仓库菜单恢复变基或解决冲突",async()=>{
 const operate=vi.fn()
 const query={getSnapshot:()=>({loading:false,data:{repoRoot:"D:/repo",operation:"rebase" as const,branch:"HEAD",changes:[{source:"conflict" as const,status:"UU",path:"f",oldPath:null}],watchPaths:[]}}),branches:()=>Promise.resolve([]),execute:vi.fn(),refresh:()=>Promise.resolve(),invalidate:vi.fn(),subscribe:()=>()=>{}}
 render(<GitEntry query={query} operate={operate} open={vi.fn()} openBranches={vi.fn()}>恢复仓库</GitEntry>)
 const row=screen.getByText("恢复仓库")
 for(const [label,operation] of [["恢复变基","resume"],["解决冲突","conflicts"]]){
 fireEvent.keyDown(row,{key:"ArrowDown"})
 fireEvent.click(await screen.findByText(label!))
 expect(operate).toHaveBeenLastCalledWith(operation)
 }
})
