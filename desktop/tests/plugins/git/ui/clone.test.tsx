import { render, screen, fireEvent } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { CloneProject } from "../../../../src/plugins/project/ui/CloneProject.tsx";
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
