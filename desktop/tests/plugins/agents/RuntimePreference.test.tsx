import { screen, waitFor, within, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  agentService,
  openTab,
  renderSettingsPage,
  setupSettingsRuntime,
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

  async function openPreference() {
    await renderSettingsPage();
    await openTab("Agent");
    await userEvent.click(
      screen.getByRole("button", { name: "编辑 CodeAgent" }),
    );
    const group = within(screen.getByRole("group", { name: "接入方式" }));
    return {
      sdk: group.getByRole("button", { name: "SDK" }),
      acp: group.getByRole("button", { name: "ACP" }),
      test: screen.getByRole("button", { name: "检测 SDK" }),
    };
  }

  it("检测 SDK 只显示版本，在确认可用后才保存接入方式，当前 Agent 身份不变", async () => {
    const probe = vi.fn(() => Promise.resolve("1.2.3"));
    agentService.probeRuntime = probe;
    const { sdk, acp, test } = await openPreference();
    const key = agentService.selectionKey({}, "codeagent");
    expect(acp).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(test);
    expect(probe).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codeagent" }),
      expect.any(Object),
      "sdk",
    );
    expect(await screen.findByText(/SDK 可用 · 1.2.3/)).toBeVisible();
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    let done!: (value: string) => void;
    probe.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          done = resolve;
        }),
    );
    await userEvent.click(sdk);
    expect(sdk).toBeDisabled();
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    await act(async () => {
      done("1.2.3");
      await Promise.resolve();
    });
    await waitFor(() => expect(sdk).toHaveAttribute("aria-pressed", "true"));
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    expect(agentService.configuration.getInitialState().codeagentRuntime).toBe(
      "acp",
    );
    expect(screen.getByText(/重启应用后启用 SDK/)).toBeVisible();
    expect(agentService.selectionKey({}, "codeagent")).toBe(key);
    const check = vi
      .spyOn(agentService, "testConnection")
      .mockResolvedValueOnce({ ok: false, message: "握手失败", stderr: "" })
      .mockResolvedValueOnce({ ok: true, message: "握手完成", stderr: "" });
    await userEvent.click(acp);
    expect(await screen.findByText("握手失败")).toBeVisible();
    expect(agentService.configuration.getState().codeagentRuntime).toBe("sdk");
    await userEvent.click(acp);
    expect(check).toHaveBeenCalledTimes(2);
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(screen.queryByText(/重启应用后启用 SDK/)).toBeNull();
  });

  it("连接失败保留原方式，探测报错不显示敏感参数", async () => {
    agentService.probeRuntime = () =>
      Promise.reject(new Error("连接失败 token=temporary-secret"));
    const { sdk, acp } = await openPreference();
    await userEvent.click(sdk);
    const error = await screen.findByText(/连接失败 token=/);
    expect(error).not.toHaveTextContent("temporary-secret");
    expect(acp).toHaveAttribute("aria-pressed", "true");
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
  });

  it("检测期间编辑可执行路径会让旧结果失效", async () => {
    let done!: (value: string) => void;
    agentService.probeRuntime = () =>
      new Promise<string>((resolve) => {
        done = resolve;
      });
    const { sdk } = await openPreference();
    await userEvent.click(sdk);
    await userEvent.type(screen.getByLabelText("CodeAgent 路径"), "x");
    await act(async () => {
      done("1.2.3");
      await Promise.resolve();
    });
    expect(agentService.configuration.getState().codeagentRuntime).toBe("acp");
    expect(screen.queryByText(/SDK 可用/)).toBeNull();
  });
});
