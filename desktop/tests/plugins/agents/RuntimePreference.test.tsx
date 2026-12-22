import { act, fireEvent, render, screen, within } from "@testing-library/react";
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
    const row = (mode: "ACP" | "SDK") =>
      within(screen.getByLabelText(`agent-CodeAgent · ${mode}`));
    const open = async (mode: "ACP" | "SDK") => {
      await userEvent.click(
        row(mode).getByRole("button", { name: /^CodeAgent/ }),
      );
      return within(
        screen.getByRole("region", { name: `CodeAgent · ${mode} 详情` }),
      );
    };
    return {
      openAcp: () => open("ACP"),
      openSdk: () => open("SDK"),
      selectAcp: row("ACP").getByRole("button", { name: /^(切换到|当前使用)/ }),
      selectSdk: row("SDK").getByRole("button", { name: /^(切换到|当前使用)/ }),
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
    const { openAcp, openSdk, selectAcp, selectSdk } = await openRows();
    expect(selectAcp).toHaveAttribute("aria-pressed", "false");
    expect(selectSdk).toHaveAttribute("aria-pressed", "false");
    const acp = await openAcp();
    for (const name of ["测试连接", "协议自检"])
      expect(acp.getByRole("button", { name })).toBeVisible();
    const sdk = await openSdk();
    for (const name of ["测试连接", "协议自检"])
      expect(sdk.queryByRole("button", { name })).not.toBeInTheDocument();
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
    expect(sdk.getByLabelText("CodeAgent SDK 路径")).toHaveAttribute(
      "placeholder",
      "留空时自动查找本机 CodeAgent",
    );
    expect(sdk.getByText(/自动连接或启动本机服务/)).toBeVisible();
    expect(sdk.getByText(/多目录.*工作区.*MCP.*会话.*SSH/)).toBeVisible();
    expect(sdk.queryByRole("button", { name: "重新查找" })).toBeNull();
    await userEvent.click(selectSdk);
    expect(probe).toHaveBeenCalledOnce();
    expect(
      await screen.findByRole("button", { name: "确认切换" }),
    ).toBeVisible();
    expect(switchAgentFixture).not.toHaveBeenCalled();
  });

  it.each(["sdk", "acp"] as const)(
    "点 %s 的单选圆点立即弹框，取消不检测、不建连、不应用路径",
    async (mode) => {
      const original = mode === "sdk" ? "acp" : "sdk";
      agentService.select("codeagent");
      const config = () =>
        agentService.executableConfiguration("codeagent", mode)!;
      config().runtime!.save(original);
      const probe = vi.fn(() => new Promise<string>(() => {}));
      agentService.probeRuntime = probe;
      const rows = await openRows();
      const row = await (mode === "sdk" ? rows.openSdk : rows.openAcp)();
      const label = mode.toUpperCase();
      fireEvent.change(row.getByLabelText(config().label), {
        target: { value: "D:/bin/codeagent.exe" },
      });
      {
        const button = mode === "sdk" ? rows.selectSdk : rows.selectAcp;
        // 同一点击内就要显示，不等待网络、定时器或任何检测结果。
        fireEvent.click(button);
        expect(probe).not.toHaveBeenCalled();
        const dialog = screen.getByRole("dialog", { name: "切换 Agent 确认" });
        expect(dialog).toHaveTextContent("CodeAgent · " + label);
        await userEvent.click(
          within(dialog).getByRole("button", { name: "取消" }),
        );
        expect(switchAgentFixture).not.toHaveBeenCalled();
        expect(config().runtime!.value).toBe(original);
        expect(config().appliedValue).toBe("");
        expect(config().value).toBe("D:/bin/codeagent.exe");
      }
    },
  );

  it("双向切换只在确认后调用一次正式切换，手动测试连接独立可用", async () => {
    const probe = vi.spyOn(agentService, "probeRuntime");
    const check = vi
      .spyOn(agentService, "testConnection")
      .mockResolvedValue({ ok: true, message: "握手完成", stderr: "" });
    const { openAcp, selectAcp, selectSdk } = await openRows();
    const key = agentService.selectionKey({}, "codeagent");
    await userEvent.click(selectSdk);
    await userEvent.click(
      await screen.findByRole("button", { name: "确认切换" }),
    );
    expect(switchAgentFixture).toHaveBeenCalledWith(
      "codeagent",
      expect.any(Function),
      expect.objectContaining({ runtimeId: "sdk" }),
      expect.any(AbortSignal),
    );
    expect(agentService.selectedId).toBe("codeagent");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    expect(agentService.selectionKey({}, "codeagent")).toBe(key);
    expect(selectSdk).toHaveAttribute("aria-pressed", "true");
    expect(selectAcp).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/重启应用后启用/)).toBeNull();
    expect(check).not.toHaveBeenCalled();

    expect(switchAgentFixture).toHaveBeenCalledOnce();
    await userEvent.click(selectAcp);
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
      expect.any(AbortSignal),
    );
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(selectAcp).toHaveAttribute("aria-pressed", "true");
    expect(selectSdk).toHaveAttribute("aria-pressed", "false");
    expect(switchAgentFixture).toHaveBeenCalledTimes(2);
    expect(probe).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
    const acp = await openAcp();
    await userEvent.click(acp.getByRole("button", { name: "测试连接" }));
    expect(await acp.findByText(/握手完成/)).toBeVisible();
    expect(check).toHaveBeenCalledOnce();
    expect(switchAgentFixture).toHaveBeenCalledTimes(2);
  });

  it("手动检测 SDK 失败时遮盖敏感参数，保留当前 ACP 行", async () => {
    agentService.select("codeagent");
    agentService.probeRuntime = () =>
      Promise.reject(new Error("连接失败 token=temporary-secret"));
    const { openSdk, selectAcp } = await openRows();
    const sdk = await openSdk();
    await userEvent.click(sdk.getByRole("button", { name: "检测 SDK" }));
    const error = await sdk.findByText(/连接失败 token=/);
    expect(error).not.toHaveTextContent("temporary-secret");
    expect(screen.queryByRole("button", { name: "确认切换" })).toBeNull();
    expect(switchAgentFixture).not.toHaveBeenCalled();
    expect(selectAcp).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
  });

  it("SDK 检测期间编辑该行路径使旧结果失效，不再弹出切换确认", async () => {
    const finish = pendingSdkProbe();
    const { openSdk } = await openRows();
    const sdk = await openSdk();
    await userEvent.click(sdk.getByRole("button", { name: "检测 SDK" }));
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
    const probe = vi.spyOn(agentService, "probeRuntime");
    switchAgentFixture.mockRejectedValueOnce(
      new Error("准备失败 token=temporary-secret"),
    );
    const { openSdk, selectAcp, selectSdk } = await openRows();
    const sdk = await openSdk();
    const Progress = settingsWorkbench
      .getSnapshot()
      .overlays.find(({ id }) => id === "agent-switch-progress")!.View;
    render(<Progress />);
    const config = () =>
      agentService.executableConfiguration("codeagent", "sdk");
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
    expect(probe).not.toHaveBeenCalled();
    expect(selectSdk).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    expect(config()?.appliedValue).toBe("Y:/SDK/codeagent.exe");
  });
});
