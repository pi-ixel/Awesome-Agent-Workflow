// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { navigationPreference as preference } from "../../../../src/shared/navigationPreference.ts";
import { workbenchSettings } from "../../../../src/plugins/workbench/ui/settingsContributions.tsx";
const entry = workbenchSettings.find(
  (item) => item.id === "code-intelligence",
)!;
const panel = () => render(<entry.View active />);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("代码智能单独注册，默认关闭，绑定、SSH 与注销分开显示", async () => {
  expect(entry.label).toBe("代码智能");
  let update!: (value: "ready" | "ssh" | "unbound") => void;
  const stop = vi.fn();
  const release = preference.register(
    () => Promise.resolve(true),
    (publish) => {
      update = publish;
      return stop;
    },
  );
  try {
    panel();
    const toggle = screen.getByLabelText("本地代码导航与全文搜索");
    await screen.findByText("已关闭");
    expect(preference.read()).toBe("off");
    fireEvent.click(toggle);
    await screen.findByText("未授权本地项目");
    act(() => update("ready"));
    await screen.findByText("当前工作区已授权");
    act(() => update("ssh"));
    await screen.findByText("SSH · 仅文件搜索");
    expect(preference.read()).toBe("on");
    fireEvent.click(toggle);
    expect(preference.read()).toBe("off");
  } finally {
    act(release);
  }
  expect(stop).toHaveBeenCalledOnce();
});
it("构建无服务时禁用开关", async () => {
  const check = vi.fn(() => Promise.resolve(false));
  const release = preference.register(check);
  try {
    panel();
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    expect(
      screen.getByLabelText<HTMLButtonElement>("本地代码导航与全文搜索")
        .disabled,
    ).toBe(true);
    expect(preference.read()).toBe("unavailable");
  } finally {
    act(release);
  }
});
it("真实设置组件等待宿主授权，语言联动 HTTP，撤销保留内存，维护操作二次确认", async () => {
  const { codeOptions } = await import("../../../../src/shared/codeOptions.ts");
  let allowed = false,
    mask = 15;
  const run = vi.fn((action: string, bits?: number) => {
    if (action === "enable") allowed = true;
    if (action === "disable") allowed = false;
    if (action === "flags") mask = bits!;
    return Promise.resolve({
      allowed,
      mask,
      loaded: 1,
      files: 7,
      supported: true,
      used: 3000000,
      stats: null,
    });
  });
  const rebuild = vi.fn(() => Promise.resolve(({ complete: false, indexed: 1 })));
  const detach = codeOptions.attach({ run, rebuild, queries: () => [] });
  const off = preference.register(
    () => Promise.resolve(true),
    (publish) => {
      publish("ready");
      return () => {};
    },
  );
  try {
    panel();
    await screen.findByText("已关闭");
    const click = (name: string) =>
      fireEvent.click(screen.getByLabelText(name));
    click("本地代码导航与全文搜索");
    await screen.findByText("已授权 · 本机私有目录");
    expect(preference.read()).toBe("on");
    click("Java");
    await screen.findByText("请同时启用 Java 和 TypeScript / JavaScript。");
    expect(
      screen.getByLabelText<HTMLButtonElement>("HTTP 双向导航").disabled,
    ).toBe(true);
    click("Java");
    await waitFor(() => expect(codeOptions.http()).toBe(true));
    click("在本机保存索引");
    await screen.findByText("仅用内存");
    expect(preference.read()).toBe("on");
    fireEvent.click(screen.getByText("重建索引"));
    expect(rebuild).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText("已重建可分析部分，覆盖不完整");
    expect(rebuild).toHaveBeenCalledOnce();
    const limited = { complete: false, indexed: 0, analyzed: 10274, persistent: false, limited: true };
    rebuild.mockResolvedValueOnce(limited);
    fireEvent.click(screen.getByText("重建索引"));
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText(/仅用内存，已分批分析 10274 份文件/);
    const partial = { ...limited, indexed: 6981, persistent: true };
    rebuild.mockResolvedValueOnce(partial);
    fireEvent.click(screen.getByText("重建索引"));
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText(/可复用 6981 份。索引覆盖不完整/);
    fireEvent.click(screen.getByText("展开诊断"));
    expect(screen.getByText("0.1.4 · 3876c56f")).toBeTruthy();
    expect(screen.getByText("0.1.4 · f497e375")).toBeTruthy();
    expect(screen.getByText("0.1.4 · a25b080f")).toBeTruthy();
    expect(screen.getByText("0.1.5 · 5ea198db")).toBeTruthy();
  } finally {
    act(() => {
      preference.set(false);
      detach();
      off();
    });
  }
});
