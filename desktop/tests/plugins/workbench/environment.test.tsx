// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkbenchService } from "../../../src/plugins/workbench/service.ts";
import { BoundEnvironment } from "../../../src/plugins/workbench/ui/EnvironmentSettings.tsx";

type Tools = NonNullable<WorkbenchService["editorTools"]>;
afterEach(cleanup);
function fixture() {
  let token: string | undefined = "A";
  const notify = new Set<() => void>();
  const tools = {
    getSnapshot: () => token,
    subscribe: (listener: () => void) => {
      notify.add(listener);
      return () => {
        notify.delete(listener);
      };
    },
    probe: vi.fn<Tools["probe"]>().mockResolvedValue({
      manifests: ["pom.xml"],
      partial: false,
      detected: { jdk: "JAVA_HOME" },
    }),
    chooseInstallation: vi.fn<Tools["chooseInstallation"]>(),
    validCoordinate: vi.fn(
      (_: string, name: string) => name === "org.demo:lib:1",
    ),
    request: vi.fn<Tools["request"]>(),
  };
  render(<BoundEnvironment tools={tools} />);
  return {
    tools,
    switchTo: (next?: string) =>
      act(() => {
        token = next;
        for (const update of notify) update();
      }),
  };
}

it("在本地授权下只显示配置与来源，手动核对不暴露路径或提升权限", async () => {
  const { tools } = fixture();
  expect(await screen.findByText("pom.xml")).toBeTruthy();
  expect(screen.queryByText("选择目录")).toBeNull();
  fireEvent.click(screen.getByText("核对目录"));
  expect(screen.getByText(/JAVA_HOME/)).toBeTruthy();
  for (const label of ["重新识别", "收起", "核对 JDK 目录"]) {
    expect(screen.getByRole("button", { name: label })).toHaveClass("px-3", "py-1.5");
  }
  tools.chooseInstallation.mockResolvedValue({
    status: "candidate",
    tool: "jdk",
    entry: "C:/private/bin/javac.exe",
  });
  fireEvent.click(screen.getByRole("button", { name: "核对 JDK 目录" }));
  expect(await screen.findByText(/所选目录包含入口文件/)).toBeTruthy();
  expect(screen.queryByText(/private/)).toBeNull();
  expect(tools.request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("重新识别"));
  await waitFor(() => expect(tools.probe).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/所选目录包含入口文件/)).toBeNull();
});

it("工作区切换取消旧探测与目录核对，撤权后立即清空结果", async () => {
  const { tools, switchTo } = fixture();
  fireEvent.click(await screen.findByText("核对目录"));
  tools.chooseInstallation.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(screen.getByRole("button", { name: "核对 JDK 目录" }));
  const signal = tools.chooseInstallation.mock.calls[0]![1];
  tools.probe.mockResolvedValue({ manifests: ["Cargo.toml"], partial: true });
  switchTo("B");
  expect(signal.aborted).toBe(true);
  expect(tools.probe.mock.calls[0]![0].aborted).toBe(true);
  expect(await screen.findByText(/Cargo.toml/)).toBeTruthy();
  expect(screen.queryByText("pom.xml")).toBeNull();
  switchTo();
  expect(screen.queryByText(/Cargo.toml/)).toBeNull();
  expect(tools.request).not.toHaveBeenCalled();
});

it("仅在输入坐标并选择目录时核对依赖，修改名称即清空旧结果", async () => {
  const { tools } = fixture();
  fireEvent.click(await screen.findByText("核对目录"));
  const input = screen.getByLabelText("依赖坐标或包名");
  const submit = screen.getByRole("button", { name: "选择目录核对" });
  fireEvent.click(submit);
  expect(tools.request).not.toHaveBeenCalled();
  tools.request.mockResolvedValue({ found: ["jar", "pom"], incomplete: false });
  fireEvent.change(input, { target: { value: "org.demo:lib:1" } });
  fireEvent.click(submit);
  expect(await screen.findByText("已找到 jar、pom")).toBeTruthy();
  expect(tools.request).toHaveBeenCalledExactlyOnceWith(
    { action: "read-dependency", tool: "maven", dependency: "org.demo:lib:1" },
    expect.any(AbortSignal),
  );
  fireEvent.change(input, { target: { value: "org.demo:other:2" } });
  expect(screen.queryByText("已找到 jar、pom")).toBeNull();
});

it("工具和依赖目录选择共用忙碌状态，切换项目时中止旧选择", async () => {
  const { tools, switchTo } = fixture();
  fireEvent.click(await screen.findByText("核对目录"));
  fireEvent.change(screen.getByLabelText("依赖坐标或包名"), {
    target: { value: "org.demo:lib:1" },
  });
  const dependency = screen.getByRole("button", { name: "选择目录核对" });
  const jdk = screen.getByRole("button", { name: "核对 JDK 目录" });
  tools.chooseInstallation.mockResolvedValue(null);
  fireEvent.click(jdk);
  expect(dependency).toBeDisabled();
  fireEvent.click(dependency);
  expect(tools.request).not.toHaveBeenCalled();
  await waitFor(() => expect(dependency).toBeEnabled());
  tools.request.mockImplementation(() => new Promise(() => {}));
  fireEvent.click(dependency);
  expect(jdk).toBeDisabled();
  expect(screen.getByRole("button", { name: "重新识别" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "收起" })).toBeDisabled();
  fireEvent.click(jdk);
  expect(tools.chooseInstallation).toHaveBeenCalledTimes(1);
  const signal = tools.request.mock.calls[0]![1];
  switchTo("B");
  expect(signal.aborted).toBe(true);
  await screen.findByText("核对目录");
});
