import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { CloneProject } from "../../../../src/plugins/project/ui/CloneProject.tsx";
it("可选择已有 SSH 项目作为克隆父目录", async () => {
  const clone = vi.fn().mockResolvedValue("//aaw-remote/new/repo/lib");
  const open = vi.fn();
  const ui = render(
    <CloneProject
      remoteParents={["//aaw-remote/id/repo"]}
      clone={clone}
      open={open}
      pick={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/lib.git" },
  });
  fireEvent.click(screen.getByText("SSH · /repo"));
  fireEvent.click(screen.getByText("克隆并打开"));
  await vi.waitFor(() =>
    expect(open).toHaveBeenCalledWith("//aaw-remote/new/repo/lib"),
  );
  expect(clone.mock.calls[0]?.[0]).toBe("//aaw-remote/id/repo");
  ui.unmount();
});
it("克隆失败不加入项目，重试成功才打开", async () => {
  const clone = vi
    .fn()
    .mockRejectedValueOnce(new Error("连接失败"))
    .mockResolvedValue("D:/repo");
  const open = vi.fn();
  render(
    <CloneProject
      clone={clone}
      open={open}
      pick={() => Promise.resolve("D:/")}
    />,
  );
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/repo.git" },
  });
  fireEvent.click(screen.getByText("选择父目录"));
  await screen.findByText("D:/");
  fireEvent.click(screen.getByText("克隆并打开"));
  await screen.findByText("连接失败");
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("克隆并打开"));
  await vi.waitFor(() => expect(open).toHaveBeenCalledWith("D:/repo"));
});
it("展示克隆进度，取消后不打开项目", async () => {
  const open = vi.fn();
  const clone = vi.fn(
    (
      _p: string,
      _u: string,
      _n: string,
      _b: string,
      signal: AbortSignal,
      progress: (s: string) => void,
    ) =>
      new Promise<string>((_, reject) => {
        progress("接收对象 42%");
        signal.addEventListener("abort", () => reject(new Error("已取消克隆")));
      }),
  );
  render(
    <CloneProject
      clone={clone}
      open={open}
      pick={() => Promise.resolve("D:/")}
    />,
  );
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/repo.git" },
  });
  fireEvent.click(screen.getByText("选择父目录"));
  await screen.findByText("D:/");
  fireEvent.click(screen.getByText("克隆并打开"));
  await screen.findByText("接收对象 42%");
  fireEvent.click(screen.getByText("取消克隆"));
  await screen.findByText("已取消克隆");
  expect(open).not.toHaveBeenCalled();
});

it("分支只接受当前远端的选择，切换 URL 清除旧分支", async () => {
  const clone = vi.fn().mockResolvedValue("D:/repo");
  const locations = {
    recall: () => "D:/",
    remember: vi.fn(),
    host: () => "local",
    heads: vi.fn().mockResolvedValue(["main", "feature/test"]),
  };
  render(
    <CloneProject
      locations={locations}
      clone={clone}
      pick={vi.fn()}
      open={vi.fn()}
    />,
  );
  const input = screen.getByLabelText("仓库地址");
  fireEvent.change(input, {
    target: { value: "https://example.org/repo.git" },
  });
  expect(screen.queryByRole("textbox", { name: "分支" })).toBeNull();
  const picker = () => screen.getByRole("button", { name: "克隆分支" });
  fireEvent.click(picker());
  fireEvent.click(await screen.findByText("feature/test"));
  expect(picker()).toHaveTextContent("feature/test");
  fireEvent.change(input, {
    target: { value: "https://example.org/other.git" },
  });
  expect(picker()).toHaveTextContent("远程默认分支");
  fireEvent.click(screen.getByText("克隆并打开"));
  expect(clone.mock.calls[0]?.[3]).toBe("");
});

it("切换地址后忽略迟到的分支，读取失败后可以重试，搜索词不能成为分支", async () => {
  let finish!: (names: string[]) => void;
  const locations = {
    recall: () => "D:/work",
    remember: vi.fn(),
    host: () => undefined,
    heads: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<string[]>((r) => {
            finish = r;
          }),
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(["dev"]),
  };
  render(
    <CloneProject
      locations={locations}
      clone={vi.fn()}
      pick={vi.fn()}
      open={vi.fn()}
    />,
  );
  const input = screen.getByLabelText("仓库地址");
  const open = () =>
    fireEvent.click(screen.getByRole("button", { name: "克隆分支" }));
  fireEvent.change(input, { target: { value: "https://example.org/old.git" } });
  open();
  fireEvent.change(input, { target: { value: "https://example.org/new.git" } });
  finish(["old"]);
  open();
  await screen.findByRole("alert");
  expect(screen.queryByText("old")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "克隆分支" }));
  fireEvent.click(screen.getByRole("button", { name: "克隆分支" }));
  await screen.findByText("dev");
  expect(screen.getByRole("button", { name: "克隆分支" })).toHaveTextContent(
    "远程默认分支",
  );
});
