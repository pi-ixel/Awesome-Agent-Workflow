import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  agentService,
  openTab,
  renderSettingsPage,
  settingsWorkbench,
  setupSettingsRuntime,
  switchAgentFixture,
} from "../../helpers/settingsPageFixture.tsx";
import { loadAgentPreferences } from "../../../src/plugins/agents/configuration/settings.ts";

it("缺省和非法值使用 ACP，显式选择保留到下次启动", () => {
  expect(loadAgentPreferences({}).codeagentRuntime).toBe("acp");
  expect(
    loadAgentPreferences({ codeagentRuntime: "invalid" }).codeagentRuntime,
  ).toBe("acp");
  expect(
    loadAgentPreferences({ codeagentRuntime: "sdk" }).codeagentRuntime,
  ).toBe("sdk");
});

describe("Agent 接入方式", () => {
  // 首次初始化需要安装工作台和完整设置贡献，慢速环境下给冷启动留出余量。
  beforeEach(
    ({ onTestFinished }) => setupSettingsRuntime(onTestFinished),
    30_000,
  );

  async function openRows() {
    await renderSettingsPage();
    await openTab("Agent");
    const acp = within(screen.getByLabelText("agent-CodeAgent · ACP"));
    const sdk = within(screen.getByLabelText("agent-CodeAgent · SDK"));
    return {
      acp,
      sdk,
      selectAcp: acp.getByRole("button", { name: /CodeAgent.*内置/ }),
      selectSdk: sdk.getByRole("button", { name: /CodeAgent.*内置/ }),
    };
  }

  function pendingSdkProbe() {
    let resolve!: (version: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const probe = vi.fn(() => pending);
    agentService.probeRuntime = probe;
    return () =>
      act(async () => {
        expect(probe).toHaveBeenCalledOnce();
        resolve("1.2.3");
        await pending;
      });
  }

  it("两个入口直接可见，ACP 独有协议诊断，手动检测 SDK 只显示版本", async () => {
    const probe = vi.fn(() => Promise.resolve("1.2.3"));
    agentService.probeRuntime = probe;
    const { acp, sdk, selectAcp, selectSdk } = await openRows();
    expect(selectAcp).toHaveAttribute("aria-pressed", "false");
    expect(selectSdk).toHaveAttribute("aria-pressed", "false");
    for (const name of ["测试连接", "协议自检", "深度探查"]) {
      expect(acp.getByRole("button", { name })).toBeVisible();
      expect(sdk.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    await userEvent.click(sdk.getByRole("button", { name: "检测 SDK" }));
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codeagent" }),
      expect.any(Object),
      "sdk",
    );
    expect(
      await sdk.findByText(/SDK 本机服务与认证通过 · 1.2.3，未验证模型调用/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    expect(switchAgentFixture).not.toHaveBeenCalled();
    expect(agentService.selectedId).toBe("chrys");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    await userEvent.click(
      sdk.getByRole("button", { name: "编辑 CodeAgent · SDK" }),
    );
    expect(sdk.getByLabelText("CodeAgent SDK 路径")).toHaveAttribute(
      "placeholder",
      "留空时自动查找本机 CodeAgent",
    );
    expect(sdk.getByText(/自动连接或启动本机服务/)).toBeVisible();
    expect(sdk.getByText(/多目录.*工作区.*MCP.*会话.*SSH/)).toBeVisible();
    expect(sdk.queryByRole("button", { name: "重新检测路径" })).toBeNull();
    await userEvent.click(selectSdk);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByRole("button", { name: "确认切换" }),
    ).toBeVisible();
    expect(switchAgentFixture).not.toHaveBeenCalled();
  });

  it("点 SDK 行等检测通过才弹窗，取消后保留当前 Agent 和接入方式", async () => {
    const finish = pendingSdkProbe();
    const { selectSdk } = await openRows();
    await userEvent.click(selectSdk);
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    await finish();
    const dialog = await screen.findByRole("dialog", {
      name: "切换 Agent 确认",
    });
    expect(dialog).toHaveTextContent("CodeAgent · SDK");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(switchAgentFixture).not.toHaveBeenCalled();
    expect(agentService.selectedId).toBe("chrys");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
  });

  it("确认后立即切换 SDK，返回 ACP 要先握手通过并再次确认", async () => {
    const probe = agentService.probeRuntime!.bind(agentService);
    agentService.probeRuntime = (adapter, paths, mode, step) =>
      mode === "sdk"
        ? Promise.resolve("1.2.3")
        : probe(adapter, paths, mode, step);
    const check = vi
      .spyOn(agentService, "testConnection")
      .mockResolvedValueOnce({ ok: false, message: "握手失败", stderr: "" })
      .mockResolvedValueOnce({ ok: true, message: "握手完成", stderr: "" });
    const { acp, sdk, selectAcp, selectSdk } = await openRows();
    const key = agentService.selectionKey({}, "codeagent");
    await userEvent.click(selectSdk);
    await userEvent.click(
      await screen.findByRole("button", { name: "确认切换" }),
    );
    expect(switchAgentFixture).toHaveBeenCalledWith(
      "codeagent",
      expect.any(Function),
      expect.objectContaining({ runtimeId: "sdk" }),
    );
    expect(agentService.selectedId).toBe("codeagent");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    expect(agentService.selectionKey({}, "codeagent")).toBe(key);
    expect(selectSdk).toHaveAttribute("aria-pressed", "true");
    expect(selectAcp).toHaveAttribute("aria-pressed", "false");
    expect(sdk.getByText("当前使用")).toBeVisible();
    expect(screen.queryByText(/重启应用后启用/)).toBeNull();
    expect(check).not.toHaveBeenCalled();

    await userEvent.click(selectAcp);
    expect(await acp.findByText(/握手失败/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    await userEvent.click(selectAcp);
    expect(check).toHaveBeenCalledTimes(2);
    const dialog = await screen.findByRole("dialog", {
      name: "切换 Agent 确认",
    });
    expect(dialog).toHaveTextContent("CodeAgent · ACP");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "确认切换" }),
    );
    expect(switchAgentFixture).toHaveBeenLastCalledWith(
      "codeagent",
      expect.any(Function),
      expect.objectContaining({ runtimeId: "acp" }),
    );
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(selectAcp).toHaveAttribute("aria-pressed", "true");
    expect(selectSdk).toHaveAttribute("aria-pressed", "false");
    expect(acp.getByText("当前使用")).toBeVisible();
  });

  it("SDK 连接失败时遮盖敏感参数，保留当前 ACP 行", async () => {
    agentService.select("codeagent");
    agentService.probeRuntime = () =>
      Promise.reject(new Error("连接失败 token=temporary-secret"));
    const { sdk, selectSdk, selectAcp } = await openRows();
    await userEvent.click(selectSdk);
    const error = await sdk.findByText(/连接失败 token=/);
    expect(error).not.toHaveTextContent("temporary-secret");
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    expect(switchAgentFixture).not.toHaveBeenCalled();
    expect(selectAcp).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
  });

  it("SDK 检测期间编辑该行路径使旧结果失效，不再弹出切换确认", async () => {
    const finish = pendingSdkProbe();
    const { sdk, selectSdk } = await openRows();
    await userEvent.click(
      sdk.getByRole("button", { name: "编辑 CodeAgent · SDK" }),
    );
    await userEvent.click(selectSdk);
    const input = sdk.getByLabelText("CodeAgent SDK 路径");
    await userEvent.type(input, "x");
    expect(input).toHaveValue("x");
    await finish();
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    expect(sdk.queryByText(/SDK 本机服务与认证通过/)).toBeNull();
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
  });

  it("切换失败不提交 SDK 路径和模式，进度弹窗重试成功后再生效", async () => {
    agentService.select("codeagent");
    agentService.probeRuntime = () => Promise.resolve("1.2.3");
    switchAgentFixture.mockRejectedValueOnce(
      new Error("准备失败 token=temporary-secret"),
    );
    const { sdk, selectAcp, selectSdk } = await openRows();
    const Progress = settingsWorkbench
      .getSnapshot()
      .overlays.find(({ id }) => id === "agent-switch-progress")!.View;
    render(<Progress />);
    const config = () =>
      agentService.executableConfiguration("codeagent", "sdk");
    await userEvent.click(
      sdk.getByRole("button", { name: "编辑 CodeAgent · SDK" }),
    );
    await userEvent.type(
      sdk.getByLabelText("CodeAgent SDK 路径"),
      "Y:/SDK/codeagent.exe",
    );
    await userEvent.click(selectSdk);
    await userEvent.click(
      await screen.findByRole("button", { name: "确认切换" }),
    );
    const progress = await screen.findByRole("dialog", {
      name: "Agent 切换进度",
    });
    expect(await within(progress).findByText("切换失败")).toBeVisible();
    expect(progress).toHaveTextContent("准备失败");
    expect(document.body).not.toHaveTextContent("temporary-secret");
    expect(selectAcp).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(config()?.appliedValue).toBe("");
    await userEvent.click(
      within(progress).getByRole("button", { name: "重试" }),
    );
    expect(switchAgentFixture).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("button", { name: "确认重试" }));
    expect(await within(progress).findByText("切换成功")).toBeVisible();
    expect(switchAgentFixture).toHaveBeenCalledTimes(2);
    expect(selectSdk).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    expect(config()?.appliedValue).toBe("Y:/SDK/codeagent.exe");
  });
});
