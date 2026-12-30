import {
  render,
  fireEvent,
  screen,
  waitFor,
  within,
  cleanup,
  act,
} from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import {
  savedChanges,
  savedFiles,
  savedTime,
} from "../../../../src/plugins/git/diff/stash.ts";
import { StashPanel } from "../../../../src/plugins/git/ui/StashPanel.tsx";
import type { GitAction } from "../../../../src/plugins/host/types.ts";
afterEach(cleanup);
const a = "a".repeat(40),
  b = "b".repeat(40);
const rows =
  a +
  " 1720000000 On feature/one: 搜索: 调整位置\n" +
  b +
  " 1719900000 WIP on main: 359fd7a 初始版本\n";
const reply = (text: string) => ({ text, token: "", remoteOid: "", head: "" });
const props = {
  inline: true,
  branch: "main",
  pending: false,
  error: "",
  reset: () => {},
};

it("清单解析保留冒号，兼容旧记录与默认备注，不把未知时间当作刚刚", () => {
  expect(savedChanges(rows + "invalid\n" + a + " 旧备注")).toEqual([
    {
      id: a,
      branch: "feature/one",
      message: "搜索: 调整位置",
      time: 1720000000000,
    },
    { id: b, branch: "main", message: "359fd7a 初始版本", time: 1719900000000 },
    { id: a, branch: "—", message: "旧备注", time: 0 },
  ]);
  expect(savedTime(0, 1)).toBe("—");
  expect(savedTime(100, 720100)).toBe("12 分钟前");
});

it("按文件统计增删，保留中文路径、空格、重命名与二进制文件", () => {
  const data = savedFiles(
    'diff --git a/x b/x\nnew file mode 100644\n--- /dev/null\n+++ "b/\\344\\270\\255.txt"\n@@ -0,0 +1,2 @@\n+abc\n+++line\n' +
      "diff --git a/a b b/a b\ndeleted file mode 100644\n--- a/a b\t\n+++ /dev/null\n@@ -1 +0,0 @@\n-foo\n" +
      "diff --git a/old b/new\nrename from old\nrename to new\n" +
      "diff --git a/a.bin b/a.bin\nBinary files a/a.bin and b/a.bin differ\n",
  );
  expect(data.map((f) => [f.path, f.status, f.adds, f.dels])).toEqual([
    ["中.txt", "A", 2, 0],
    ["a b", "D", 0, 1],
    ["new", "R", 0, 0],
    ["a.bin", "M", 0, 0],
  ]);
});

it("只读最新记录，快速切换时丢弃迟到的差异，排序不重新查询", async () => {
  let finish!: (value: ReturnType<typeof reply>) => void;
  const slow = new Promise<ReturnType<typeof reply>>((resolve) => {
    finish = resolve;
  });
  const execute = vi.fn(async (action: GitAction) =>
    action.kind === "stashes"
      ? reply(rows)
      : action.kind === "stash" && action.id === a
        ? slow
        : reply("第二条差异"),
  );
  render(<StashPanel {...props} execute={execute} run={vi.fn()} />);
  await screen.findByText("搜索: 调整位置");
  await waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByText("359fd7a 初始版本"));
  await screen.findByText("第二条差异");
  await act(async () => {
    finish(reply("过期差异"));
    await slow;
  });
  expect(screen.queryByText("过期差异")).toBeNull();
  fireEvent.click(screen.getByLabelText("按时间从旧到新"));
  expect(
    screen.getAllByRole("button", { expanded: true })[0],
  ).toHaveTextContent("初始版本");
  expect(
    screen
      .getByText("359fd7a 初始版本")
      .compareDocumentPosition(screen.getByText("搜索: 调整位置")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(execute).toHaveBeenCalledTimes(3);
});

it.each([
  ["恢复并保留", "apply"],
  ["恢复并移除", "pop"],
  ["删除记录", "drop"],
])("%s 仅在确认后交给写操作入口", async (label, step) => {
  const execute = vi.fn((action: GitAction) =>
    Promise.resolve(reply(action.kind === "stashes" ? rows : "preview")),
  );
  const run = vi.fn();
  render(<StashPanel {...props} execute={execute} run={run} />);
  await screen.findByText("preview");
  const choose = async () => {
    fireEvent.click(screen.getByLabelText("搜索: 调整位置 更多操作"));
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByText(label));
    return screen.getByRole("dialog", { name: label });
  };
  const dialog = await choose();
  fireEvent.click(within(dialog).getByText("取消"));
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(within(await choose()).getByRole("button", { name: label }));
  expect(run).toHaveBeenCalledWith({ kind: "stash", step, id: a });
  expect(execute).toHaveBeenCalledTimes(2);
});

it("新建默认只包含已跟踪文件，可填写备注并包含未跟踪文件", async () => {
  const run = vi.fn();
  render(
    <StashPanel
      {...props}
      execute={() => Promise.resolve(reply(""))}
      run={run}
    />,
  );
  await screen.findByText("暂无临时保存的修改");
  fireEvent.click(screen.getByLabelText("保存当前修改"));
  fireEvent.change(screen.getByLabelText("临时保存备注"), {
    target: { value: "  发布前  " },
  });
  const box = screen.getByRole("checkbox", { name: "包含未跟踪文件" });
  expect(box).not.toBeChecked();
  fireEvent.click(box);
  fireEvent.click(screen.getByText("保存"));
  expect(run).toHaveBeenCalledWith({
    kind: "stashSave",
    message: "发布前",
    untracked: true,
  });
});
