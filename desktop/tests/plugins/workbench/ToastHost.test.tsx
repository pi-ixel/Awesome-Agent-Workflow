/**
 * Toast 宿主：渲染变体、3 秒自动退场（假定时器）、durationMs=0 常驻、
 * 手动关闭。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastHost } from "../../../src/plugins/workbench/ui/ToastHost.tsx";
import { createTestProjectWorkbench } from "../../helpers/projectWorkbench.tsx";

let fixture: ReturnType<typeof createTestProjectWorkbench>;
beforeEach(() => {
  fixture = createTestProjectWorkbench({});
  vi.useFakeTimers();
});
afterEach(() => {
  fixture.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("ToastHost", () => {
  it("渲染消息与关闭钮；3 秒后自动退场", () => {
    vi.spyOn(Date, "now").mockReturnValue(0);
    render(<ToastHost />, { wrapper: fixture.Wrapper });
    act(() => {
      fixture.workbench.showToast({ message: "已复制", variant: "ok" });
    });
    expect(screen.getByText("已复制")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3100);
    });
    expect(screen.queryByText("已复制")).not.toBeInTheDocument();
  });

  it("durationMs=0 常驻，直到手动关闭", () => {
    render(<ToastHost />, { wrapper: fixture.Wrapper });
    act(() => {
      fixture.workbench.showToast({ message: "进行中…", durationMs: 0 });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("进行中…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(screen.queryByText("进行中…")).not.toBeInTheDocument();
  });

  it("键盘阅读时暂停退场，离开后恢复剩余时间", () => {
    render(
      <>
        <button>消息输入</button>
        <ToastHost />
      </>,
      { wrapper: fixture.Wrapper },
    );
    act(() => {
      fixture.workbench.showToast({ message: "等待阅读", durationMs: 3000 });
      vi.advanceTimersByTime(0);
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => {
      screen.getByRole("button", { name: "关闭提示" }).focus();
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText("等待阅读")).toBeVisible();
    act(() => {
      screen.getByRole("button", { name: "消息输入" }).focus();
    });
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByText("等待阅读")).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("等待阅读")).not.toBeInTheDocument();
  });

  it("同 dedupeKey 连发只留最新一条", () => {
    render(<ToastHost />, { wrapper: fixture.Wrapper });
    act(() => {
      fixture.workbench.showToast({ message: "第一", dedupeKey: "copy" });
      fixture.workbench.showToast({ message: "第二", dedupeKey: "copy" });
    });
    expect(screen.queryByText("第一")).not.toBeInTheDocument();
    expect(screen.getByText("第二")).toBeInTheDocument();
  });
});

it("错误详情与显式恢复入口共存，展示时不自动重试", () => {
  const run = vi.fn();
  render(<ToastHost />, { wrapper: fixture.Wrapper });
  act(() =>
    fixture.workbench.showToast({
      message: "获取失败",
      variant: "danger",
      details: "Git fetch 失败（128）",
      action: { label: "重试获取", run },
    }),
  );
  fireEvent.click(screen.getByText("查看详情"));
  expect(screen.getByRole("button", { name: "复制详情" })).toBeInTheDocument();
  expect(screen.getByText("Git fetch 失败（128）")).toBeInTheDocument();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重试获取"));
  expect(run).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("获取失败")).toBeNull();
});

it("展开详情后离开通知仍暂停，收起后按剩余时间退场", async () => {
  render(<ToastHost />, { wrapper: fixture.Wrapper });
  act(() =>
    fixture.workbench.showToast({
      message: "连接中断",
      variant: "danger",
      details: "timeout",
    }),
  );
  act(() => void vi.advanceTimersByTime(2000));
  const summary = screen.getByText("查看详情");
  await act(async () => {
    fireEvent.click(summary);
    await Promise.resolve();
  });
  act(() => void vi.advanceTimersByTime(9000));
  expect(screen.getByRole("alert")).toBeVisible();
  await act(async () => {
    fireEvent.click(summary);
    await Promise.resolve();
  });
  act(() => void vi.advanceTimersByTime(6100));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("同一错误再次出现时保留展开状态和键盘焦点",()=>{
 render(<ToastHost/>, {wrapper: fixture.Wrapper});
 const push=()=>fixture.workbench.showToast({variant:"danger",message:"读取失败",details:"timeout"});
 act(push);
 const summary=screen.getByText("查看详情");
 summary.focus();
 fireEvent.click(summary);
 act(push);
 expect(summary).toHaveFocus();
 expect(screen.getByText("timeout")).toBeVisible();
 expect(screen.getByRole("alert")).toHaveTextContent("× 2");
});
