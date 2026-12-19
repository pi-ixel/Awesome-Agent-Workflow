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
  fireEvent.click(screen.getByText("从 Git 克隆"));
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/lib.git" },
  });
  fireEvent.click(screen.getByText("SSH · /repo"));
  fireEvent.click(screen.getByText("克隆"));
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
  fireEvent.click(screen.getByText("从 Git 克隆"));
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/repo.git" },
  });
  fireEvent.click(screen.getByText("选择父目录"));
  await screen.findByText("D:/");
  fireEvent.click(screen.getByText("克隆"));
  await screen.findByText("连接失败");
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("克隆"));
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
  fireEvent.click(screen.getByText("从 Git 克隆"));
  fireEvent.change(screen.getByLabelText("仓库地址"), {
    target: { value: "https://example.org/repo.git" },
  });
  fireEvent.click(screen.getByText("选择父目录"));
  await screen.findByText("D:/");
  fireEvent.click(screen.getByText("克隆"));
  await screen.findByText("接收对象 42%");
  fireEvent.click(screen.getByText("取消克隆"));
  await screen.findByText("已取消克隆");
  expect(open).not.toHaveBeenCalled();
});
