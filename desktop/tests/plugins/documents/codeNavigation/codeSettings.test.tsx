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
it("总开关控制本地索引，不另行授权，保留语言偏好和维护操作确认", async () => {
  const { codeOptions } = await import("../../../../src/shared/codeOptions.ts");
  let mask = 15;
  const run = vi.fn((action: string, bits?: number) => {
    if (action === "flags") mask = bits!;
    return Promise.resolve({
      allowed: mask !== 0, persistent: false,
      indexPath: "D:/private/navigation-v1", storageError: null,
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
    expect(run).not.toHaveBeenCalled();
    expect(screen.queryByRole("switch", { name: "在本机保存索引" })).toBeNull();
    click("本地代码导航与全文搜索");
    await screen.findByText("已启用 · 按需建立");
    expect(screen.getByLabelText("索引位置").textContent).toBe("D:/private/navigation-v1");
    expect(run.mock.calls.map(([action]) => action)).toEqual(["flags", "status"]);
    expect(preference.read()).toBe("on");
    click("Java");
    await screen.findByText("请同时启用 Java 和 TypeScript / JavaScript。");
    expect(
      screen.getByLabelText<HTMLButtonElement>("HTTP 双向导航").disabled,
    ).toBe(true);
    click("本地代码导航与全文搜索");
    await waitFor(() => expect(codeOptions.read().busy).toBe(false));
    expect(preference.read()).toBe("off");
    expect(run).toHaveBeenLastCalledWith("flags", 0);
    expect(codeOptions.read().mask).toBe(14);
    expect(codeOptions.read().status).toBeUndefined();
    expect(screen.queryByLabelText("索引位置")).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "清理缓存" }).disabled).toBe(true);
    click("本地代码导航与全文搜索");
    await screen.findByText("已启用 · 按需建立");
    expect(run.mock.calls.filter(([op]) => op === "flags").map(([, bits]) => bits)).toEqual([15, 14, 0, 14]);
    expect(codeOptions.http()).toBe(false);
    click("Java");
    await waitFor(() => expect(codeOptions.http()).toBe(true));
    expect(preference.read()).toBe("on");
    fireEvent.click(screen.getByText("清理缓存"));
    expect(run.mock.calls.some(([op]) => op === "clear")).toBe(false);
    fireEvent.click(screen.getByText("确认清理缓存"));
    await screen.findByText(/已停止复用当前项目的旧索引/);
    expect(rebuild).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("重建索引"));
    expect(rebuild).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText("已重建可分析部分，覆盖不完整");
    expect(rebuild).toHaveBeenCalledOnce();
    const limited = { complete: false, indexed: 0, analyzed: 10274, persistent: false, limited: true };
    rebuild.mockResolvedValueOnce(limited);
    fireEvent.click(screen.getByText("重建索引"));
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText(/已分批分析 10274 份文件。未保留完整索引/);
    const partial = { ...limited, indexed: 6981, persistent: true };
    rebuild.mockResolvedValueOnce(partial);
    fireEvent.click(screen.getByText("重建索引"));
    fireEvent.click(screen.getByText("确认重建索引"));
    await screen.findByText(/可复用 6981 份。索引覆盖不完整/);
    fireEvent.click(screen.getByText("展开诊断"));
    expect(screen.getByText("0.1.4 · 681feb24")).toBeTruthy();
    expect(screen.getByText("0.1.4 · edc39df5")).toBeTruthy();
    expect(screen.getByText("0.1.4 · ebe72b19")).toBeTruthy();
    expect(screen.getByText("0.1.5 · c415b580")).toBeTruthy();
  } finally {
    act(() => {
      preference.set(false);
      detach();
      off();
    });
  }
});
it("切换到 SSH 后不显示或导出旧项目的索引路径，迟到的状态不得恢复", async () => {
  const { codeOptions } = await import("../../../../src/shared/codeOptions.ts");
  let update!: (scope: "ready" | "ssh") => void;
  let finish!: () => void;
  const delay = new Promise<void>((done) => { finish = done; });
  const run = vi.fn(async (op: string) => {
    if (op === "status") await delay;
    return {
      allowed: true, persistent: true, supported: true, mask: 15,
      indexPath: "D:/private/previous", loaded: 1, files: 73, used: 1000, stats: null,
    };
  });
  const detach = codeOptions.attach({
    run, queries: () => [], rebuild: () => Promise.resolve({ complete: true, indexed: 0 }),
  });
  const release = preference.register(() => Promise.resolve(true), (publish) => {
    update = publish;
    publish("ready");
    return () => {};
  });
  try {
    panel();
    await screen.findByText("已关闭");
    fireEvent.click(screen.getByLabelText("本地代码导航与全文搜索"));
    await waitFor(() => expect(run.mock.calls.map(([op]) => op)).toEqual(["flags", "status"]));
    act(() => { codeOptions.changed(); update("ssh"); });
    await act(async () => { finish(); await delay; });
    expect(screen.getByText("SSH · 仅文件搜索")).toBeTruthy();
    expect(codeOptions.read().status).toBeUndefined();
    expect(document.body.textContent).not.toContain("D:/private/previous");
    fireEvent.click(screen.getByText("展开诊断"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "刷新状态" }).disabled).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    act(() => { preference.set(false); release(); detach(); });
  }
});
