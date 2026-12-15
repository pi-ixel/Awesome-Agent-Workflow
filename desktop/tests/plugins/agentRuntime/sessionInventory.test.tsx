import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionInventory } from "../../../src/shared/ui/SessionInventory.tsx";
import type { Inventory } from "../../../src/contracts/agent/inventory.ts";

afterEach(cleanup);

it("V17 重载时重新查询，失败保留上次清单并标记过期，退出订阅后旧响应无效", async () => {
  let reload!: () => void;
  const off = vi.fn();
  const read = vi
    .fn<() => Promise<Inventory>>()
    .mockResolvedValueOnce({
      scope: "workspace",
      observedAt: 1100,
      names: ["demo"],
      onInvalidated(fn) {
        reload = fn;
        return off;
      },
    })
    .mockRejectedValueOnce(new Error("工作区身份无法核验"));
  render(<SessionInventory kind="tools" sessionId="a" read={read} />);
  fireEvent.click(screen.getByRole("button", { name: "会话工具" }));
  expect(await screen.findByText("demo")).toBeVisible();
  await waitFor(() => expect(reload).toBeTypeOf("function"));
  act(() => reload());
  expect(await screen.findByText(/已过期/)).toBeVisible();
  expect(screen.getByText("demo")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("工作区身份无法核验");
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(off).toHaveBeenCalledOnce();
});

it.each([
  ["skills", "会话技能"],
  ["tools", "会话工具"],
] as const)(
  "%s 清单按需加载，标明来源，刷新失败不丢上次结果",
  async (kind, label) => {
    const read = vi
      .fn<() => Promise<Inventory>>()
      .mockResolvedValueOnce({
        scope: "workspace",
        names: ["demo"],
        observedAt: 1000,
      })
      .mockRejectedValueOnce(new Error("清单读取失败"))
      .mockResolvedValueOnce({ scope: "session", names: [], observedAt: 2000 });
    render(<SessionInventory kind={kind} sessionId="one" read={read} />);
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(await screen.findByText("demo")).toBeVisible();
    expect(read).toHaveBeenCalledWith("one", kind);
    expect(screen.getByText(/具体会话的加载情况未知/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(screen.getByText(/上次成功/)).toBeVisible();
    expect(screen.getByText("demo")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/当前会话上报.*0 项/)).toBeVisible();
    expect(screen.queryByText("demo")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("关闭弹窗后旧请求不能再弹出或替换新请求", async () => {
  let resolve!: (value: Inventory) => void;
  const read = vi
    .fn<() => Promise<Inventory>>()
    .mockImplementationOnce(
      () =>
        new Promise<Inventory>((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValueOnce({
      scope: "session",
      names: ["new"],
      observedAt: 2000,
    });
  render(<SessionInventory kind="tools" sessionId="now" read={read} />);
  fireEvent.click(screen.getByRole("button", { name: "会话工具" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "会话工具" }));
  expect(await screen.findByText("new")).toBeVisible();
  act(() => resolve({ scope: "session", names: ["old"], observedAt: 1000 }));
  expect(screen.queryByText("old")).toBeNull();
  expect(screen.getByText("new")).toBeVisible();
});
